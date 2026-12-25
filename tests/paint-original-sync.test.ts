import {privateTemp} from './helpers/private-temp';
import express from 'express';
import {createServer} from 'node:http';
import {mkdir,readFile,readdir,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import sharp from 'sharp';
import {afterEach,expect,it} from 'vitest';
import {paintRegionRoutes} from '../src/server/paint-regions';
import {replacePaintOriginal} from '../src/server/paint-original-sync';
import {UwDocuments} from '../src/server/uw/documents';
import type {PaintSource,PaintRect} from '../src/shared/paint';

const cleanups:Array<()=>Promise<void>>=[],thread='11111111-1111-4111-8111-111111111111';
afterEach(async()=>{for(const cleanup of cleanups.splice(0))await cleanup();});
async function fixture(){
 const directory=privateTemp(join(tmpdir(),'paint-original-')),home=join(directory,'home'),dataDir=join(home,'data');
 await mkdir(join(home,'Pictures'),{recursive:true});await mkdir(dataDir);
 const documents=new UwDocuments({directory:join(dataDir,'documents'),python:process.env.BUTLER_TEST_PYTHON??resolve('.local/pdf-editor-venv/bin/python'),worker:resolve('scripts/uw-document-worker.py')});
 const options={dataDir,home,projectRoot:resolve('.'),documents};let router=paintRegionRoutes(options);
 const app=express();app.use('/api/paint',(req,res,next)=>router(req,res,next));
 app.use((error:any,_req:any,res:any,_next:any)=>res.status(error.status??(error.name==='ZodError'?400:500)).json({error:error.message}));
 const server=createServer(app);await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 const origin=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
 cleanups.push(async()=>{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));await documents.close();await rm(directory,{recursive:true,force:true});});
 const get=(url:string)=>fetch(origin+url);
 const source=async(value:PaintSource,live=true)=>{const response=await get('/api/paint/source?source='+encodeURIComponent(JSON.stringify(value))+(live?'&live=1':''));expect(response.status).toBe(200);return response.json();};
 const region=async(value:PaintSource,revision:string,rect:PaintRect,syncOriginal=true)=>fetch(origin+'/api/paint/regions',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({source:value,revision,rect,syncOriginal})});
 const compose=(id:string,patch:Buffer)=>fetch(origin+`/api/paint/regions/${id}/compose`,{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:new Uint8Array(patch)});
 return {home,dataDir,documents,get,source,region,compose,restart:()=>{router=paintRegionRoutes(options);}};
}
const solid=(width:number,height:number,background:string)=>sharp({create:{width,height,channels:4,background}}).png().toBuffer();

it('returns exact high-frequency original pixels and replaces only the selected PNG rows with a recoverable backup',async()=>{
 const f=await fixture(),path=join(f.home,'Pictures','detail.png'),width=1301,height=33,pixels=Buffer.alloc(width*height*4);
 for(let y=0;y<height;y++)for(let x=0;x<width;x++){const i=(y*width+x)*4;pixels[i]=(x+y)%2?255:0;pixels[i+1]=(x*91)%256;pixels[i+2]=(y*71+x)%256;pixels[i+3]=(x+y)%3?9:0;}
 const before=await sharp(pixels,{raw:{width,height,channels:4}}).png().toBuffer();await writeFile(path,before);
 const meta=await f.source({path});expect(meta).toMatchObject({source:{path},syncsOriginal:true,width,height,format:'png'});
 const rect={x:1051,y:7,width:127,height:13},created=await f.region(meta.source,meta.revision,rect);expect(created.status).toBe(201);const region=await created.json();
 expect(region.syncsOriginal).toBe(true);
 const extracted=await sharp(Buffer.from(await(await f.get(region.imageUrl)).arrayBuffer())).raw().toBuffer();
 for(let y=0;y<rect.height;y++)expect(extracted.subarray(y*rect.width*4,(y+1)*rect.width*4)).toEqual(pixels.subarray(((rect.y+y)*width+rect.x)*4,((rect.y+y)*width+rect.x+rect.width)*4));
 const patch=await solid(rect.width,rect.height,'red'),response=await f.compose(region.id,patch);expect(response.status).toBe(200);const saved=await response.json();
 expect(saved).toMatchObject({path,source:{path},syncsOriginal:true,format:'png'});expect(await readFile(saved.backupPath)).toEqual(before);
 const after=await sharp(await readFile(path)).raw().toBuffer();
 for(let y=0;y<height;y++)for(let x=0;x<width;x++){const i=(y*width+x)*4;expect(after.subarray(i,i+4)).toEqual(x>=rect.x&&x<rect.x+rect.width&&y>=rect.y&&y<rect.y+rect.height?Buffer.from([255,0,0,255]):pixels.subarray(i,i+4));}
 expect((await sharp(await readFile(path)).metadata())).toMatchObject({width,height,format:'png'});
 f.restart();const retry=await f.compose(region.id,patch);expect(retry.status).toBe(200);expect(await retry.json()).toEqual(saved);
 expect((await f.source({path})).revision).toBe(saved.revision);
});

