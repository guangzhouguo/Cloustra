import express from 'express';
import {createServer} from 'node:http';
import {mkdir,mkdtemp,readFile,realpath,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import sharp from 'sharp';
import {afterEach,expect,it} from 'vitest';
import {paintRegionRoutes} from '../src/server/paint-regions';
import type {PaintRect} from '../src/shared/paint';

const cleanups:Array<()=>Promise<void>>=[];
afterEach(async()=>{for(const cleanup of cleanups.splice(0))await cleanup();});
async function fixture(width=24,height=16){
 const directory=await realpath(await mkdtemp(join(tmpdir(),'paint-precision-'))),home=join(directory,'home'),dataDir=join(home,'.butler'),path=join(home,'Pictures','detail.png');
 await mkdir(join(home,'Pictures'),{recursive:true});await mkdir(dataDir);
 await symlink(resolve('.local/pdf-editor-venv'),join(dataDir,'pdf-editor-venv'));
 const pixels=Buffer.alloc(width*height*4);
 for(let y=0;y<height;y++)for(let x=0;x<width;x++){const i=(y*width+x)*4;pixels[i]=(x+y)%2?255:0;pixels[i+1]=(x*91+y*31)%256;pixels[i+2]=(y*71+x)%256;pixels[i+3]=(x+y)%3?9:0;}
 const before=await sharp(pixels,{raw:{width,height,channels:4}}).png().toBuffer();await writeFile(path,before);
 const options={dataDir,home,projectRoot:resolve('.')};let router=paintRegionRoutes(options);
 const app=express();app.use('/api/paint',(req,res,next)=>router(req,res,next));
 app.use((error:any,_req:any,res:any,_next:any)=>res.status(error.status??(error.name==='ZodError'?400:500)).json({error:error.message}));
 const server=createServer(app);await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));
 const origin=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
 cleanups.push(async()=>{server.closeAllConnections();await new Promise<void>(done=>server.close(()=>done()));await rm(directory,{recursive:true,force:true});});
 const get=(url:string)=>fetch(origin+url,{headers:{Connection:'close'}}),query='source='+encodeURIComponent(JSON.stringify({path}));
 const source=(extra='')=>get('/api/paint/source?'+query+extra);
 const region=(revision:string,rect:PaintRect,scale?:unknown)=>fetch(origin+'/api/paint/regions',{method:'POST',headers:{'Content-Type':'application/json',Connection:'close'},body:JSON.stringify({source:{path},revision,rect,syncOriginal:true,...(scale===undefined?{}:{scale})})});
 const compose=(id:string,patch:Buffer,expectedRevision?:string)=>fetch(origin+`/api/paint/regions/${id}/compose`+(expectedRevision===undefined?'':'?expectedRevision='+encodeURIComponent(expectedRevision)),{method:'POST',headers:{'Content-Type':'application/octet-stream',Connection:'close'},body:new Uint8Array(patch)});
 return {home,dataDir,path,width,height,pixels,before,get,query,source,region,compose,restart:()=>{router=paintRegionRoutes(options);}};
}
const download=async(response:Response)=>Buffer.from(await response.arrayBuffer());
const solid=(width:number,height:number)=>sharp({create:{width,height,channels:4,background:'red'}}).png().toBuffer();

it('keeps original source dimensions while the overview follows the selected transfer size',async()=>{
 const f=await fixture(1300,650);
 for(const [size,width,height] of [[256,256,128],[512,512,256],[1024,1024,512]]){
  const response=await f.source(`&overviewSize=${size}&live=1`);expect(response.status).toBe(200);const source=await response.json();
  expect(source).toMatchObject({width:1300,height:650,source:{path:f.path}});
  expect(new URL(source.overviewUrl,'http://fixture').searchParams.get('overviewSize')).toBe(String(size));
  expect(new URL(source.overviewUrl,'http://fixture').searchParams.get('live')).toBe('1');
  expect(await sharp(await download(await f.get(source.overviewUrl))).metadata()).toMatchObject({width,height});
 }
 const legacy=await(await f.source()).json();expect(await sharp(await download(await f.get(legacy.overviewUrl))).metadata()).toMatchObject({width:1024,height:512});
 expect(await readFile(f.path)).toEqual(f.before);
});

it('returns smaller region pixels with original coordinates, rounded dimensions and the legacy default',async()=>{
 const f=await fixture(),source=await(await f.source()).json(),rect={x:3,y:2,width:9,height:7};
 for(const [scale,pixelWidth,pixelHeight] of [[.25,3,2],[.5,5,4],[1,9,7]]){
  const response=await f.region(source.revision,rect,scale);expect(response.status).toBe(201);const region=await response.json();
  expect(region).toMatchObject({rect,scale,pixelWidth,pixelHeight,syncsOriginal:true});
  expect(await sharp(await download(await f.get(region.imageUrl))).metadata()).toMatchObject({width:pixelWidth,height:pixelHeight});
 }
 const legacy=await f.region(source.revision,rect);expect(legacy.status).toBe(201);const region=await legacy.json();
 expect(region.rect).toEqual(rect);expect(await sharp(await download(await f.get(region.imageUrl))).metadata()).toMatchObject({width:9,height:7});
 const saved=await f.compose(region.id,await solid(9,7));expect(saved.status).toBe(200);
 expect([...await sharp(f.path).extract({left:3,top:2,width:1,height:1}).raw().toBuffer()]).toEqual([255,0,0,255]);
});

