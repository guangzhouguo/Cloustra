import {privatePath} from '../shared/private-files.mjs';
import {createHash} from 'node:crypto';
import {SessionFileStore} from './uw/session-files.js';
import {atomicHistoryJson,historyJson,withHistoryLock} from './uw/document-history.js';
import {z} from 'zod';
import { constants } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, realpath, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { basename, dirname, extname, join, resolve } from 'node:path';
import type { Store } from './store.js';
import type { Attachment } from '../shared/types.js';

export const MAX_CODEX_IMAGE_BYTES = 20 * 1024 * 1024;
const formats = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' } as const;
type ImageMime = keyof typeof formats;
const invalid = (message = '图片无法读取，请重新选择 PNG、JPEG、WebP 或 GIF 图片。', status = 400) => Object.assign(new Error(message), { status });
const execute = promisify(execFile);
const sipsOptions = { timeout: 15000, maxBuffer: 8192, env: { PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8' } };
function imageMime(bytes: Buffer): ImageMime | null {
  if (bytes.length < 12) return null;
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
  if (/^GIF8[79]a$/.test(bytes.subarray(0, 6).toString('ascii'))) return 'image/gif';
  if (bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  return null;
}
function isAppleImage(bytes: Buffer): boolean {
  if (bytes.length < 24 || bytes.subarray(4, 8).toString('ascii') !== 'ftyp') return false;
  const length = bytes.readUInt32BE(0);
  if (length < 24 || length > Math.min(bytes.length, 512)) return false;
  const brands = [bytes.subarray(8, 12).toString('ascii')];
  for (let i = 16; i + 4 <= length; i += 4) brands.push(bytes.subarray(i, i + 4).toString('ascii'));
  return brands.some(brand => ['heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1'].includes(brand));
}
async function checkDimensions(path: string): Promise<void> {
  const metadata = await execute('/usr/bin/sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', path], sipsOptions);
  const width = Number(/pixelWidth:\s*(\d+)/.exec(metadata.stdout)?.[1]);
  const height = Number(/pixelHeight:\s*(\d+)/.exec(metadata.stdout)?.[1]);
  if (!width || !height || width * height > 100_000_000) throw invalid();
}
async function verifyPixels(bytes: Buffer, mime: ImageMime, directory: string): Promise<void> {
  if (process.platform !== 'darwin') {
    try {
      const {default:sharp}=await import('sharp');
      await sharp(bytes,{limitInputPixels:100_000_000,failOn:'error'}).resize(1,1,{fit:'fill'}).raw().timeout({seconds:15}).toBuffer();
      return;
    } catch { throw invalid(); }
  }
  let temporary: string | undefined;
  let file;
  try {
    temporary = await mkdtemp(join(directory, '.verify-'));
    const input = join(temporary, `input.${formats[mime]}`);
    const output = join(temporary, 'decoded.png');
    await writeFile(input, bytes, { mode: 0o600, flag: 'wx' });
    await checkDimensions(input);
    // A forced raster conversion exercises pixel decoding, unlike metadata reads.
    // This disposable 1x1 result keeps temporary output small; save original bytes.
    await execute('/usr/bin/sips', ['-s', 'format', 'png', '-z', '1', '1', input, '--out', output], sipsOptions);
    file = await open(output, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = await file.stat();
    if (!stat.isFile() || stat.size < 24 || stat.size > MAX_CODEX_IMAGE_BYTES) throw invalid();
    const header = Buffer.alloc(24);
    const read = await file.read(header, 0, header.length, 0);
    if (read.bytesRead !== 24 || imageMime(header) !== 'image/png'
      || header.readUInt32BE(16) !== 1 || header.readUInt32BE(20) !== 1) throw invalid();
  } catch { throw invalid(); }
  finally {
    await file?.close().catch(() => {});
    if (temporary) await rm(temporary, { recursive: true, force: true }).catch(() => { throw invalid('图片临时文件暂无法清理，请稍后重试。'); });
  }
}
async function convertAppleImage(bytes: Buffer, directory: string): Promise<Buffer> {
  if (process.platform !== 'darwin') {
    try {
      const {default:sharp}=await import('sharp');
      const jpeg=await sharp(bytes,{limitInputPixels:100_000_000,failOn:'error'}).rotate().jpeg().timeout({seconds:15}).toBuffer();
      if(jpeg.length<=MAX_CODEX_IMAGE_BYTES&&imageMime(jpeg)==='image/jpeg')return jpeg;
    } catch { /* HEIC decoding depends on the installed codecs. */ }
    throw invalid('当前设备无法转换此照片，请选择 JPEG 或 PNG。');
  }
  const temporary = await mkdtemp(join(directory, '.convert-')).catch(() => { throw invalid('图片处理目录暂不可用。'); });
  const input = join(temporary, 'input.heic'); const output = join(temporary, 'output.jpg');
  let file;
  try {
    await writeFile(input, bytes, { mode: 0o600, flag: 'wx' });
    await checkDimensions(input);
    await execute('/usr/bin/sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '85', input, '--out', output], sipsOptions);
    file = await open(output, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = await file.stat();
    if (!stat.isFile() || stat.size < 12 || stat.size > MAX_CODEX_IMAGE_BYTES) throw invalid();
    const converted = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < converted.length) {
      const read = await file.read(converted, offset, converted.length - offset, offset);
      if (!read.bytesRead) break;
      offset += read.bytesRead;
    }
    if (offset !== stat.size || imageMime(converted.subarray(0, offset)) !== 'image/jpeg') throw invalid();
    return converted.subarray(0, offset);
  } catch { throw invalid('这张照片无法转换，请选择其他照片或使用截图。'); }
  finally {
    await file?.close().catch(() => {});
    await rm(temporary, { recursive: true, force: true }).catch(() => { throw invalid('图片临时文件暂无法清理，请稍后重试。'); });
  }
}

/** Images explicitly uploaded for Codex. Client IDs never become arbitrary local paths. */
export class CodexImages {
  private readonly directory: string;
  private readonly sessionFiles?:SessionFileStore;
  private readonly bindings:string;
  private readonly store: Pick<Store, 'addAttachment' | 'getAttachment'>;
  constructor(options: { dataDir: string; store: Pick<Store, 'addAttachment' | 'getAttachment'>;sessionFiles?:SessionFileStore }) {
    this.directory = resolve(options.dataDir, 'codex-images');
    this.store = options.store;this.sessionFiles=options.sessionFiles;this.bindings=join(this.directory,'.session-bindings');
  }
  private async checkedDirectory(): Promise<string> {
    try {
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
      const stat = await lstat(this.directory);
      if (!stat.isDirectory() || stat.isSymbolicLink() || !privatePath(this.directory,stat)) throw invalid();
      return await realpath(this.directory);
    } catch { throw invalid('图片保存目录暂不可用。'); }
  }
  async save(bytes: Buffer, name: string,options:{threadId?:string;requestId?:string;fixedId?:string}={}): Promise<Attachment> {
    if (!bytes.length) throw invalid('请选择要发送的图片。');
    if (bytes.length > MAX_CODEX_IMAGE_BYTES) throw invalid('单张图片不能超过 20 MiB。', 413);
    const directory = await this.checkedDirectory();
    const raw=Buffer.from(bytes);
    if (isAppleImage(bytes)) bytes = await convertAppleImage(bytes, directory);
    const mimeType = imageMime(bytes);
    if (!mimeType) throw invalid();
    await verifyPixels(bytes, mimeType, directory);
    const source=options.threadId&&this.sessionFiles?await this.sessionFiles.admitBytes(options.threadId,raw,basename(name)||'图片',{requestId:options.requestId??randomUUID(),purpose:'chat'}):undefined;
    const id = source?.id??(options.fixedId?z.string().uuid().parse(options.fixedId):randomUUID()); const extension = formats[mimeType];
    const path = source&&!isAppleImage(raw)?source.path:join(directory, `${id}.${extension}`);
    if(source){await mkdir(this.bindings,{recursive:true,mode:0o700});await atomicHistoryJson(join(this.bindings,id+'.json'),{threadId:options.threadId,fileId:source.id});}
    const existing=this.store.getAttachment(id);
    if(existing){if(existing.path!==path||!source&&createHash('sha256').update(await readFile(path)).digest('hex')!==createHash('sha256').update(bytes).digest('hex'))throw invalid('此图片编号已用于其他内容。',409);const {path:_,...value}=existing;return value;}

    const cleanName = basename(name).replace(/[\x00-\x1f\x7f]/g, '').slice(0, 200) || '图片';
    const stem = cleanName.slice(0, cleanName.length - extname(cleanName).length) || '图片';
    let file;
    let created = false;
    try {
      if(!source||isAppleImage(raw)){file = await open(path, 'wx', 0o600);created = true;await file.writeFile(bytes);await file.sync();await file.close(); file = undefined;}
      return this.store.addAttachment({ id, name: `${stem}.${extension}`, mimeType, size: bytes.length, path });
    } catch {
      await file?.close().catch(() => {});
      if (created) await unlink(path).catch(() => {});
      throw invalid('图片保存失败，请重新选择后再试。');
    }
  }
  private async binding(id:string):Promise<{threadId:string;fileId:string;delivery?:boolean}|undefined>{
    z.string().uuid().parse(id);try{const value=await historyJson<{threadId:string;fileId:string;delivery?:boolean}>(join(this.bindings,id+'.json'));z.string().uuid().parse(value.threadId);z.string().uuid().parse(value.fileId);return value;}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return;throw error;}
  }
  async location(threadId:string,id:string){
    const binding=await this.binding(id);
    if(binding?.threadId===threadId&&this.sessionFiles)return (await this.sessionFiles.get(threadId,binding.fileId)).path;
  }
  async assertSession(id:string,threadId?:string){
    if(!threadId)return;const binding=await this.binding(id);if(!binding||binding.threadId!==threadId)throw invalid('原上传不属于本次会话，请核对原操作。',409);
  }
  /** A legacy staging image is bound once, never to whichever Session is later on screen. */
  async freeze(id:string,threadId:string,fixedId:string):Promise<Attachment>{
    if(!this.sessionFiles)throw invalid('Session 文件存储尚未启用。',409);await mkdir(this.bindings,{recursive:true,mode:0o700});
    return withHistoryLock(this.bindings,id,async()=>{
      let binding=await this.binding(id);const attachment=this.store.getAttachment(id);if(!attachment)throw invalid('图片不存在。',404);
      if(!binding){await this.resolve([id]);const file=await this.sessionFiles!.admitPath(threadId,attachment.path,{requestId:id,purpose:'chat',name:attachment.name});binding={threadId,fileId:file.id};await atomicHistoryJson(join(this.bindings,id+'.json'),binding);}
      if(binding.threadId!==threadId)throw invalid('图片不属于当前会话。',404);
      const source=binding.delivery?{path:attachment.path,name:attachment.name,id:binding.fileId}:await this.sessionFiles!.get(threadId,binding.fileId);const frozen=await this.save(await readFile(source.path),source.name,{fixedId});await atomicHistoryJson(join(this.bindings,frozen.id+'.json'),{threadId,fileId:source.id,delivery:true});return frozen;
    });
  }
  async resolve(ids: string[],threadId?:string): Promise<string[]> {
    if (ids.length > 10 || new Set(ids).size !== ids.length || ids.some(id => !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))) throw invalid('每条消息最多发送 10 张不同的图片。');
    if (!ids.length) return [];
    const directory = await this.checkedDirectory();
    const paths: string[] = [];
    for (const id of ids) {
      const attachment = this.store.getAttachment(id);
      const extension = attachment ? formats[attachment.mimeType as ImageMime] : undefined;
      const binding=await this.binding(id);
      if(binding&&threadId&&threadId!==binding.threadId)throw invalid('图片不属于当前会话。',404);
      const primary=binding&&!binding.delivery&&this.sessionFiles?await this.sessionFiles.get(binding.threadId,binding.fileId):undefined;
      if (!attachment || !extension || attachment.path !== join(directory, `${id}.${extension}`)&&attachment.path!==primary?.path) throw invalid('图片不存在，请重新选择上传。');
      let file;
      try {
        if (dirname(await realpath(attachment.path)) !== directory&&await realpath(attachment.path)!==primary?.path) throw invalid();
        file = await open(attachment.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        const stat = await file.stat();
        if (!stat.isFile() || stat.nlink !== 1 || (!primary&&stat.size !== attachment.size) || stat.size > MAX_CODEX_IMAGE_BYTES || stat.size < 12) throw invalid();
        const bytes = Buffer.alloc(32);
        const read = await file.read(bytes, 0, bytes.length, 0);
        if (imageMime(bytes.subarray(0, read.bytesRead)) !== attachment.mimeType) throw invalid();
        paths.push(attachment.path);
      } catch { throw invalid('图片已失效，请移除后重新上传。'); }
      finally { await file?.close(); }
    }
    return paths;
  }
}
