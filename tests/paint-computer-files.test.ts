import {afterEach,expect,it} from 'vitest';
import {createServer} from 'node:http';
import {mkdir,mkdtemp,writeFile,symlink,rm,truncate,realpath} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createApp} from '../src/server/app';
import {Store} from '../src/server/store';
import {CodexAdapter} from '../src/server/adapters/codex';
import {isAllowedPublicRequest} from '../src/server/public-policy';
const cleanups:Array<()=>Promise<void>>=[];
afterEach(async()=>{for(const cleanup of cleanups.splice(0))await cleanup();});
async function fixture(){
 const dir=await realpath(await mkdtemp(join(tmpdir(),'paint-files-'))),home=join(dir,'home');
 await mkdir(join(home,'Pictures'),{recursive:true});await mkdir(join(home,'.ssh'));await mkdir(join(home,'Library'));
 await writeFile(join(home,'Pictures','绘画.png'),Buffer.from([137,80,78,71,13,10,26,10]));
 await writeFile(join(home,'notes.txt'),'not an image');await writeFile(join(home,'.ssh','secret.png'),'private');
 await writeFile(join(dir,'outside.png'),'private');await symlink(join(dir,'outside.png'),join(home,'linked.png'));
 await symlink(join(home,'.ssh'),join(home,'shortcut'));await symlink(join(home,'Pictures'),join(home,'pictures-link'));
 const store=new Store(join(dir,'state.sqlite'));
 const app=createApp({store,adapter:new CodexAdapter({codexHome:join(dir,'empty')}),projectRoot:dir,dataDir:dir,paintHome:home,credentialConfigured:false,token:'fixture-token',runtime:{send:async input=>store.createTask(input).task,stop:async()=>{},close:async()=>{}}});
 const server=createServer(app);await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 const origin=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
 cleanups.push(async()=>{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));store.close();await rm(dir,{recursive:true,force:true});});
 return {dir,home,get:(path:string)=>fetch(origin+path)};
}
it('browses metadata without transferring files and downloads only the chosen image unchanged',async()=>{
 const {home,get}=await fixture();
 const root=await get('/api/paint/files');expect(root.status).toBe(200);
 const list=await root.json();expect(list.parent).toBeNull();expect(list.items.map((x:any)=>x.name)).toEqual(['Pictures']);
 const folder=await get('/api/paint/files?path='+encodeURIComponent(join(home,'Pictures')));
 const detail=await folder.json();expect(detail.items).toEqual([{name:'绘画.png',path:join(home,'Pictures','绘画.png'),directory:false,size:8}]);
 expect(detail.parent).toBe(home);expect(detail).not.toHaveProperty('bytes');
 const file=await get('/api/paint/file?path='+encodeURIComponent(detail.items[0].path));expect(file.status).toBe(200);
 expect(file.headers.get('cache-control')).toBe('no-store');expect(new Uint8Array(await file.arrayBuffer())).toEqual(new Uint8Array([137,80,78,71,13,10,26,10]));
});
it('rejects directory escapes, hidden data, Library, symlinks, unsupported and oversized files',async()=>{
 const {dir,home,get}=await fixture();
 for(const path of [dir,join(home,'.ssh'),join(home,'Library'),join(home,'shortcut'),join(home,'pictures-link')])expect((await get('/api/paint/files?path='+encodeURIComponent(path))).status).toBe(403);
 for(const path of [join(dir,'outside.png'),join(home,'.ssh','secret.png'),join(home,'linked.png'),join(home,'notes.txt'),join(home,'Pictures')])expect((await get('/api/paint/file?path='+encodeURIComponent(path))).ok).toBe(false);
 await writeFile(join(home,'large.psd'),'x');await truncate(join(home,'large.psd'),50*1024*1024+1);
 expect((await get('/api/paint/file?path='+encodeURIComponent(join(home,'large.psd')))).status).toBe(413);
 expect((await get('/api/paint/files?path=relative')).status).toBe(400);
 expect((await get('/api/paint/files?extra=1')).status).toBe(400);
});
it('exposes only read operations for the authenticated public file browser',()=>{
 expect(isAllowedPublicRequest('GET','/api/paint/files')).toBe(true);
 expect(isAllowedPublicRequest('GET','/api/paint/file')).toBe(true);
 expect(isAllowedPublicRequest('POST','/api/paint/file')).toBe(false);
 expect(isAllowedPublicRequest('GET','/api/paint/delete')).toBe(false);
});
it('loads only a thumbnail and exact selected pixels, and merges a saved patch into a separate full image',async()=>{
 const sharp=(await import('sharp')).default;
 const {home,get}=await fixture(),path=join(home,'Pictures','large.png');
 await writeFile(path,await sharp({create:{width:1200,height:800,channels:3,background:'blue'}}).png().toBuffer());
 const query='source='+encodeURIComponent(JSON.stringify({path}));
 const info=await get('/api/paint/source?'+query);expect(info.status).toBe(200);const meta=await info.json();
 expect(meta).toMatchObject({width:1200,height:800,name:'large.png'});
 const overview=await get(meta.overviewUrl);const thumb=await sharp(Buffer.from(await overview.arrayBuffer())).metadata();expect(thumb.width).toBe(1024);
 const origin=new URL(info.url).origin;
 const created=await fetch(origin+'/api/paint/regions',{method:'POST',headers:{'Content-Type':'application/json','X-Butler-Token':'fixture-token'},body:JSON.stringify({source:{path},revision:meta.revision,rect:{x:100,y:80,width:64,height:48}})});
 expect(created.status).toBe(201);const crop=await created.json();
 const cropData=Buffer.from(await(await get(crop.imageUrl)).arrayBuffer());expect(await sharp(cropData).metadata()).toMatchObject({width:64,height:48});
 expect([...await sharp(cropData).removeAlpha().extract({left:0,top:0,width:1,height:1}).raw().toBuffer()]).toEqual([0,0,255]);
 const patch=await sharp({create:{width:64,height:48,channels:3,background:'red'}}).png().toBuffer();
 const merged=await fetch(origin+`/api/paint/regions/${crop.id}/compose`,{method:'POST',headers:{'Content-Type':'application/octet-stream','X-Butler-Token':'fixture-token'},body:patch});
 expect(merged.status).toBe(200);const output=await merged.json();expect(output.path).not.toBe(path);
 expect([...await sharp(output.path).removeAlpha().extract({left:100,top:80,width:1,height:1}).raw().toBuffer()]).toEqual([255,0,0]);
 expect([...await sharp(output.path).removeAlpha().extract({left:99,top:80,width:1,height:1}).raw().toBuffer()]).toEqual([0,0,255]);
 expect([...await sharp(path).removeAlpha().extract({left:100,top:80,width:1,height:1}).raw().toBuffer()]).toEqual([0,0,255]);
 // Retries of the same patch are idempotent, even across a lost response.
 const repeated=await fetch(origin+`/api/paint/regions/${crop.id}/compose`,{method:'POST',headers:{'Content-Type':'application/octet-stream','X-Butler-Token':'fixture-token'},body:patch});expect((await repeated.json()).path).toBe(output.path);
 const transparent=await sharp({create:{width:64,height:48,channels:4,background:'#00000000'}}).png().toBuffer();
 const erased=await fetch(origin+`/api/paint/regions/${crop.id}/compose`,{method:'POST',headers:{'Content-Type':'application/octet-stream','X-Butler-Token':'fixture-token'},body:transparent});
 const erasedPath=(await erased.json()).path;
 expect([...await sharp(erasedPath).ensureAlpha().extract({left:100,top:80,width:1,height:1}).raw().toBuffer()]).toEqual([0,0,0,0]);
 expect([...await sharp(erasedPath).ensureAlpha().extract({left:99,top:80,width:1,height:1}).raw().toBuffer()]).toEqual([0,0,255,255]);
 // Replacing a region must leave every outside RGBA byte unchanged, including
 // semi-transparent colors and RGB stored under fully transparent pixels.
 const alphaPath=join(home,'Pictures','alpha.png');
 const alphaPixels=Buffer.from([255,255,255,255,0,153,231,9,55,77,99,0]);
 await writeFile(alphaPath,await sharp(alphaPixels,{raw:{width:1,height:3,channels:4}}).png().toBuffer());
 const alphaInfo=await(await get('/api/paint/source?source='+encodeURIComponent(JSON.stringify({path:alphaPath})))).json();
 const alphaRegion=await(await fetch(origin+'/api/paint/regions',{method:'POST',headers:{'Content-Type':'application/json','X-Butler-Token':'fixture-token'},body:JSON.stringify({source:{path:alphaPath},revision:alphaInfo.revision,rect:{x:0,y:0,width:1,height:1}})})).json();
 const alphaPatch=await sharp({create:{width:1,height:1,channels:4,background:'red'}}).png().toBuffer();
 const alphaResult=await(await fetch(origin+`/api/paint/regions/${alphaRegion.id}/compose`,{method:'POST',headers:{'Content-Type':'application/octet-stream','X-Butler-Token':'fixture-token'},body:alphaPatch})).json();
 expect([...await sharp(alphaResult.path).raw().toBuffer()]).toEqual([255,0,0,255,...alphaPixels.subarray(4)]);
 for(const rect of [{x:0,y:0,width:2049,height:1},{x:1199,y:0,width:2,height:1}]){
  expect((await fetch(origin+'/api/paint/regions',{method:'POST',headers:{'Content-Type':'application/json','X-Butler-Token':'fixture-token'},body:JSON.stringify({source:{path},revision:meta.revision,rect})})).status).toBe(400);
 }
 const wrongSize=await sharp({create:{width:10,height:10,channels:3,background:'red'}}).png().toBuffer();
 expect((await fetch(origin+`/api/paint/regions/${crop.id}/compose`,{method:'POST',headers:{'Content-Type':'application/octet-stream','X-Butler-Token':'fixture-token'},body:wrongSize})).status).toBe(409);
 await writeFile(path,await sharp({create:{width:1200,height:800,channels:3,background:'white'}}).png().toBuffer());
 const stale=await fetch(origin+`/api/paint/regions/${crop.id}/compose`,{method:'POST',headers:{'Content-Type':'application/octet-stream','X-Butler-Token':'fixture-token'},body:patch});expect(stale.status).toBe(409);
});
it('turns the current edited canvas into a reusable overview source without choosing another file',async()=>{
 const sharp=(await import('sharp')).default,{home,get}=await fixture(),origin=new URL((await get('/api/health')).url).origin;
 const pixels=Buffer.from([255,0,0,255,0,153,231,9,55,77,99,0]);
 const bytes=await sharp(pixels,{raw:{width:3,height:1,channels:4}}).png().toBuffer();
 const post=(token='fixture-token',name='当前画布.png',body=bytes)=>fetch(origin+'/api/paint/canvas',{method:'POST',headers:{'Content-Type':'application/octet-stream','X-Butler-Token':token,'X-File-Name':encodeURIComponent(name)},body});
 const response=await post();expect(response.status).toBe(201);const result=await response.json();expect(result.path.startsWith(join(home,'Pictures','Mac Butler'))).toBe(true);
 expect([...await sharp(result.path).raw().toBuffer()]).toEqual([...pixels]);
 const meta=await(await get('/api/paint/source?source='+encodeURIComponent(JSON.stringify({path:result.path})))).json();expect(meta).toMatchObject({width:3,height:1});
 expect((await(await post()).json()).path).toBe(result.path);
 expect((await post('wrong')).status).toBe(403);expect((await post('fixture-token','../escape.png')).status).toBe(400);
 expect((await post('fixture-token','bad.png',Buffer.from('not an image'))).status).toBe(422);
 expect(isAllowedPublicRequest('POST','/api/paint/canvas')).toBe(true);expect(isAllowedPublicRequest('GET','/api/paint/canvas')).toBe(false);
});