it('rejects unsupported overview and region precision without changing the original',async()=>{
 const f=await fixture(),source=await(await f.source()).json(),rect={x:1,y:2,width:9,height:7};
 for(const size of ['0','128','2048','abc']){
  expect((await f.source('&overviewSize='+size)).status).toBe(400);
  expect((await f.get('/api/paint/overview?'+f.query+'&overviewSize='+size)).status).toBe(400);
 }
 for(const scale of [0,.1,2,'0.5',null])expect((await f.region(source.revision,rect,scale)).status).toBe(400);
 expect((await f.region(source.revision,{...rect,width:2049},.25)).status).toBe(400);
 expect((await f.region(source.revision,{...rect,x:20},.25)).status).toBe(400);
 expect(await readFile(f.path)).toEqual(f.before);
});

it('leaves a high-frequency original byte-identical on a lower-resolution no-op save',async()=>{
 const f=await fixture(),source=await(await f.source()).json();
 const created=await f.region(source.revision,{x:2,y:3,width:12,height:8},.25);expect(created.status).toBe(201);const region=await created.json();
 const baseline=await download(await f.get(region.imageUrl)),response=await f.compose(region.id,baseline);expect(response.status).toBe(200);
 const result=await response.json();expect(result).toMatchObject({unchanged:true,path:f.path,revision:source.revision});expect(await readFile(f.path)).toEqual(f.before);
 f.restart();const retry=await f.compose(region.id,baseline);expect(retry.status).toBe(200);expect(await retry.json()).toEqual(result);expect(await readFile(f.path)).toEqual(f.before);
});

it('changes only a low-resolution stroke footprint, preserves all other detail and restores the original detail on undo',async()=>{
 const f=await fixture(),source=await(await f.source()).json(),rect={x:2,y:3,width:12,height:8};
 const created=await f.region(source.revision,rect,.25);expect(created.status).toBe(201);const region=await created.json(),baseline=await download(await f.get(region.imageUrl));
 // Save the baseline first so a later undo must be accepted despite its old receipt.
 expect((await f.compose(region.id,baseline)).status).toBe(200);
 const patchPixels=await sharp(baseline).ensureAlpha().raw().toBuffer();Buffer.from([255,0,0,255]).copy(patchPixels,16);
 const patch=await sharp(patchPixels,{raw:{width:3,height:2,channels:4}}).png().toBuffer(),saved=await f.compose(region.id,patch);expect(saved.status).toBe(200);const result=await saved.json();
 expect(result).toMatchObject({path:f.path,syncsOriginal:true,unchanged:false});expect(result.revision).not.toBe(source.revision);
 const after=await sharp(f.path).ensureAlpha().raw().toBuffer();
 // Pixel (1,1) on the 3x2 editor maps to source x=6..9, y=7..10.
 for(let y=0;y<f.height;y++)for(let x=0;x<f.width;x++){const i=(y*f.width+x)*4;expect(after.subarray(i,i+4)).toEqual(x>=6&&x<10&&y>=7&&y<11?Buffer.from([255,0,0,255]):f.pixels.subarray(i,i+4));}
 expect(await sharp(f.path).metadata()).toMatchObject({width:f.width,height:f.height});expect(await readFile(result.backupPath)).toEqual(f.before);
 f.restart();const retry=await f.compose(region.id,patch);expect(retry.status).toBe(200);expect(await retry.json()).toEqual(result);
 const differentlyEncoded=await sharp(patch).png({compressionLevel:0}).toBuffer(),repeat=await f.compose(region.id,differentlyEncoded);expect(repeat.status).toBe(200);expect(await repeat.json()).toMatchObject({unchanged:true});
 const undo=await f.compose(region.id,baseline,result.revision);expect(undo.status).toBe(200);expect(await sharp(f.path).ensureAlpha().raw().toBuffer()).toEqual(f.pixels);const undone=await undo.json();
 f.restart();expect((await f.compose(region.id,patch,undone.revision)).status).toBe(200);expect(await sharp(f.path).ensureAlpha().raw().toBuffer()).toEqual(after);
});