it('serializes distinct regions of one original and rejects stale retries after an external edit',async()=>{
 const f=await fixture(),path=join(f.home,'Pictures','source.png');await writeFile(path,await solid(16,16,'blue'));
 const meta=await f.source({path}),rect={x:0,y:0,width:4,height:4};
 const a=await(await f.region({path},meta.revision,rect)).json(),b=await(await f.region({path},meta.revision,{...rect,x:8})).json(),patch=await solid(4,4,'red');
 const results=await Promise.all([f.compose(a.id,patch),f.compose(b.id,patch)]);expect(results.map(value=>value.status).sort()).toEqual([200,409]);
 const winner=results[0].status===200?a:b;
 await writeFile(path,await solid(16,16,'white'));const external=await readFile(path);
 expect((await f.compose(winner.id,patch)).status).toBe(409);expect(await readFile(path)).toEqual(external);
 expect((await f.region({path},meta.revision,rect)).status).toBe(409);
});

it('allows successive edits of the same region across restart while rejecting external changes',async()=>{
 const f=await fixture(),path=join(f.home,'Pictures','successive.png');await writeFile(path,await solid(16,16,'blue'));
 const meta=await f.source({path}),region=await(await f.region({path},meta.revision,{x:2,y:3,width:4,height:4})).json();
 const first=await f.compose(region.id,await solid(4,4,'red'));expect(first.status).toBe(200);const firstBytes=await readFile(path);f.restart();
 const second=await f.compose(region.id,await solid(4,4,'green'));expect(second.status).toBe(200);const saved=await second.json();expect(await readFile(saved.backupPath)).toEqual(firstBytes);
 expect([...await sharp(await readFile(path)).extract({left:2,top:3,width:1,height:1}).raw().toBuffer()]).toEqual([0,128,0,255]);
 expect([...await sharp(await readFile(path)).extract({left:1,top:3,width:1,height:1}).raw().toBuffer()]).toEqual([0,0,255,255]);
 await writeFile(path,await solid(16,16,'white'));const external=await readFile(path);
 expect((await f.compose(region.id,await solid(4,4,'black'))).status).toBe(409);expect(await readFile(path)).toEqual(external);
});

it('keeps an unchanged JPEG byte-for-byte, rejects dimension changes, and preserves the format for edited JPEG and WebP',async()=>{
 const f=await fixture();
 for(const format of ['jpeg','webp'] as const){
  const path=join(f.home,'Pictures',`photo.${format}`),before=await sharp(await solid(32,24,'blue'))[format]().toBuffer();await writeFile(path,before);
  const meta=await f.source({path}),region=await(await f.region({path},meta.revision,{x:3,y:4,width:8,height:6})).json(),same=Buffer.from(await(await f.get(region.imageUrl)).arrayBuffer());
  const unchanged=await f.compose(region.id,same);expect(unchanged.status).toBe(200);expect(await unchanged.json()).toMatchObject({unchanged:true,path,syncsOriginal:true});expect(await readFile(path)).toEqual(before);
  expect((await f.compose(region.id,await solid(9,6,'red'))).status).toBe(409);expect(await readFile(path)).toEqual(before);
  const response=await f.compose(region.id,await solid(8,6,'red'));expect(response.status).toBe(200);const output=await response.json();
  expect(await sharp(await readFile(path)).metadata()).toMatchObject({width:32,height:24,format});expect(output.format).toBe(format);
  if(format==='jpeg')expect(output.note).toMatch(/JPEG.*有损/);
  else expect([...await sharp(await readFile(path)).ensureAlpha().extract({left:3,top:4,width:1,height:1}).raw().toBuffer()]).toEqual([255,0,0,255]);
  const edited=await readFile(path),samePixels=await sharp(await solid(8,6,'red')).png({compressionLevel:0}).toBuffer();
  const resaved=await f.compose(region.id,samePixels);expect(resaved.status).toBe(200);expect(await resaved.json()).toMatchObject({unchanged:true});expect(await readFile(path)).toEqual(edited);
 }
});

