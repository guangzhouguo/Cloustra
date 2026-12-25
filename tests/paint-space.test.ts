import {privateTemp} from './helpers/private-temp';
import {closeTestApp} from './helpers/close-app';
import {createServer} from 'node:http';
import {link,mkdir,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import sharp from 'sharp';
import {afterEach,expect,it} from 'vitest';
import {createApp} from '../src/server/app';
import {Store} from '../src/server/store';
import {CodexAdapter} from '../src/server/adapters/codex';
import {isAllowedPublicRequest} from '../src/server/public-policy';
const cleanup:Array<()=>Promise<void>>=[];
afterEach(async()=>{for(const close of cleanup.splice(0))await close();});
async function fixture(){
 const root=privateTemp(join(tmpdir(),'paint-space-')),home=join(root,'home'),dataDir=join(home,'.butler');await mkdir(join(home,'Pictures'),{recursive:true});await mkdir(dataDir,{mode:0o700});
 const store=new Store(join(dataDir,'state.sqlite')),options={store,adapter:new CodexAdapter({codexHome:join(root,'empty')}),dataDir,paintHome:home,projectRoot:resolve('.'),credentialConfigured:false,token:'fixture-token',runtime:{send:async(input:any)=>store.createTask(input).task,stop:async()=>{},close:async()=>{}}};let app=createApp(options);
 const server=createServer((req,res)=>app(req,res));await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));const origin=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
 cleanup.push(async()=>{server.closeAllConnections();await new Promise<void>(done=>server.close(()=>done()));await closeTestApp(app);store.close();await rm(root,{recursive:true,force:true});});
 const request=(path:string,method='GET',body?:unknown)=>fetch(origin+path,{method,headers:{'X-Butler-Token':'fixture-token',...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
 const upload=(name:string,bytes:Buffer,id?:string,revision?:string,membership?:'deferred')=>fetch(origin+'/api/paint/library/upload'+(id?`?id=${id}&revision=${revision}`:membership?'?membership=deferred':''),{method:'POST',headers:{'X-Butler-Token':'fixture-token','Content-Type':'application/octet-stream','X-File-Name':encodeURIComponent(name)},body:new Uint8Array(bytes)});
 const compose=(id:string,bytes:Buffer)=>fetch(origin+`/api/paint/regions/${id}/compose`,{method:'POST',headers:{'X-Butler-Token':'fixture-token','Content-Type':'application/octet-stream'},body:new Uint8Array(bytes)});
 const canvas=(id:string,revision:string,bytes:Buffer)=>fetch(origin+`/api/paint/canvas?paintId=${id}&revision=${revision}`,{method:'POST',headers:{'X-Butler-Token':'fixture-token','Content-Type':'application/octet-stream','X-File-Name':'canvas.png'},body:new Uint8Array(bytes)});
 return {home,dataDir,origin,request,upload,compose,canvas,restart:async()=>{await closeTestApp(app);app=createApp(options);}};
}
const solid=(color:string,width=32,height=24)=>sharp({create:{width,height,channels:4,background:color}}).png().toBuffer();
function psd(pixel:number){
 const bytes=Buffer.alloc(26+12+2+12);bytes.write('8BPS');bytes.writeUInt16BE(1,4);bytes.writeUInt16BE(3,12);bytes.writeUInt32BE(2,14);bytes.writeUInt32BE(2,18);bytes.writeUInt16BE(8,22);bytes.writeUInt16BE(3,24);bytes.fill(pixel,40);return bytes;
}
it('registers a computer source once, reads external changes and restores tombstoned membership across clients/restart',async()=>{
 const f=await fixture(),path=join(f.home,'Pictures','original.png'),before=await solid('blue');await writeFile(path,before);
 const opened=await f.request('/api/paint/library/open','POST',{path});expect(opened.status).toBe(201);const entry=await opened.json();expect(entry).toMatchObject({source:{paintId:entry.id},name:'original.png',format:'png',width:32,height:24,syncsOriginal:true});
 const repeated=await f.request('/api/paint/library/open','POST',{path});expect((await repeated.json()).id).toBe(entry.id);
 await f.restart();const listing=await(await f.request('/api/paint/library')).json();expect(listing.items.map((item:any)=>item.id)).toEqual([entry.id]);expect(Buffer.from(await(await f.request(entry.downloadUrl)).arrayBuffer())).toEqual(before);
 const external=await solid('red');await writeFile(path,external);const fresh=(await(await f.request('/api/paint/library')).json()).items[0];expect(fresh.revision).not.toBe(entry.revision);
 expect(Buffer.from(await(await f.request(fresh.downloadUrl)).arrayBuffer())).toEqual(external);
 expect((await f.request(`/api/paint/library/${entry.id}`,'DELETE')).status).toBe(204);expect((await(await f.request('/api/paint/library')).json()).items).toEqual([]);expect(await readFile(path)).toEqual(external);
 expect((await(await f.request('/api/paint/library/open','POST',{path})).json()).id).toBe(entry.id);
 expect((await readdir(join(f.home,'Pictures')))).toEqual(['original.png']);
});

it('keeps uploaded full-resolution pixels and one stable library entry through repeated regions and concurrent saves',async()=>{
 const f=await fixture(),pixels=Buffer.alloc(1301*8*4);for(let i=0;i<pixels.length;i+=4){pixels[i]=(i/4)%2?255:0;pixels[i+1]=71;pixels[i+2]=123;pixels[i+3]=255;}
 const original=await sharp(pixels,{raw:{width:1301,height:8,channels:4}}).png().toBuffer(),uploaded=await f.upload('detail.png',original);expect(uploaded.status).toBe(201);const entry=await uploaded.json();
 expect(Buffer.from(await(await f.request(entry.downloadUrl)).arrayBuffer())).toEqual(original);
 expect(await sharp(Buffer.from(await(await f.request(entry.thumbnailUrl)).arrayBuffer())).metadata()).toMatchObject({width:512});
 const meta=await(await f.request('/api/paint/source?source='+encodeURIComponent(JSON.stringify(entry.source))+'&live=1')).json();expect(meta).toMatchObject({width:1301,height:8,source:entry.source});
 const rect={x:1101,y:2,width:17,height:3};const region=await(await f.request('/api/paint/regions','POST',{source:entry.source,revision:meta.revision,rect,syncOriginal:true})).json();
 const crop=await sharp(Buffer.from(await(await f.request(region.imageUrl)).arrayBuffer())).raw().toBuffer();expect(crop.subarray(0,4)).toEqual(Buffer.from([255,71,123,255]));
 for(const color of ['red','green']){const response=await f.compose(region.id,await solid(color,17,3));expect(response.status).toBe(200);expect(await response.json()).toMatchObject({source:entry.source,entry:{id:entry.id},syncsOriginal:false});}
 const listed=(await(await f.request('/api/paint/library')).json()).items;expect(listed).toHaveLength(1);expect(listed[0].id).toBe(entry.id);await f.restart();
 const final=await sharp(Buffer.from(await(await f.request(listed[0].downloadUrl)).arrayBuffer())).raw().toBuffer();
 expect(final.subarray((2*1301+1101)*4,(2*1301+1102)*4)).toEqual(Buffer.from([0,128,0,255]));expect(final.subarray(0,1101*4)).toEqual(pixels.subarray(0,1101*4));
 const current=(await(await f.request('/api/paint/library')).json()).items[0],a=await(await f.request('/api/paint/regions','POST',{source:entry.source,revision:current.revision,rect,syncOriginal:true})).json(),b=await(await f.request('/api/paint/regions','POST',{source:entry.source,revision:current.revision,rect:{...rect,x:1},syncOriginal:true})).json();
 expect((await Promise.all([f.compose(a.id,await solid('white',17,3)),f.compose(b.id,await solid('black',17,3))])).map(response=>response.status).sort()).toEqual([200,409]);
});

it('updates the linked original from PS library regions without adding library cards or user files',async()=>{
 const f=await fixture(),path=join(f.home,'Pictures','linked.png');await writeFile(path,await solid('blue'));const entry=await(await f.request('/api/paint/library/open','POST',{path})).json();
 const region=await(await f.request('/api/paint/regions','POST',{source:entry.source,revision:entry.revision,rect:{x:3,y:4,width:5,height:6},syncOriginal:true})).json();
 const response=await f.compose(region.id,await solid('red',5,6));expect(response.status).toBe(200);expect(await response.json()).toMatchObject({source:entry.source,syncsOriginal:true,entry:{id:entry.id}});
 expect([...await sharp(path).extract({left:3,top:4,width:1,height:1}).raw().toBuffer()]).toEqual([255,0,0,255]);expect((await(await f.request('/api/paint/library')).json()).items).toHaveLength(1);expect(await readdir(join(f.home,'Pictures'))).toEqual(['linked.png']);
});

it('persists exact PSD masters on ordinary save under one identity and rejects stale replacements',async()=>{
 const f=await fixture(),first=psd(17),uploaded=await f.upload('layers.psd',first);expect(uploaded.status).toBe(201);const entry=await uploaded.json();expect(entry).toMatchObject({format:'psd',width:2,height:2});expect(entry.thumbnailUrl).toBeUndefined();
 const next=psd(99),saved=await f.upload('layers.psd',next,entry.id,entry.revision);expect(saved.status).toBe(200);const current=await saved.json();expect(current.id).toBe(entry.id);
 expect(Buffer.from(await(await f.request(current.downloadUrl)).arrayBuffer())).toEqual(next);expect((await f.upload('layers.psd',psd(77),entry.id,entry.revision)).status).toBe(409);
 expect((await f.upload('layers.psd',next,entry.id,entry.revision)).status).toBe(200);await f.restart();expect((await(await f.request('/api/paint/library')).json()).items).toHaveLength(1);
});

it('updates raster canvas identity and gives PSD a separate internal raster master without rewriting the layered original',async()=>{
 const f=await fixture(),raster=join(f.home,'Pictures','canvas.png'),native=join(f.home,'Pictures','layers.psd');await writeFile(raster,await solid('blue'));const layered=psd(55);await writeFile(native,layered);
 const entry=await(await f.request('/api/paint/library/open','POST',{path:raster})).json(),updated=await f.canvas(entry.id,entry.revision,await solid('red'));expect(updated.status).toBe(200);expect(await updated.json()).toMatchObject({source:entry.source,entry:{id:entry.id}});expect(await readFile(raster)).toEqual(await solid('red'));
 const psdEntry=await(await f.request('/api/paint/library/open','POST',{path:native})).json(),rasterized=await f.canvas(psdEntry.id,psdEntry.revision,await solid('red',2,2));expect(rasterized.status).toBe(200);const result=await rasterized.json();expect(result).toMatchObject({source:psdEntry.source,syncsOriginal:false,entry:{id:psdEntry.id,format:'png'}});expect(result.note).toMatch(/PSD/);expect(await readFile(native)).toEqual(layered);
});

it('rejects unsafe registration and keeps all library mutations behind pairing and CSRF allowlists',async()=>{
 const f=await fixture();expect((await f.request('/api/paint/library/open','POST',{path:join(f.dataDir,'state.sqlite')})).status).toBe(403);
 expect((await fetch(f.origin+'/api/paint/library/open',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({path:join(f.home,'x.png')})})).status).toBe(403);
 for(const [method,path] of [['GET','/api/paint/library'],['POST','/api/paint/library/open'],['POST','/api/paint/library/upload'],['GET','/api/paint/library/11111111-1111-4111-8111-111111111111/file'],['DELETE','/api/paint/library/11111111-1111-4111-8111-111111111111']])expect(isAllowedPublicRequest(method,path)).toBe(true);
 expect(isAllowedPublicRequest('DELETE','/api/paint/library')).toBe(false);
});

it('keeps device-local region masters addressable but outside PS M across saves and restart',async()=>{
 const f=await fixture(),uploaded=await f.upload('local.png',await solid('blue'),undefined,undefined,'deferred');expect(uploaded.status).toBe(201);const entry=await uploaded.json();expect(entry.member).toBe(false);
 expect((await(await f.request('/api/paint/library')).json()).items).toEqual([]);
 const region=await(await f.request('/api/paint/regions','POST',{source:entry.source,revision:entry.revision,rect:{x:0,y:0,width:3,height:3},syncOriginal:true})).json(),saved=await f.compose(region.id,await solid('red',3,3));expect(saved.status).toBe(200);expect(await saved.json()).toMatchObject({entry:{id:entry.id,member:false}});
 await f.restart();expect((await(await f.request('/api/paint/library')).json()).items).toEqual([]);expect((await f.request(entry.downloadUrl)).status).toBe(200);
 const freshLocal=await(await f.upload('local.png',await solid('blue'),undefined,undefined,'deferred')).json();expect(Buffer.from(await(await f.request(freshLocal.downloadUrl)).arrayBuffer())).toEqual(await solid('blue'));
 const visible=await f.upload('local.png',await solid('blue'));expect(visible.status).toBe(201);expect((await visible.json()).member).toBe(true);expect((await(await f.request('/api/paint/library')).json()).items).toHaveLength(1);
 const canvas=await fetch(f.origin+'/api/paint/canvas?library=1&membership=deferred',{method:'POST',headers:{'X-Butler-Token':'fixture-token','Content-Type':'application/octet-stream','X-File-Name':'canvas.png'},body:new Uint8Array(await solid('green'))});expect(canvas.status).toBe(201);expect(await canvas.json()).toMatchObject({entry:{member:false}});expect((await(await f.request('/api/paint/library')).json()).items).toHaveLength(1);
});

it('keeps successive region saves in one private master when the linked original cannot safely be replaced',async()=>{
 const f=await fixture(),path=join(f.home,'Pictures','linked.png'),before=await solid('blue');await writeFile(path,before);await link(path,join(f.home,'Pictures','alias.png'));
 const entry=await(await f.request('/api/paint/library/open','POST',{path})).json();expect(entry.syncsOriginal).toBe(false);
 const region=await(await f.request('/api/paint/regions','POST',{source:entry.source,revision:entry.revision,rect:{x:0,y:0,width:3,height:3},syncOriginal:true})).json();
 for(const color of ['red','green']){const saved=await f.compose(region.id,await solid(color,3,3));expect(saved.status).toBe(200);expect(await saved.json()).toMatchObject({source:entry.source,entry:{id:entry.id},syncsOriginal:false});}
 expect(await readFile(path)).toEqual(before);expect((await(await f.request('/api/paint/library')).json()).items).toHaveLength(1);
});
