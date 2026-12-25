import {documentWorker, observeWorker, type RuntimeObserver} from './document-runtime.js';
import {collectionQuery} from '../shared/remote/collection.js';
import {collectionResponse} from './remote/collection.js';
import {domainBuilder,domainRouter,remoteBytes,remotePath,json} from './remote/domain.js';
import {PAINT_CONTRACTS} from '../shared/remote/paint.js';
import {spawn} from 'node:child_process';
import {lstat,mkdir,readFile,readdir,rename,rm,writeFile} from 'node:fs/promises';
import {basename,join,resolve,relative,isAbsolute,sep} from 'node:path';
import {homedir} from 'node:os';
import {randomUUID} from 'node:crypto';
import sharp from './image-codec.js';
import {z} from 'zod';
import {checkedPaintPath} from './paint-files.js';
import {paintDigest,withPaintOriginalLock,writePaintJournal} from './paint-original-sync.js';
import {restorePaintRegion} from './paint-precision.js';
import type {PaintSpace} from './paint-space.js';
import type {PaintLibraryEntry,PaintRect} from '../shared/paint.js';

const fail=(status:number,message:string)=>Object.assign(Error(message),{status});
const uuid=z.string().uuid(),hash=z.string().regex(/^[a-f0-9]{64}$/);
const rectSchema=z.object({x:z.number().int().min(0),y:z.number().int().min(0),width:z.number().int().min(1).max(2048),height:z.number().int().min(1).max(2048)}).strict();
const rectArray=(r:PaintRect)=>[r.x,r.y,r.width,r.height];
interface Metadata {width:number;height:number;format:'psd'|'psb';size:number;depth:number;identity:string[];layers:Array<{id:string;name:string;rect:number[];visible:boolean;opacity:number;blend:string;group:number;editable:false}>}
interface Project {version:1;id:string;path:string;name:string;member:boolean;meta:Metadata;tiles:Record<string,string>;revision:string;updatedAt:string;lastSave?:{region:string;hash:string;revision:string};export?:{revision:string;file:string}}
interface Region {project:string;rect:PaintRect;scale:.25|.5|1;revision:string;receipts:Record<string,string>}
let tail=Promise.resolve(),waiting=0;
/** Serialize expensive decoders across clients; a phone never runs the PSD parser. */
async function worker<T>(python:string,script:string,input:object,onRuntime?:RuntimeObserver,timeout=120000):Promise<T>{
 if(waiting>=8)throw fail(503,'主机正在处理图像，请稍后重试。');waiting++;
 const previous=tail;let release!:()=>void;tail=new Promise<void>(r=>{release=r;});await previous;
 try{return await new Promise<T>((resolveResult,reject)=>{
  const child=spawn(python,[script],{windowsHide:true,stdio:['pipe','pipe','pipe']}),chunks:Buffer[]=[];let length=0,problem=false;
  observeWorker(child,'layeredImages',onRuntime);
  const timer=setTimeout(()=>{problem=true;child.kill('SIGKILL');},timeout);
  child.stdout.on('data',(data:Buffer)=>{length+=data.length;if(length>6*1024*1024){problem=true;child.kill('SIGKILL');}else chunks.push(data);});
  child.stderr.resume();child.stdin.on('error',()=>{});
  child.once('error',()=>{clearTimeout(timer);reject(fail(503,'主机绘画解码器暂不可用。'));});
  child.once('close',code=>{clearTimeout(timer);let output;try{output=JSON.parse(Buffer.concat(chunks).toString());}catch{}
   if(problem)reject(fail(503,'主机处理尚未完成，请稍后重试。'));
   else if(code!==0||output?.error)reject(fail(output?.error?.includes('已在电脑上更新')?409:422,output?.error??'主机无法读取此工程。'));
   else resolveResult(output as T);
  });child.stdin.end(JSON.stringify(input));
 });}finally{waiting--;release();}
}
export class LayeredPaint {
 readonly directory:string;readonly regions:string;readonly home:string;private script:string;private python:string;
 private exports=new Map<string,{running:boolean;error?:string}>();
 constructor(private options:{dataDir:string;projectRoot:string;home?:string;onRuntime?:RuntimeObserver}){
  this.directory=join(options.dataDir,'paint-layered');this.regions=join(options.dataDir,'paint-layered-regions');this.home=options.home??homedir();
  this.script=documentWorker(options.projectRoot,'paint_layered.py');this.python=process.env.UW_PDF_PYTHON??resolve(options.dataDir,'pdf-editor-venv/bin/python');
 }
 folder(id:string){return join(this.directory,uuid.parse(id));}
 private async record(id:string):Promise<Project>{try{return JSON.parse(await readFile(join(this.folder(id),'project.json'),'utf8'));}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')throw fail(404,'分层工程暂不可用。');throw e;}}
 async has(id:string){if(!uuid.safeParse(id).success)return false;try{await this.record(id);return true;}catch(e){if((e as {status?:number}).status===404)return false;throw e;}}
 private async verify(p:Project){
  await checkedPaintPath(this.home,p.path);const s=await lstat(p.path,{bigint:true});
  if(!s.isFile()||JSON.stringify([s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].map(String))!==JSON.stringify(p.meta.identity))throw fail(409,'原工程已在电脑上更新。已保存的绘画保留，请先保留此工程再打开新版本。');
 }
 async read(id:string){const p=await this.record(id);await this.verify(p);return p;}
 private run<T>(p:Project,action:string,extra:object={},timeout?:number){return worker<T>(this.python,this.script,{path:p.path,folder:this.folder(p.id),identity:p.meta.identity,tiles:p.tiles,action,...extra},this.options.onRuntime,timeout);}
 private revision(p:Project){return paintDigest(Buffer.from(JSON.stringify([p.meta.identity,Object.entries(p.tiles).sort()])));}
 private persist(p:Project){return writePaintJournal(join(this.folder(p.id),'project.json'),p);}
 entry(p:Project):PaintLibraryEntry{return {id:p.id,name:p.name,width:p.meta.width,height:p.meta.height,revision:p.revision,updatedAt:p.updatedAt,source:{paintId:p.id},format:p.meta.format,size:p.meta.size,downloadUrl:`/api/paint/layered/${p.id}/export/file`,syncsOriginal:false,member:p.member,layered:true,note:'主机分层工程 · 绘画自动保存，原文件保留'};}
 async list(){const rows:PaintLibraryEntry[]=[];for(const id of await readdir(this.directory).catch(()=>[])){if(!uuid.safeParse(id).success)continue;const p=await this.record(id);if(!p.member)continue;let unavailable=false;try{await this.verify(p);}catch{unavailable=true;}rows.push({...this.entry(p),unavailable});}return rows;}
 async open(path:string){
  const checked=await checkedPaintPath(this.home,path),canonical=resolve(checked.target),inside=relative(resolve(this.options.dataDir),canonical);
  if(inside===''||!isAbsolute(inside)&&inside!=='..'&&!inside.startsWith('..'+sep))throw fail(403,'不能打开应用内部文件。');
  if(!/\.(psd|psb)$/i.test(canonical))throw fail(400,'请选择 PSD 或 PSB 工程。');
  const digest=paintDigest(Buffer.from('path:'+canonical)),id=`${digest.slice(0,8)}-${digest.slice(8,12)}-4${digest.slice(13,16)}-8${digest.slice(17,20)}-${digest.slice(20,32)}`;
  await mkdir(this.folder(id),{recursive:true,mode:0o700});
  return withPaintOriginalLock(this.directory,id,async()=>{
   if(await this.has(id)){const p=await this.read(id);p.member=true;await this.persist(p);return this.entry(p);}
   const meta=await worker<Metadata>(this.python,this.script,{path:canonical,folder:this.folder(id),action:'inspect'},this.options.onRuntime);
   const p:Project={version:1,id,path:canonical,name:basename(canonical),member:true,meta,tiles:{},revision:'',updatedAt:new Date().toISOString()};p.revision=this.revision(p);await this.verify(p);await this.persist(p);return this.entry(p);
  });
 }
 async remove(id:string){await withPaintOriginalLock(this.directory,id,async()=>{const p=await this.record(id);p.member=false;await this.persist(p);});}
 async overview(id:string,revision:string,side:number){
  const p=await this.read(id);if(p.revision!==revision)throw fail(409,'工程已更新，请重新打开总览。');
  const output=join(this.folder(id),`overview-${revision}-${side}.png`);
  try{await lstat(output);}catch{const temp=output+`.${randomUUID()}.png`;try{await this.run(p,'overview',{side,output:temp});await this.verify(p);await rename(temp,output);}finally{await rm(temp,{force:true});}}
  return output;
 }
 async region(id:string,revision:string,rect:PaintRect,scale:.25|.5|1){
  const p=await this.read(id);if(p.revision!==revision)throw fail(409,'工程已更新，请重新选择区域。');
  const rid=randomUUID(),folder=join(this.regions,rid);await mkdir(folder,{recursive:true,mode:0o700});
  try{
   await this.run(p,'region',{rect:rectArray(rect),scale,working:true,output:join(folder,'working.psd')});
   await this.run(p,'region',{rect:rectArray(rect),output:join(folder,'original.png')});
   await this.run(p,'region',{rect:rectArray(rect),scale,output:join(folder,'baseline.png')});
   await writePaintJournal(join(folder,'region.json'),{project:id,rect,scale,revision,receipts:{}} satisfies Region);
   return {id:rid,name:`绘画层--region-${rid}.psd`,rect,scale,pixelWidth:Math.ceil(rect.width*scale),pixelHeight:Math.ceil(rect.height*scale),imageUrl:`/api/paint/layered/regions/${rid}/image`,layered:true};
  }catch(e){await rm(folder,{recursive:true,force:true});throw e;}
 }
 async hasRegion(id:string){if(!uuid.safeParse(id).success)return false;try{await lstat(join(this.regions,id,'region.json'));return true;}catch{return false;}}
 private async regionRecord(id:string):Promise<Region>{uuid.parse(id);try{return JSON.parse(await readFile(join(this.regions,id,'region.json'),'utf8'));}catch{throw fail(404,'局部绘画已不可用。');}}
 async compose(id:string,bytes:Buffer,expectedRevision?:string){
  const initial=await this.regionRecord(id);
  return withPaintOriginalLock(this.directory,initial.project,async()=>{
   const r=await this.regionRecord(id),p=await this.read(r.project),fingerprint=paintDigest(bytes),folder=join(this.regions,id);
   const response=()=>({name:p.name,path:p.path,source:{paintId:p.id},revision:p.revision,entry:this.entry(p),syncsOriginal:false,note:'绘画层已保存到主机 · 原图层保留'});
   if(r.receipts[fingerprint]===p.revision||p.lastSave?.region===id&&p.lastSave.hash===fingerprint&&p.lastSave.revision===p.revision)return response();
   if((expectedRevision??r.revision)!==p.revision)throw fail(409,'工程已由另一设备更新，请重新选择区域。');
   const patch=join(folder,`upload-${randomUUID()}.psd`),png=patch+'.png';
   try{
    if(bytes.subarray(0,4).toString()==='8BPS'){
     await writeFile(patch,bytes,{mode:0o600});await worker(this.python,this.script,{path:patch,folder:folder,action:'extract',output:png,baseline:join(folder,'working.psd')},this.options.onRuntime);
     bytes=await readFile(png);
    }
    const pixelWidth=Math.ceil(r.rect.width*r.scale),pixelHeight=Math.ceil(r.rect.height*r.scale),decoded=await sharp(bytes,{limitInputPixels:2048**2}).ensureAlpha().toColourspace('srgb').raw().toBuffer({resolveWithObject:true});
    if(decoded.info.width!==pixelWidth||decoded.info.height!==pixelHeight)throw fail(409,'局部画布尺寸已改变，请保留原选区尺寸。');
    let pixels:Buffer=decoded.data;
    if(r.scale!==1){const [native,baseline]=await Promise.all(['original.png','baseline.png'].map(name=>sharp(join(folder,name)).ensureAlpha().raw().toBuffer()));pixels=restorePaintRegion(native,baseline,pixels,r.rect.width,r.rect.height,pixelWidth,pixelHeight);}
    await sharp(pixels,{raw:{width:r.rect.width,height:r.rect.height,channels:4}}).png().toFile(png);
    const result=await this.run<{tiles:Record<string,string>}>(p,'patch',{rect:rectArray(r.rect),patch:png});await this.verify(p);
    p.tiles=result.tiles;p.revision=this.revision(p);p.updatedAt=new Date().toISOString();
    // Immutable tile blobs land first. A single atomic manifest publishes the save.
    p.lastSave={region:id,hash:fingerprint,revision:p.revision};await this.persist(p);r.receipts[fingerprint]=p.revision;r.revision=p.revision;
    await writePaintJournal(join(folder,'region.json'),r);return response();
   }finally{await rm(patch,{force:true});await rm(png,{force:true});}
  });
 }
 async exportStart(id:string){
  const p=await this.read(id),key=id+':'+p.revision;
  if(p.export?.revision===p.revision)return {state:'ready',url:`/api/paint/layered/${id}/export/file?revision=${p.revision}`};
  const running=this.exports.get(key);if(running?.running)return {state:'running'};
  this.exports.set(key,{running:true});
  void (async()=>{
   const output=join(this.folder(id),`export-${p.revision}.${p.meta.format}`),temp=output+`.${randomUUID()}.tmp`;
   try{await this.run(p,'export',{output:temp},600000);await this.verify(p);await rename(temp,output);
    await withPaintOriginalLock(this.directory,id,async()=>{const current=await this.read(id);if(current.revision===p.revision){current.export={revision:p.revision,file:basename(output)};await this.persist(current);}});
    this.exports.set(key,{running:false});
   }catch(e){this.exports.set(key,{running:false,error:e instanceof Error?e.message:'导出未完成。'});}
   finally{await rm(temp,{force:true});}
  })();return {state:'running'};
 }
 async exportStatus(id:string){const p=await this.read(id);if(p.export?.revision===p.revision)return {state:'ready',url:`/api/paint/layered/${id}/export/file?revision=${p.revision}`,name:p.name};const job=this.exports.get(id+':'+p.revision);return {state:job?.running?'running':job?.error?'failed':'idle',error:job?.error};}
 async exported(id:string,revision?:string){const p=await this.read(id);if(!p.export||p.export.revision!==p.revision||revision&&p.revision!==revision)throw fail(409,'请先导出当前版本。');return {path:join(this.folder(id),p.export.file),name:p.name};}
}

/** Intercept only registered host projects; all flat image routes keep their behavior. */
export function createPaintLayeredHandlers(host:LayeredPaint,space:PaintSpace){
 const {handlers,register}=domainBuilder(PAINT_CONTRACTS);
 register('GET', '/api/paint/library', async (call) => {
    const wireQuery = call.query;
    const a = await space.list(), b = await host.list(), ids = new Set(b.map(x => x.id));
    return json(collectionResponse('paint',[...b,...a.items.filter(x=>!ids.has(x.id))],collectionQuery.parse(wireQuery)),200);
});
 register('POST', '/api/paint/library/open', async (call) => {
    if ((call.body as {layered?:unknown})?.layered !== true) {
        return undefined;
    }
    const value = z.object({ path: z.string().min(1).max(4096), layered: z.literal(true) }).strict().parse(call.body);
    return json(await host.open(value.path), 201);
});
 register('DELETE', '/api/paint/library/:id', async (call) => {
    if (!await host.has(call.params.id)) {
        return undefined;
    }
    await host.remove(call.params.id);
    return json(undefined, 204);
});
 register('GET', '/api/paint/source', async (call) => {
    const headers: Record<string, string> = {};
    const wireQuery = call.query;
    let source;
    try {
        source = JSON.parse(String(wireQuery.source));
    }
    catch {
        return undefined;
    }
    if (!source?.paintId || !await host.has(source.paintId)) {
        return undefined;
    }
    const p = await host.read(source.paintId), scale = z.coerce.number().min(.1).max(1).default(.1).parse(wireQuery.overviewScale), side = Math.max(1, Math.min(2048, Math.round(Math.max(p.meta.width, p.meta.height) * scale)));
    headers["Cache-Control"] = "no-store";
    return json({ name: p.name, width: p.meta.width, height: p.meta.height, revision: p.revision, source: { paintId: p.id }, layered: true, note: "独立绘画层 · 主机自动保存 · 原图层保留", overviewUrl: `/api/paint/layered/${p.id}/overview?revision=${p.revision}&side=${side}` }, 200, headers);
});
 register('POST', '/api/paint/regions', async (call) => {
    const id = (call.body as {source?:{paintId?:string}})?.source?.paintId;
    if (!id || !await host.has(id)) {
        return undefined;
    }
    const input = z.object({ revision: hash, rect: rectSchema, scale: z.union([z.literal(.25), z.literal(.5), z.literal(1)]).default(1) }).parse(call.body);
    return json(await host.region(id, input.revision, input.rect, input.scale), 201);
});
 register('POST', '/api/paint/regions/:id/compose', async (call, _context, upload) => {
    const { name: uploadName, mime: uploadMime, ...wireQuery } = call.query;
    if (!await host.hasRegion(call.params.id)) {
        return undefined;
    }
    if (!Buffer.isBuffer(upload) || !upload.length)
        throw fail(400, '未收到局部绘画。');
    return json(await host.compose(call.params.id, upload, hash.optional().parse(wireQuery.expectedRevision)), 200);
});
 // Resolved, validated assets live below .local in production. Allow that
 // directory only on these authenticated routes; never expose a static root.
 register('GET', '/api/paint/layered/regions/:id/image', async (call) => {
    const id = uuid.parse(call.params.id);
    if (!await host.hasRegion(id))
        throw fail(404, '局部画布暂不可用。');
    return await remotePath(resolve(host.regions, id, "working.psd"), "application/octet-stream");
});
 register('GET', '/api/paint/layered/:id/overview', async (call) => {
    const headers: Record<string, string> = {};
    const wireQuery = call.query;
    const id = uuid.parse(call.params.id), query = z.object({ revision: hash, side: z.coerce.number().int().min(1).max(2048).default(1024) }).strict().parse(wireQuery);
    headers["Cache-Control"] = "private, max-age=3600";
    return await remotePath(await host.overview(id, query.revision, query.side), "image/png", headers);
});
 register('GET', '/api/paint/layered/:id', async (call) => {
    const p = await host.read(uuid.parse(call.params.id));
    return json({ entry: host.entry(p), layers: [{ id: "paint", name: "绘画层", editable: true, visible: true }, ...p.meta.layers], note: "原图层只读；当前绘画保存在独立顶层。" }, 200);
});
 register('POST', '/api/paint/layered/:id/export', async (call) => {
    return json(await host.exportStart(uuid.parse(call.params.id)), 202);
});
 register('GET', '/api/paint/layered/:id/export', async (call) => {
    return json(await host.exportStatus(uuid.parse(call.params.id)), 200);
});
 register('GET', '/api/paint/layered/:id/export/file', async (call) => {
    const wireQuery = call.query;
    const file = await host.exported(uuid.parse(call.params.id), hash.optional().parse(wireQuery.revision));
    return await remotePath(file.path, "application/octet-stream", {}, file.name);
});
 return handlers;
}

export function paintLayeredRoutes(host:LayeredPaint,space:PaintSpace){return domainRouter(createPaintLayeredHandlers(host,space),PAINT_CONTRACTS,'/api/paint');}