it('refuses an external write during commit preparation and retains the original backup',async()=>{
 const f=await fixture(),path=join(f.home,'Pictures','race.png'),backupPath=join(f.dataDir,'backup.png'),before=await solid(8,8,'blue'),external=await solid(8,8,'white');await writeFile(path,before);
 await expect(replacePaintOriginal({home:f.home,path,before,after:await solid(8,8,'red'),backupPath,prepare:async()=>{await writeFile(path,external);}})).rejects.toMatchObject({status:409});
 expect(await readFile(path)).toEqual(external);expect(await readFile(backupPath)).toEqual(before);expect(await readdir(join(f.home,'Pictures'))).toEqual(['race.png']);
});

it('reads M external originals live and refreshes the same source card without rewriting immutable snapshots',async()=>{
 const f=await fixture(),path=join(f.home,'Pictures','shared.png'),before=await solid(40,30,'blue');await writeFile(path,before);
 const document=await f.documents.open(thread,path),source={threadId:thread,documentId:document.id,revision:0};
 await writeFile(path,await solid(40,30,'green'));
 const oldMeta=await f.source(source,false),live=await f.source(source);expect(live.revision).not.toBe(oldMeta.revision);expect(live).toMatchObject({syncsOriginal:true,source});
 const selected=await f.region(live.source,live.revision,{x:2,y:2,width:5,height:5});expect(selected.status).toBe(201);const region=await selected.json();
 expect([...await sharp(Buffer.from(await(await f.get(region.imageUrl)).arrayBuffer())).extract({left:0,top:0,width:1,height:1}).raw().toBuffer()]).toEqual([0,128,0,255]);
 const response=await f.compose(region.id,await solid(5,5,'red'));expect(response.status).toBe(200);const output=await response.json();
 expect(output).toMatchObject({path,syncsOriginal:true,document:{threadId:thread,sourcePath:path,sourceKey:document.sourceKey}});
 expect((await f.documents.download(thread,document.id,0)).bytes).toEqual(before);
 const items=(await f.documents.list(thread)).items;expect(new Set(items.map(item=>item.sourceKey))).toEqual(new Set([document.sourceKey]));expect(items.every(item=>item.latestSourceId===output.document.id)).toBe(true);
 expect((await f.documents.download(thread,output.document.id,0)).bytes).toEqual(await readFile(path));
});

it('uses a working copy for uploads and annotated M revisions and never exposes private snapshots as writable originals',async()=>{
 const f=await fixture(),path=join(f.home,'Pictures','annotated.png'),before=await solid(40,30,'blue');await writeFile(path,before);
 const external=await f.documents.open(thread,path),annotated=await f.documents.save(thread,external.id,{requestId:randomUUID(),revision:0,edits:[{page:1,type:'rect',rect:{x:.4,y:.4,width:.1,height:.1},color:'#ff0000'}]}),upload=await f.documents.openBytes(thread,before,'upload.png');
 for(const document of [annotated,upload]){
  const original=(await f.documents.download(thread,document.id,document.revision)).bytes,source={threadId:thread,documentId:document.id,revision:document.revision},meta=await f.source(source);
  expect(meta.syncsOriginal).toBe(false);
  const region=await(await f.region(meta.source,meta.revision,{x:0,y:0,width:3,height:3})).json(),response=await f.compose(region.id,await solid(3,3,'red'));expect(response.status).toBe(200);const result=await response.json();
  expect(result.syncsOriginal).toBe(false);expect(result.path).not.toBe(path);expect(result.path).not.toBe(document.sourcePath);
  expect((await f.documents.download(thread,document.id,document.revision)).bytes).toEqual(original);
 }
 expect(await readFile(path)).toEqual(before);
 const privatePath=join(f.dataDir,'private.png');await writeFile(privatePath,before);expect((await f.source({path:privatePath})).syncsOriginal).toBe(false);
});

it('rejects an original replaced with a symlink without changing its target',async context=>{
 const f=await fixture(),path=join(f.home,'Pictures','safe.png'),outside=join(f.home,'outside.png'),before=await solid(12,12,'blue');await writeFile(path,before);await writeFile(outside,before);
 const meta=await f.source({path}),region=await(await f.region({path},meta.revision,{x:0,y:0,width:2,height:2})).json();
 await rm(path);
 try{await symlink(outside,path);}catch(error){
  if(process.platform==='win32'&&(error as NodeJS.ErrnoException).code==='EPERM'){context.skip('Windows denied fixture symlink creation');return;}
  throw error;
 }
 expect((await f.compose(region.id,await solid(2,2,'red'))).status).toBe(403);expect(await readFile(outside)).toEqual(before);
 expect((await readdir(join(f.home,'Pictures')))).toEqual(['safe.png']);
});
