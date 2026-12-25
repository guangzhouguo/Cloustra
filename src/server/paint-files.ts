import {domainBuilder,domainRouter,remoteBytes,remotePath,json} from './remote/domain.js';
import {PAINT_CONTRACTS} from '../shared/remote/paint.js';
import {constants} from 'node:fs';
import {lstat,open,readdir} from 'node:fs/promises';
import {homedir} from 'node:os';
import {basename,dirname,join} from 'node:path';
import {checkedHostPath as checkedPaintPath,hostPathSchema as pathSchema,hiddenHostEntry as hidden} from './host-file-access.js';
export {checkedHostPath as checkedPaintPath} from './host-file-access.js';
import {z} from 'zod';
import {isPaintFilename,MAX_PAINT_BYTES,type PaintComputerPage} from '../shared/paint.js';
const fail=(status:number,message:string)=>Object.assign(Error(message),{status});
/** Read-only browsing uses the selected computer's existing pairing boundary. */
export function createPaintFileHandlers(home=homedir()){
 const {handlers,register}=domainBuilder(PAINT_CONTRACTS);
 register('GET', '/api/paint/files', async (call, _context, upload) => {
    const headers: Record<string, string> = {};
    const wireQuery = call.query;
    const query = z.object({ path: pathSchema.optional(), offset: z.coerce.number().int().min(0).max(1000000).default(0) }).strict().parse(wireQuery);
    const { root, target } = await checkedPaintPath(home, query.path);
    if (!(await lstat(target)).isDirectory())
        throw fail(400, '请选择文件夹。');
    const entries = (await readdir(target, { withFileTypes: true })).filter(e => !hidden(e.name) && !e.isSymbolicLink() && (e.isDirectory() || e.isFile() && isPaintFilename(e.name)))
        .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name, 'zh-CN'));
    const items = (await Promise.all(entries.slice(query.offset, query.offset + 100).map(async (e) => {
        const path = join(target, e.name), info = await lstat(path).catch(() => null);
        return info && !info.isSymbolicLink() && (info.isDirectory() || info.isFile()) ? { name: e.name, path, directory: info.isDirectory(), size: info.isFile() ? info.size : null } : null;
    }))).filter((x): x is NonNullable<typeof x> => !!x);
    await checkedPaintPath(home, target);
    const page: PaintComputerPage = { path: target, parent: target === root ? null : dirname(target), items, nextOffset: query.offset + 100 < entries.length ? query.offset + 100 : null };
    return json(page, 200, headers);
});
 register('GET', '/api/paint/file', async (call, _context, upload) => {
    const headers: Record<string, string> = {};
    const wireQuery = call.query;
    const { path } = z.object({ path: pathSchema }).strict().parse(wireQuery);
    const file = await readComputerPaintFile(home, path);
    headers["Cache-Control"] = "no-store";
    headers["Content-Security-Policy"] = "sandbox; default-src 'none'";
    headers["Content-Disposition"] = `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`;
    return remoteBytes(file.bytes, "application/octet-stream", headers);
});
 return handlers;
}
export async function readComputerPaintFile(home:string,path:string,maxBytes=MAX_PAINT_BYTES){
 pathSchema.parse(path);const {target}=await checkedPaintPath(home,path);
 if(!isPaintFilename(basename(target)))throw fail(415,'请选择图片、PSD 或 PhotoCraft 文件。');
 const handle=await open(target,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{
  const info=await handle.stat();if(!info.isFile())throw fail(400,'请选择普通图片文件。');
  if(info.size<1||info.size>maxBytes)throw fail(413,`请选择不超过 ${Math.floor(maxBytes/1024/1024)} MB 的文件。`);
  const bytes=Buffer.alloc(info.size+1);let offset=0;
  while(offset<bytes.length){const read=await handle.read(bytes,offset,bytes.length-offset,offset);if(!read.bytesRead)break;offset+=read.bytesRead;}
  const after=await handle.stat();await checkedPaintPath(home,path);
  if(offset!==info.size||after.size!==info.size||after.mtimeMs!==info.mtimeMs||after.ctimeMs!==info.ctimeMs)throw fail(409,'文件正在更新，请重新选择。');
  return {bytes:bytes.subarray(0,offset),name:basename(target)};
 }finally{await handle.close();}
}

export function paintFileRoutes(home=homedir()){return domainRouter(createPaintFileHandlers(home),PAINT_CONTRACTS,'/api/paint');}
