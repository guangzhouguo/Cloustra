import {constants,type Stats} from 'node:fs';
import {lstat,open,readdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {homedir} from 'node:os';
import {basename,dirname,extname,join} from 'node:path';
import {Router} from 'express';
import {z} from 'zod';
import {checkedHostPath,hiddenHostEntry,hostPathSchema} from './host-file-access.js';
import {HOST_FILE_DOWNLOAD_LIMIT,HOST_TEXT_PREVIEW_LIMIT,type HostFilePage,type HostFilePreview} from '../shared/host-files.js';

const fail=(status:number,message:string)=>Object.assign(Error(message),{status});
const revision=(info:Stats)=>createHash('sha256').update([info.dev,info.ino,info.size,info.mtimeMs,info.ctimeMs].join(':')).digest('hex');
const textExtensions=new Set('.txt .md .markdown .json .jsonl .csv .tsv .yaml .yml .toml .ini .log .xml .html .htm .css .js .jsx .mjs .cjs .ts .tsx .py .go .rs .c .h .cpp .java .swift .sh .bash .zsh .sql .svg'.split(' '));
const textFile=(name:string)=>textExtensions.has(extname(name).toLowerCase())||/^(readme|license|makefile|dockerfile)(\.|$)/i.test(name);
function imageMime(data:Buffer):string|undefined {
  if(data.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return 'image/png';
  if(data[0]===255&&data[1]===216&&data[2]===255)return 'image/jpeg';
  if(/^GIF8[79]a/.test(data.subarray(0,6).toString('ascii')))return 'image/gif';
  if(data.subarray(0,4).toString('ascii')==='RIFF'&&data.subarray(8,12).toString('ascii')==='WEBP')return 'image/webp';
}

export async function listHostFiles(home:string,path?:string,search='',offset=0):Promise<HostFilePage>{
  const {root,target}=await checkedHostPath(home,path);
  const before=await lstat(target);if(!before.isDirectory())throw fail(400,'请选择文件夹。');
  const entries=(await readdir(target,{withFileTypes:true})).filter(e=>!hiddenHostEntry(e.name)&&!e.isSymbolicLink()&&(e.isDirectory()||e.isFile())&&e.name.toLocaleLowerCase().includes(search.toLocaleLowerCase()))
    .sort((a,b)=>Number(b.isDirectory())-Number(a.isDirectory())||a.name.localeCompare(b.name,'zh-CN'));
  const items=(await Promise.all(entries.slice(offset,offset+100).map(async entry=>{
    const path=join(target,entry.name),info=await lstat(path).catch(()=>null);
    return info&&!info.isSymbolicLink()&&(info.isDirectory()||info.isFile())?{name:entry.name,path,directory:info.isDirectory(),size:info.isFile()?info.size:null,modifiedAt:info.mtime.toISOString()}:null;
  }))).filter((item):item is NonNullable<typeof item>=>!!item);
  await checkedHostPath(home,target);
  const after=await lstat(target);if(after.dev!==before.dev||after.ino!==before.ino)throw fail(409,'文件夹位置已改变，请重新打开。');
  const shortcuts=[{name:'主目录',path:root}];
  for(const [folder,name] of [['Desktop','桌面'],['Documents','文稿'],['Downloads','下载'],['Pictures','图片']]){
    const path=join(root,folder),info=await lstat(path).catch(()=>null);
    if(info?.isDirectory()&&!info.isSymbolicLink())shortcuts.push({name,path});
  }
  return {root,path:target,parent:target===root?null:dirname(target),items,total:entries.length,nextOffset:offset+100<entries.length?offset+100:null,shortcuts};
}

/** Open once, verify inode/path before and after reads, bound allocations, and
 * reject changing files. No sendFile path re-open after validation. */
export async function readHostFile(home:string,path:string,mode:'preview'|'download',expected?:string){
  const {target}=await checkedHostPath(home,path),before=await lstat(target);
  if(!before.isFile())throw fail(400,'请选择普通文件。');
  if(mode==='download'&&before.size>HOST_FILE_DOWNLOAD_LIMIT)throw fail(413,'当前支持下载不超过 50 MB 的文件。');
  const handle=await open(target,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const info=await handle.stat(),version=revision(info);
    if(!info.isFile()||revision(before)!==version||expected&&expected!==version)throw fail(409,'文件已变化，请重新打开。');
    const limit=mode==='download'?HOST_FILE_DOWNLOAD_LIMIT:HOST_TEXT_PREVIEW_LIMIT;
    if(mode==='download'&&info.size>limit)throw fail(413,'当前支持下载不超过 50 MB 的文件。');
    const buffer=Buffer.alloc(Math.min(info.size,limit)+1);let length=0;
    while(length<buffer.length){const read=await handle.read(buffer,length,buffer.length-length,length);if(!read.bytesRead)break;length+=read.bytesRead;}
    await checkedHostPath(home,target);
    if(revision(await handle.stat())!==version||revision(await lstat(target))!==version||length!==Math.min(info.size,buffer.length))throw fail(409,'文件正在更新，请稍后重试。');
    return {bytes:buffer.subarray(0,Math.min(length,limit)),info,version,target};
  }finally{await handle.close();}
}

export async function previewHostFile(home:string,path:string):Promise<HostFilePreview>{
  const {bytes,info,version,target}=await readHostFile(home,path,'preview');
  const result:HostFilePreview={path:target,name:basename(target),size:info.size,modifiedAt:info.mtime.toISOString(),revision:version,kind:'download'};
  const mime=imageMime(bytes);
  if(mime&&info.size<=20*1024*1024)return {...result,kind:'image',mime};
  if(textFile(result.name)&&!bytes.includes(0)){
    try{return {...result,kind:'text',text:new TextDecoder('utf-8',{fatal:true}).decode(bytes,{stream:info.size>bytes.length}),truncated:info.size>bytes.length};}catch{/* Binary/non-UTF8 content is download-only. */}
  }
  return result;
}

export function hostFileRoutes(home=homedir()){
  const router=Router();
  router.use((_req,res,next)=>{res.setHeader('Cache-Control','no-store');next();});
  router.get('/',async(req,res)=>{
    const query=z.object({path:hostPathSchema.optional(),search:z.string().max(200).default(''),offset:z.coerce.number().int().min(0).max(1000000).default(0)}).strict().parse(req.query);
    res.json(await listHostFiles(home,query.path,query.search,query.offset));
  });
  router.get('/preview',async(req,res)=>{
    const {path}=z.object({path:hostPathSchema}).strict().parse(req.query);
    res.json(await previewHostFile(home,path));
  });
  router.get('/download',async(req,res)=>{
    const {path,revision}=z.object({path:hostPathSchema,revision:z.string().regex(/^[a-f0-9]{64}$/)}).strict().parse(req.query);
    const file=await readHostFile(home,path,'download',revision);
    res.setHeader('Content-Security-Policy',"sandbox; default-src 'none'");
    res.setHeader('Content-Disposition',`attachment; filename*=UTF-8''${encodeURIComponent(basename(file.target)).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16))}`);
    res.type('application/octet-stream').send(file.bytes);
  });
  router.use((error:NodeJS.ErrnoException,_req:unknown,_res:unknown,next:(error:unknown)=>void)=>{
    if(error.code==='EACCES'||error.code==='EPERM')next(fail(403,'主机暂时没有读取此位置的权限，请在主机上检查文件夹访问权限。'));
    else if(error.code==='ENOENT'||error.code==='ENOTDIR')next(fail(404,'文件或文件夹已不存在，请刷新目录。'));
    else next(error);
  });
  return router;
}
