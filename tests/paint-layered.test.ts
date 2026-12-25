import {mkdtemp,mkdir,realpath,writeFile,readFile,rm,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {afterEach,expect,it} from 'vitest';
import sharp from 'sharp';
import {LayeredPaint,paintLayeredRoutes} from '../src/server/paint-layered';
import {createServer} from 'node:http';
import express from 'express';
import type {PaintSpace} from '../src/server/paint-space';
import {isAllowedPublicRequest} from '../src/server/public-policy';
const cleanup:Array<()=>Promise<void>>=[];
afterEach(async()=>{for(const close of cleanup.splice(0))await close();});
function psd(){const b=Buffer.alloc(40+32*24*3);b.write('8BPS');b.writeUInt16BE(1,4);b.writeUInt16BE(3,12);b.writeUInt32BE(24,14);b.writeUInt32BE(32,18);b.writeUInt16BE(8,22);b.writeUInt16BE(3,24);b.fill(220,40);return b;}
async function fixture(){const root=await realpath(await mkdtemp(join(tmpdir(),'psd-tiles-'))),home=join(root,'home'),dataDir=join(home,'.data');await mkdir(dataDir,{recursive:true});const path=join(home,'Original.psd');await writeFile(path,psd());const previous=process.env.UW_PDF_PYTHON;process.env.UW_PDF_PYTHON=resolve('.local/pdf-editor-venv/bin/python');const options={dataDir,projectRoot:resolve('.'),home};cleanup.push(async()=>{if(previous===undefined)delete process.env.UW_PDF_PYTHON;else process.env.UW_PDF_PYTHON=previous;await rm(root,{recursive:true,force:true});});return {host:new LayeredPaint(options),options,path,home};}
it('keeps one host project across region saves and restart; rejects a stale device and replays receipts',async()=>{
 const f=await fixture(),entry=await f.host.open(f.path);expect(entry.layered).toBe(true);expect((await f.host.open(f.path)).id).toBe(entry.id);
 const rect={x:3,y:4,width:8,height:7},region=await f.host.region(entry.id,entry.revision,rect,1),stale=await f.host.region(entry.id,entry.revision,rect,1);
 const png=await sharp({create:{width:8,height:7,channels:4,background:'#f02030'}}).png().toBuffer();
 const saved=await f.host.compose(region.id,png,entry.revision);expect(saved.revision).not.toBe(entry.revision);expect(await readFile(f.path)).toEqual(psd());
 const restarted=new LayeredPaint(f.options);expect((await restarted.compose(region.id,png,entry.revision)).revision).toBe(saved.revision);
 await expect(restarted.compose(stale.id,png,entry.revision)).rejects.toMatchObject({status:409});expect((await restarted.list()).length).toBe(1);
 const overview=await restarted.overview(entry.id,saved.revision,32);const pixels=await sharp(overview).ensureAlpha().raw().toBuffer();expect([...pixels.subarray((4*32+3)*4,(4*32+3)*4+4)]).toEqual([240,32,48,255]);
 await restarted.exportStart(entry.id);let status:any;for(let i=0;i<100;i++){status=await restarted.exportStatus(entry.id);if(status.state!=='running')break;await new Promise(r=>setTimeout(r,30));}expect(status.state).toBe('ready');const output=await restarted.exported(entry.id,saved.revision);expect((await readFile(output.path)).subarray(0,4).toString()).toBe('8BPS');
});
it('refuses changed originals and symlinks without dropping stored tiles',async()=>{const f=await fixture(),entry=await f.host.open(f.path);await writeFile(f.path,psd());await expect(f.host.read(entry.id)).rejects.toMatchObject({status:409});expect((await f.host.list())[0].unavailable).toBe(true);const link=join(f.home,'Alias.psd');await symlink(f.path,link);await expect(f.host.open(link)).rejects.toMatchObject({status:403});});
it('reduced working regions preserve the full resolution and do not resample unchanged overlay pixels',async()=>{const f=await fixture(),entry=await f.host.open(f.path),region=await f.host.region(entry.id,entry.revision,{x:0,y:0,width:16,height:16},.5);const baseline=await readFile(join(f.host.regions,region.id,'baseline.png')),saved=await f.host.compose(region.id,baseline,entry.revision);expect(saved.revision).toBe(entry.revision);});
it('allows only the paired public host routes',()=>{const id='12345678-1234-4234-8234-123456789abc';expect(isAllowedPublicRequest('GET',`/api/paint/layered/${id}`)).toBe(true);expect(isAllowedPublicRequest('GET',`/api/paint/layered/regions/${id}/image`)).toBe(true);expect(isAllowedPublicRequest('POST',`/api/paint/layered/${id}/export`)).toBe(true);expect(isAllowedPublicRequest('DELETE',`/api/paint/layered/${id}`)).toBe(false);});
it('serves only resolved project assets from the normal hidden application data directory',async()=>{
 const f=await fixture(),entry=await f.host.open(f.path),region=await f.host.region(entry.id,entry.revision,{x:0,y:0,width:8,height:8},1);
 const app=express();app.use('/api/paint',paintLayeredRoutes(f.host,{} as PaintSpace));const server=createServer(app);
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const origin=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
 try{
  const overview=await fetch(origin+`/api/paint/layered/${entry.id}/overview?revision=${entry.revision}&side=32`);expect(overview.status).toBe(200);expect((await sharp(Buffer.from(await overview.arrayBuffer())).metadata()).width).toBe(32);
  const image=await fetch(origin+region.imageUrl);expect(image.status).toBe(200);expect(Buffer.from(await image.arrayBuffer()).subarray(0,4).toString()).toBe('8BPS');
  await f.host.exportStart(entry.id);for(let i=0;i<100;i++){if((await f.host.exportStatus(entry.id)).state==='ready')break;await new Promise(r=>setTimeout(r,30));}
  const output=await fetch(origin+entry.downloadUrl);expect(output.status).toBe(200);expect(Buffer.from(await output.arrayBuffer())).toEqual(psd());
 }finally{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));}
});

it('confirms Pillow on first layered image use without inferring a PDF result',async()=>{
 const f=await fixture(),observed:string[]=[];
 const host=new LayeredPaint({...f.options,onRuntime:(key,ok)=>observed.push(key+'='+ok)});
 expect(observed).toEqual([]);
 await host.open(f.path);
 expect(observed).toEqual(['layeredImages=true']);
});