it('rejects late patch retries while allowing an explicit current-version undo and an already-committed retry',async()=>{
 const f=await fixture(),source=await(await f.source()).json(),created=await f.region(source.revision,{x:2,y:3,width:12,height:8},.25);expect(created.status).toBe(201);const region=await created.json(),baseline=await download(await f.get(region.imageUrl));
 expect((await f.compose(region.id,baseline,source.revision)).status).toBe(200);
 const patch=await solid(3,2),saved=await f.compose(region.id,patch,source.revision);expect(saved.status).toBe(200);const result=await saved.json(),edited=await readFile(f.path);
 f.restart();
 expect((await f.compose(region.id,baseline,source.revision)).status).toBe(409);expect(await readFile(f.path)).toEqual(edited);
 expect((await f.compose(region.id,baseline)).status).toBe(409);expect(await readFile(f.path)).toEqual(edited);
 const retry=await f.compose(region.id,patch,source.revision);expect(retry.status).toBe(200);expect(await retry.json()).toEqual(result);expect(await readFile(f.path)).toEqual(edited);
 const undo=await f.compose(region.id,baseline,result.revision);expect(undo.status).toBe(200);expect(await sharp(f.path).ensureAlpha().raw().toBuffer()).toEqual(f.pixels);const undone=await undo.json();
 expect((await f.compose(region.id,patch,result.revision)).status).toBe(409);expect(await sharp(f.path).ensureAlpha().raw().toBuffer()).toEqual(f.pixels);
 expect((await f.compose(region.id,patch,undone.revision)).status).toBe(200);expect(await readFile(f.path)).toEqual(edited);
});

it('does not coalesce the same patch submitted with different expected versions',async()=>{
 const f=await fixture(),source=await(await f.source()).json(),created=await f.region(source.revision,{x:2,y:3,width:12,height:8},.25);expect(created.status).toBe(201);const region=await created.json(),patch=await solid(3,2);
 const responses=await Promise.all([f.compose(region.id,patch,'0'.repeat(64)),f.compose(region.id,patch,source.revision)]);
 expect(responses.map(response=>response.status)).toEqual([409,200]);
 expect([...await sharp(f.path).extract({left:2,top:3,width:1,height:1}).raw().toBuffer()]).toEqual([255,0,0,255]);
});

it('rejects malformed expected versions before writing a patch',async()=>{
 const f=await fixture(),source=await(await f.source()).json(),created=await f.region(source.revision,{x:2,y:3,width:12,height:8},.25);expect(created.status).toBe(201);const region=await created.json();
 for(const revision of ['','abc','g'.repeat(64),'a'.repeat(63)])expect((await f.compose(region.id,await solid(3,2),revision)).status).toBe(400);
 expect(await readFile(f.path)).toEqual(f.before);
});

it('checks smaller patch dimensions and refuses a stale scaled region after an external edit',async()=>{
 const f=await fixture(),source=await(await f.source()).json(),created=await f.region(source.revision,{x:2,y:3,width:12,height:8},.25);expect(created.status).toBe(201);const region=await created.json();
 expect((await f.compose(region.id,await solid(12,8))).status).toBe(409);expect(await readFile(f.path)).toEqual(f.before);
 expect((await f.compose(region.id,await solid(3,2))).status).toBe(200);
 const external=await solid(f.width,f.height);await writeFile(f.path,external);f.restart();
 expect((await f.compose(region.id,await solid(3,2))).status).toBe(409);expect(await readFile(f.path)).toEqual(external);
});

it('decodes native PSD patches at the reduced editor dimensions',async()=>{
 const f=await fixture(),source=await(await f.source()).json(),created=await f.region(source.revision,{x:2,y:3,width:8,height:8},.25);expect(created.status).toBe(201);const region=await created.json();
 const psd=Buffer.alloc(52);psd.write('8BPS');psd.writeUInt16BE(1,4);psd.writeUInt16BE(3,12);psd.writeUInt32BE(2,14);psd.writeUInt32BE(2,18);psd.writeUInt16BE(8,22);psd.writeUInt16BE(3,24);psd.fill(255,40,44);
 const response=await f.compose(region.id,psd);expect(response.status).toBe(200);
 expect([...await sharp(f.path).extract({left:2,top:3,width:1,height:1}).raw().toBuffer()]).toEqual([255,0,0,255]);
 expect(await sharp(f.path).metadata()).toMatchObject({width:f.width,height:f.height});
});

it('loads overviews by original-pixel percentage, bounded for lightweight clients',async()=>{
 const f=await fixture(3000,1500);
 for(const [scale,width,height] of [[.1,300,150],[.2,600,300],[.5,1500,750],[1,2048,1024]]){
  const response=await f.source(`&overviewScale=${scale}&live=1`);expect(response.status).toBe(200);
  const meta=await response.json();expect(meta).toMatchObject({width:3000,height:1500});
  expect(await sharp(await download(await f.get(meta.overviewUrl))).metadata()).toMatchObject({width,height});
 }
 expect(await readFile(f.path)).toEqual(f.before);
 for(const value of ['0','1.1','NaN','-1'])expect((await f.source('&overviewScale='+value)).status).toBe(400);
},15000);

it('rejects a mismatched expected revision even when the same pixels already have a successful receipt',async()=>{
 const f=await fixture(),source=await(await f.source()).json(),created=await f.region(source.revision,{x:2,y:3,width:12,height:8},.25);
 const region=await created.json(),patch=await solid(3,2);
 const saved=await f.compose(region.id,patch,source.revision);expect(saved.status).toBe(200);const result=await saved.json();
 expect((await f.compose(region.id,patch,'0'.repeat(64))).status).toBe(409);
 expect((await f.compose(region.id,patch,source.revision)).status).toBe(200);
 expect((await f.compose(region.id,patch,result.revision)).status).toBe(200);
});
