import {createHash,randomUUID} from 'node:crypto';
import {readFile,writeFile,rename,unlink,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {z} from 'zod';
import sharp from './image-codec.js';
import {secureDirectory} from '../shared/private-files.mjs';
import {BOARD_COUNT,BOARD_HEADER_LIMIT,CLIPBOARD_TEXT_LIMIT,type BoardItem} from '../shared/clipboard.js';
import {boardList,boardRemove,boardText} from '../shared/remote/clipboard.js';
import {json,type DomainHandlers} from './remote/domain.js';
import type {RemoteContext} from './remote/types.js';

const fail=(message:string,status=400)=>Object.assign(Error(message),{status});
const descriptors=z.array(z.object({
 kind:z.enum(['text','file']),name:z.string().max(255).regex(/^[^/\\\x00-\x1f\x7f]*$/),
 size:z.number().int().nonnegative(),
}).strict()).min(1).max(BOARD_COUNT);
type Part={kind:'file'|'text';name:string;data:Buffer};
type Manifest={generation?:number;revision:string;items:BoardItem[];seen:{id:string;hash:string}[]};
function decode(bytes:Buffer):Part[]{
 const end=bytes.indexOf(10);
 if(end<1||end>BOARD_HEADER_LIMIT)throw fail('剪贴板附件头无效。');
 let header;
 try{header=descriptors.parse(JSON.parse(bytes.subarray(0,end).toString('utf8')));}
 catch{throw fail('剪贴板附件信息无效。');}
 let offset=end+1;
 const parts=header.map(({kind,name,size},index)=>{
  if(kind==='text'?(index!==0||name!==''||!size):(!name.trim()||name==='.'||name==='..'))throw fail('剪贴板条目无效。');
  const data=bytes.subarray(offset,offset+size);offset+=size;
  return {kind,name,data};
 });
 if(offset!==bytes.length)throw fail('未收到完整的剪贴板内容。');
 return parts;
}
function authorize(c:RemoteContext){c.signal.throwIfAborted();c.assertAuthorized();}
function digest(data:Buffer){return createHash('sha256').update(data).digest('hex');}

async function describe({name,kind,data}:Part):Promise<BoardItem>{
 const item:BoardItem={id:randomUUID(),created:Date.now(),name,size:data.length,kind};
 if(kind==='text'){
  if(data.length>CLIPBOARD_TEXT_LIMIT)throw fail('文字超过 256 KiB，请分段发送。',413);
  const text=data.toString('utf8');
  if(!text.trim()||!Buffer.from(text).equals(data))throw fail('请输入有效文字。');
  // Keep small items immediately copyable while bounding even fully escaped responses.
  return {...item,text:text.slice(0,1024),partial:text.length>1024};
 }
 if(/\.(png|jpe?g|webp|gif|avif|bmp)$/i.test(name)){
  try{
   const image=sharp(data,{limitInputPixels:32_000_000});
   const meta=await image.metadata();
   if(meta.format&&['png','jpeg','gif','webp','heif','bmp'].includes(meta.format)){
    const small=await image.rotate().resize(96,96,{fit:'cover'}).jpeg({quality:72}).toBuffer();
    return {...item,kind:'image',thumbnail:small.toString('base64')};
   }
  }catch{/* Unsupported raster data remains downloadable as an opaque file. */}
 }
 return item;
}

/** One board per host data directory. No path or host clipboard access is
 * accepted from the browser. Only the active manifest grants file access. */
export function createBoard(dataDir:string){
 const root=join(dataDir,'clipboard-board'),index=join(root,'index.json');
 let current:Promise<Manifest>|undefined;
 const drop=async(name:string)=>{await unlink(join(root,name)).catch(()=>{});};
 async function load(){
  secureDirectory(root);
  let doc:Manifest;
  try{doc=JSON.parse(await readFile(index,'utf8')) as Manifest;}
  catch(error){
   if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;
   doc={revision:randomUUID(),items:[],seen:[]};
  }
  if(!Array.isArray(doc.items)||doc.items.some(i=>!z.string().uuid().safeParse(i.id).success))throw fail('剪贴板索引损坏。',500);
  // Clean up uncommitted files from interrupted uploads on first access.
  for(const name of await readdir(root)){
   if(/^[0-9a-f-]{36}(\.tmp)?$/.test(name)&&!doc.items.some(i=>i.id===name))await drop(name);
  }
  return doc;
 }
 const read=()=>current??=load().catch(error=>{current=undefined;throw error;});
 async function lookup(id:string,hash:string){
  const found=(await read()).seen.find(x=>x.id===id);
  if(!found)return;
  if(found.hash!==hash)throw fail('这次发送的内容已变更，请重新发送。',409);
  return {status:200,body:{saved:true}};
 }
 // Serialize publication only. Readers see either the previous complete set or the new one.
 let tail=Promise.resolve();
 function serial<T>(work:()=>Promise<T>){
  const result=tail.then(work);tail=result.then(()=>{},()=>{});return result;
 }
 async function publish(c:RemoteContext,old:Manifest,rows:BoardItem[],seen=old.seen){
  const doc={generation:old.generation,revision:randomUUID(),items:rows,seen};
  const tmp=doc.revision+'.tmp';
  try{
   await writeFile(join(root,tmp),JSON.stringify(doc),{flag:'wx',mode:0o600,flush:true});
   authorize(c);
   await rename(join(root,tmp),index);
  }catch(e){await drop(tmp);throw e;}
  current=Promise.resolve(doc);
  await Promise.all(old.items.filter(i=>!rows.some(r=>r.id===i.id)).map(i=>drop(i.id)));
 }
 async function append(c:RemoteContext,id:string,raw:Buffer,parts:Part[]){
  const hash=digest(raw);
  const items=await Promise.all(parts.map(describe));
  return serial(async()=>{
   authorize(c);
   const old=await read();
   if(await lookup(id,hash))return json({saved:true});
   try{
    for(const [i,item] of items.entries()){
     authorize(c);
     await writeFile(join(root,item.id),parts[i].data,{mode:0o600,flag:'wx',flush:true});
    }
    await publish(c,old,[...items,...old.items].slice(0,BOARD_COUNT),[{id,hash},...old.seen].slice(0,128));
   }catch(e){await Promise.all(items.map(i=>drop(i.id)));throw e;}
   return json({saved:true});
  });
 }
 const handlers:DomainHandlers={
  'clipboard.board':async({body},c)=>{
   const {revision}=boardList.parse(body),doc=await read();authorize(c);
   return json({revision:doc.revision,...(doc.revision!==revision?{items:doc.items}:{})},200,{'Cache-Control':'no-store'});
  },
  'clipboard.boardText':async({body},c)=>{
   const {text,requestId}=boardText.parse(body),data=Buffer.from(text);
   return append(c,'text:'+requestId,data,[{kind:'text',name:'',data}]);
  },
  'clipboard.boardUpload':async({query},c,data)=>{
   if(!data)throw fail('缺少附件。');
   return append(c,query.requestId,data,decode(data));
  },
  'clipboard.boardRemove':async({body},c)=>serial(async()=>{
   const {ids}=boardRemove.parse(body),doc=await read();authorize(c);
   const keep=doc.items.filter(i=>!ids.includes(i.id));
   if(keep.length!==doc.items.length)await publish(c,doc,keep);
   return json({removed:true});
  }),
  'clipboard.boardFile':async({params},c)=>{
   const entry=(await read()).items.find(i=>i.id===params.id);authorize(c);
   if(!entry)throw fail('这条内容已移出剪贴板，请刷新。',404);
   return {kind:'file',status:200,httpHeaders:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'},
    file:{path:join(root,entry.id),name:entry.name||'clipboard.txt',mime:'application/octet-stream',size:entry.size,disposition:'attachment',sandbox:true}};
  },
 };
 // One serialized writer per account and physical host, including resets.
 // Reject late requests from older generations even after a restart.
 let active:number|undefined;
 async function activate(generation:number,c:RemoteContext){
  if(active!==generation)await serial(async()=>{
   const doc=await read();authorize(c);
   if((doc.generation??-1)>generation)throw fail('主机已切换，请刷新剪贴板。',409);
   if(doc.generation!==generation)await publish(c,{...doc,generation},[],[]);
   active=generation;
  });
  const guarded={...c,assertAuthorized(){
   authorize(c);
   if(active!==generation)throw fail('主机已切换，请刷新剪贴板。',409);
  }};
  guarded.assertAuthorized();return guarded;
 }
 return {handlers,lookup,activate};
}
