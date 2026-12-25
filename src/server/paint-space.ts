import {collectionQuery} from '../shared/remote/collection.js';
import {collectionPage} from './remote/collection.js';
import {domainBuilder,domainRouter,remoteBytes,remotePath,json} from './remote/domain.js';
import {PAINT_CONTRACTS} from '../shared/remote/paint.js';
import {constants,realpathSync} from 'node:fs';
import {access,lstat,mkdir,open,readFile,readdir,rename,rm} from 'node:fs/promises';
import {basename,dirname,extname,isAbsolute,join,relative,resolve,sep} from 'node:path';
import {homedir} from 'node:os';
import {randomUUID} from 'node:crypto';
import sharp from './image-codec.js';
import {z} from 'zod';
import {isPaintFilename,isRegionFilename,MAX_PAINT_BYTES,type PaintLibraryEntry} from '../shared/paint.js';
import {checkedPaintPath,readComputerPaintFile} from './paint-files.js';
import {paintDigest,replacePaintOriginal,withPaintOriginalLock,writePaintJournal} from './paint-original-sync.js';

const fail=(status:number,message:string)=>Object.assign(Error(message),{status}),uuid=z.string().uuid(),revision=z.string().regex(/^[a-f0-9]{64}$/);
const safeName=z.string().min(1).max(240).refine(name=>!/[\/\\\u0000-\u001f]/u.test(name)&&isPaintFilename(name),'请选择支持的图片或 PSD 文件。');
interface ImageInfo {format:string;width?:number;height?:number;depth?:string;thumbnail:boolean}
interface RecordData {version:1;id:string;name:string;member:boolean;deferred?:boolean;sourcePath?:string;master?:string;updatedAt:string;revision:string;size:number;info:ImageInfo;note?:string}
const inside=(root:string,path:string)=>{const local=relative(root,path);return local===''||!isAbsolute(local)&&local!=='..'&&!local.startsWith('..'+sep);};
function stableId(key:string){const hash=paintDigest(Buffer.from(key));return `${hash.slice(0,8)}-${hash.slice(8,12)}-4${hash.slice(13,16)}-8${hash.slice(17,20)}-${hash.slice(20,32)}`;}
async function inspect(bytes:Buffer,name:string):Promise<ImageInfo>{
 safeName.parse(name);
 if(bytes.length<1)throw fail(400,'未收到作品文件。');
 if(bytes.subarray(0,4).toString()==='8BPS'){
  if(bytes.length<40||![1,2].includes(bytes.readUInt16BE(4))||bytes.readUInt16BE(12)<1||bytes.readUInt16BE(12)>56||![1,8,16,32].includes(bytes.readUInt16BE(22)))throw fail(415,'PSD 文件不完整。');
  const width=bytes.readUInt32BE(18),height=bytes.readUInt32BE(14);if(!width||!height||width*height>100000000)throw fail(413,'作品尺寸超过支持范围。');
  return {format:bytes.readUInt16BE(4)===2?'psb':'psd',width,height,thumbnail:false};
 }
 if(/\.(psd|psb)$/i.test(name))throw fail(415,'PSD 文件不完整。');
 if(/\.(pcraft|ora)$/i.test(name))return {format:extname(name).slice(1).toLowerCase(),thumbnail:false};
 try{
  const meta=await sharp(bytes,{limitInputPixels:100000000}).metadata(),swap=(meta.orientation??1)>=5;
  if(!meta.width||!meta.height||!meta.format||!['png','jpeg','webp','gif','tiff','svg'].includes(meta.format))throw Error('Invalid image');
  return {format:meta.format,width:swap?meta.height:meta.width,height:swap?meta.width:meta.height,depth:meta.depth,thumbnail:['png','jpeg','webp','gif','tiff','heif'].includes(meta.format)};
 }catch{
  // BMP is supported by the editor, though not every Sharp build decodes it.
  if(bytes.length>=54&&bytes.subarray(0,2).toString()==='BM')return {format:'bmp',width:Math.abs(bytes.readInt32LE(18)),height:Math.abs(bytes.readInt32LE(22)),thumbnail:false};
  throw fail(415,'作品格式无法读取，或尺寸超过支持范围。');
 }
}
async function writeBytes(path:string,bytes:Buffer){
 const temporary=path+`.${randomUUID()}.tmp`,handle=await open(temporary,'wx',0o600);
 try{try{await handle.writeFile(bytes);await handle.sync();}finally{await handle.close();}await rename(temporary,path);}
 finally{await rm(temporary,{force:true});}
}
/** PS owns one computer-wide library, independently of every Codex M collection. */
export class PaintSpace {
 readonly directory:string;readonly lockDirectory:string;readonly home:string;private dataDirectory:string;
 constructor(options:{dataDir:string;home?:string}){
  try{this.dataDirectory=realpathSync(options.dataDir);}catch{this.dataDirectory=resolve(options.dataDir);}
  this.directory=join(this.dataDirectory,'paint-library');this.lockDirectory=join(this.dataDirectory,'paint-regions');this.home=options.home??homedir();
 }
 private folder(id:string){return join(this.directory,uuid.parse(id));}
 private async record(id:string,removed=false):Promise<RecordData>{
  let value:RecordData;try{value=JSON.parse(await readFile(join(this.folder(id),'entry.json'),'utf8'));}catch{throw fail(404,'PS 作品暂不可用。');}
  if(value.version!==1||value.id!==id||!removed&&!value.member&&!value.deferred||value.master&&(!/^master\.[a-z0-9]+$/.test(value.master)||!isPaintFilename(value.master)))throw fail(404,'PS 作品记录无效。');
  return value;
 }
 private persist(record:RecordData){return writePaintJournal(join(this.folder(record.id),'entry.json'),record);}
 private entry(record:RecordData,info:ImageInfo,hash:string,size:number,updatedAt:string,writable:boolean):PaintLibraryEntry{
  return {id:record.id,name:record.name,width:info.width,height:info.height,revision:hash,updatedAt,source:{paintId:record.id},format:info.format,size,member:record.member,downloadUrl:`/api/paint/library/${record.id}/file`,...(info.thumbnail?{thumbnailUrl:`/api/paint/library/${record.id}/thumbnail?revision=${hash}`}:{ }),...(record.sourcePath?{sourcePath:record.sourcePath}:{}),syncsOriginal:!!record.sourcePath&&!record.master&&writable,...(record.note?{note:record.note}:{})};
 }
 async read(id:string){
  const record=await this.record(id),path=record.master?join(this.folder(id),record.master):record.sourcePath;
  if(!path)throw fail(404,'PS 作品的原文件暂不可用。');
  const boundaryHome=record.master?this.directory:this.home;
  if(!record.master&&inside(this.dataDirectory,path))throw fail(403,'不能将应用内部文件作为本机原图。');
  const file=await readComputerPaintFile(boundaryHome,path,isRegionFilename(record.name)?200*1024*1024:MAX_PAINT_BYTES),info=await inspect(file.bytes,record.name),stat=await lstat(path);
  let writable=false;try{await access(path,constants.W_OK);await access(dirname(path),constants.W_OK);writable=stat.nlink===1;}catch{}
  const hash=paintDigest(file.bytes),entry=this.entry(record,info,hash,file.bytes.length,stat.mtime.toISOString(),writable);
  return {...file,name:record.name,revision:hash,path,boundaryHome,writable,info,entry};
 }
 async list():Promise<{items:PaintLibraryEntry[]}>{
  const names=await readdir(this.directory).catch(()=>[]),items:PaintLibraryEntry[]=[];
  for(const id of names){if(!uuid.safeParse(id).success)continue;
   let record:RecordData;try{record=await this.record(id);if(!record.member)continue;}catch{continue;}
   try{items.push((await this.read(id)).entry);}catch{items.push({...this.entry(record,record.info,record.revision,record.size,record.updatedAt,false),unavailable:true,note:'原文件暂不可用，请恢复原文件后再打开。'});}
  }
  return {items:items.sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt))};
 }
 async open(path:string):Promise<PaintLibraryEntry>{
  const checked=await checkedPaintPath(this.home,path),canonical=resolve(checked.target);
  if(inside(this.dataDirectory,canonical))throw fail(403,'不能将应用内部文件作为本机原图。');
  const id=stableId('path:'+canonical);
  return withPaintOriginalLock(this.lockDirectory,this.folder(id),async()=>{
   let record:RecordData|undefined;try{record=await this.record(id,true);}catch(error){if((error as {status?:number}).status!==404)throw error;}
   if(record){record.member=true;delete record.deferred;await this.persist(record);return (await this.read(id)).entry;}
   const file=await readComputerPaintFile(this.home,canonical,isRegionFilename(canonical)?200*1024*1024:MAX_PAINT_BYTES),info=await inspect(file.bytes,file.name);
   await mkdir(this.folder(id),{recursive:true,mode:0o700});
   await this.persist({version:1,id,name:file.name,member:true,sourcePath:canonical,updatedAt:new Date().toISOString(),revision:paintDigest(file.bytes),size:file.bytes.length,info});
   return (await this.read(id)).entry;
  });
 }
 async upload(bytes:Buffer,name:string,target?:{id:string;revision:string;forcePrivate?:boolean;note?:string},membership:'member'|'deferred'='member'):Promise<PaintLibraryEntry>{
  if(bytes.length>MAX_PAINT_BYTES)throw fail(413,'完整作品请选择不超过 50 MB 的文件。');
  const info=await inspect(bytes,name),hash=paintDigest(bytes),id=target?uuid.parse(target.id):randomUUID();
  if(target)revision.parse(target.revision);
  return withPaintOriginalLock(this.lockDirectory,this.folder(id),async()=>{
   if(!target){
    const folder=this.folder(id),master=`master.${info.format==='jpeg'?'jpg':info.format}`;await mkdir(folder,{recursive:true,mode:0o700});await writeBytes(join(folder,master),bytes);
    await this.persist({version:1,id,name,master,member:membership==='member',deferred:membership==='deferred',updatedAt:new Date().toISOString(),revision:hash,size:bytes.length,info});return (await this.read(id)).entry;
   }
   const initial=await this.read(id);
   return withPaintOriginalLock(this.lockDirectory,initial.path,async()=>{
    const current=await this.read(id);if(current.path!==initial.path)throw fail(409,'作品已更新，请重新打开。');
    if(current.revision===hash)return current.entry;
    if(current.revision!==target.revision)throw fail(409,'作品已更新，请重新打开后再保存。');
    const record=await this.record(id),folder=this.folder(id),backupPath=join(folder,`backup-${current.revision}.${current.info.format==='jpeg'?'jpg':current.info.format}`);
    const useCurrent=current.writable&&current.info.format===info.format&&(!target.forcePrivate||!!record.master);
    if(useCurrent)await replacePaintOriginal({home:current.boundaryHome,path:current.path,before:current.bytes,after:bytes,backupPath,prepare:async()=>{}});
    else{
     await writeBytes(backupPath,current.bytes);
     // Switching native formats changes the private master, never the original's extension.
     const master=`master.${info.format==='jpeg'?'jpg':info.format}`;await writeBytes(join(folder,master),bytes);
     if((await this.read(id)).revision!==current.revision)throw fail(409,'原图已更新，请重新打开后再保存。');
     record.master=master;record.name=name;
     record.note=target.note??(record.sourcePath?'修改已保存在同一 PS 作品的独立主文件中；本机原文件保留。':undefined);
    }
    record.info=info;record.revision=hash;record.size=bytes.length;record.updatedAt=new Date().toISOString();if(target.note)record.note=target.note;await this.persist(record);return (await this.read(id)).entry;
   });
  });
 }
 async remove(id:string){return withPaintOriginalLock(this.lockDirectory,this.folder(id),async()=>{const record=await this.record(id,true);record.member=false;delete record.deferred;await this.persist(record);});}
}
export function createPaintLibraryHandlers(space:PaintSpace){
 const {handlers,register}=domainBuilder(PAINT_CONTRACTS);
 register('GET', '/api/paint/library', async (call, _context, upload) => {
    const headers: Record<string, string> = {};
    const wireQuery = call.query;
    return json(collectionPage('paint',(await space.list()).items,collectionQuery.parse(wireQuery).cursor), 200, headers);
});
 register('POST', '/api/paint/library/open', async (call, _context, upload) => {
    const headers: Record<string, string> = {};
    const wireQuery = call.query;
    const { path } = z.object({ path: z.string().min(1).max(4096).refine(isAbsolute) }).strict().parse(call.body);
    return json(await space.open(path), 201, headers);
});
 register('POST', '/api/paint/library/upload', async (call, _context, upload) => {
    const headers: Record<string, string> = {};
    const { name: uploadName, mime: uploadMime, ...wireQuery } = call.query;
    const query = z.object({ id: uuid.optional(), revision: revision.optional(), membership: z.literal('deferred').optional() }).strict().refine(value => !!value.id === !!value.revision).parse(wireQuery);
    let name: string;
    try {
        name = decodeURIComponent((uploadName === undefined ? undefined : encodeURIComponent(uploadName)) ?? 'Canvas.psd');
    }
    catch {
        throw fail(400, '作品名称无效。');
    }
    if (!Buffer.isBuffer(upload) || !upload.length)
        throw fail(400, '未收到作品文件。');
    return json(await space.upload(upload, name, query.id ? { id: query.id, revision: query.revision! } : undefined, query.membership ?? "member"), query.id ? 200 : 201, headers);
});
 register('GET', '/api/paint/library/:id/file', async (call, _context, upload) => {
    const headers: Record<string, string> = {};
    const wireQuery = call.query;
    const query = z.object({ revision: revision.optional() }).strict().parse(wireQuery), file = await space.read(uuid.parse(call.params.id));
    if (query.revision && query.revision !== file.revision)
        throw fail(409, '作品已更新，请重新打开。');
    headers["Content-Disposition"] = `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`;
    headers["Content-Security-Policy"] = "sandbox; default-src 'none'";
    return remoteBytes(file.bytes, "application/octet-stream", headers);
});
 register('GET', '/api/paint/library/:id/thumbnail', async (call, _context, upload) => {
    const headers: Record<string, string> = {};
    const wireQuery = call.query;
    const query = z.object({ revision: revision.optional() }).strict().parse(wireQuery), file = await space.read(uuid.parse(call.params.id));
    if (query.revision && query.revision !== file.revision)
        throw fail(409, '作品已更新，请刷新作品列表。');
    if (!file.info.thumbnail)
        throw fail(415, '此格式请完整打开。');
    return remoteBytes(await sharp(file.bytes, { limitInputPixels: 100000000 }).rotate().resize({ width: 512, height: 512, fit: "inside", withoutEnlargement: true }).webp({ quality: 72 }).toBuffer(), "image/webp", headers);
});
 register('DELETE', '/api/paint/library/:id', async (call, _context, upload) => {
    const headers: Record<string, string> = {};
    const wireQuery = call.query;
    await space.remove(uuid.parse(call.params.id));
    return json(undefined, 204, headers);
});return handlers;
}

export function paintLibraryRoutes(space:PaintSpace){return domainRouter(createPaintLibraryHandlers(space),PAINT_CONTRACTS,'/api/paint/library');}
