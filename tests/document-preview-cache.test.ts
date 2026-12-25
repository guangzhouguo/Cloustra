import {beforeEach,afterEach,it,expect,vi} from 'vitest';import {mkdtemp,mkdir,writeFile,readFile,rm,stat} from 'node:fs/promises';import {join} from 'node:path';import {tmpdir} from 'node:os';
import * as fs from 'node:fs/promises';
vi.mock('node:fs/promises',async original=>({...await original<typeof fs>()}));
import {DocumentPreviewCache} from '../src/server/uw/document-preview-cache';
const day=86400000;let home:string,clock:number,cache:DocumentPreviewCache;
const key=(quality:'original'|'preview'|'thumbnail',page=1)=>({fileId:'11111111-1111-4111-8111-111111111111',version:'saved-0-background',page,quality});
beforeEach(async()=>{home=await mkdtemp(join(tmpdir(),'preview-cache-'));clock=Date.now();cache=new DocumentPreviewCache({directory:join(home,'derived'),now:()=>clock});});afterEach(async()=>{await cache.close();await rm(home,{recursive:true,force:true});});
const put=async(q:'original'|'preview'|'thumbnail',page=1)=>{const lease=await cache.lease(key(q,page),async p=>{await writeFile(p,'0123456789');});lease.release();return lease.path;};
it('continues bounded legacy discovery without enumerating unchanged roots on idle ticks',async()=>{
 await cache.close();
 const directory=join(home,'derived'),readonlyDirectory=join(home,'readonly'),legacyDirectory=join(home,'legacy');
 cache=new DocumentPreviewCache({directory,readonlyDirectory,legacyDirectory,now:()=>clock});
 const assets=join(directory,'assets');
 await mkdir(assets,{recursive:true});await mkdir(readonlyDirectory);
 const folder=(n:number)=>join(legacyDirectory,`22222222-2222-4222-8222-${String(n).padStart(12,'0')}`);
 for(let n=1;n<=257;n++)await mkdir(folder(n),{recursive:true});
 const old=join(folder(257),'preview-1-1.png');await writeFile(old,'legacy');clock+=31*day;
 const reads=vi.spyOn(fs,'readdir');
 try{
  for(let i=0;i<8;i++){clock+=60_000;expect((await cache.collect()).removed).toBe(0);}
  for(const root of [assets,readonlyDirectory,legacyDirectory])expect(reads.mock.calls.filter(([path])=>path===root)).toHaveLength(1);
  clock+=60_000;expect((await cache.collect()).removed).toBe(1);
  await expect(stat(old)).rejects.toMatchObject({code:'ENOENT'});
  reads.mockClear();
  for(let i=0;i<3;i++){clock+=60_000;await cache.collect();}
  expect(reads).not.toHaveBeenCalled();
 }finally{reads.mockRestore();}
 const nested=join(folder(1),'preview-2-1.png');await writeFile(nested,'legacy');
 clock+=60*60_000;expect((await cache.collect()).removed).toBe(1);
 await expect(stat(nested)).rejects.toMatchObject({code:'ENOENT'});
});
it('discovers new snapshot folders and retries partial renders that are still in their grace period',async()=>{
 await cache.close();
 const directory=join(home,'derived'),readonlyDirectory=join(home,'readonly'),assets=join(directory,'assets');
 cache=new DocumentPreviewCache({directory,readonlyDirectory,now:()=>clock});
 await mkdir(assets,{recursive:true});await mkdir(readonlyDirectory);clock+=day-120_000;await cache.collect();
 const folder=join(readonlyDirectory,key('preview').fileId);
 await mkdir(folder);await writeFile(join(folder,'manifest.json'),JSON.stringify({sourceSeenAt:new Date(clock-day).toISOString()}));
 const partial=join(assets,`.render-${'a'.repeat(64)}-${key('preview').fileId}.png`);
 await writeFile(partial,'interrupted');
 clock=(await stat(partial)).mtimeMs+day-60_000;
 await fs.utimes(readonlyDirectory,clock/1000,clock/1000);await fs.utimes(assets,clock/1000,clock/1000);
 expect((await cache.collect()).removed).toBe(1);expect(await readFile(partial,'utf8')).toBe('interrupted');
 clock+=60_000;await cache.collect();await expect(stat(partial)).rejects.toMatchObject({code:'ENOENT'});
});
it('expires originals, previews and thumbnails after 7/30/90 days without touching sources or recovery materials',async()=>{
 const protectedPaths=['source.png','history/version/background','inputs/message/file.png'];for(const p of protectedPaths){await mkdir(join(home,p,'..'),{recursive:true});await writeFile(join(home,p),'protected');}
 const hd=await put('original'),preview=await put('preview'),thumb=await put('thumbnail');clock+=7*day;expect((await cache.collect()).removed).toBe(1);await expect(stat(hd)).rejects.toMatchObject({code:'ENOENT'});expect(await readFile(preview,'utf8')).toBe('0123456789');
 clock+=23*day;expect((await cache.collect()).removed).toBe(1);clock+=60*day;expect((await cache.collect()).removed).toBe(1);await expect(stat(thumb)).rejects.toMatchObject({code:'ENOENT'});for(const p of protectedPaths)expect(await readFile(join(home,p),'utf8')).toBe('protected');
});
it('reclaims HD before older lightweight entries to fit the existing budget',async()=>{
 await cache.close();cache=new DocumentPreviewCache({directory:join(home,'derived'),now:()=>clock,budgetBytes:15});const thumb=await put('thumbnail');clock++;const preview=await put('preview');clock++;const hd=await put('original');
 expect(await cache.collect()).toEqual({removed:2,bytes:20});expect(await readFile(thumb,'utf8')).toBe('0123456789');await expect(stat(hd)).rejects.toBeDefined();await expect(stat(preview)).rejects.toBeDefined();
});
it('protects an actively leased original even when expired or over budget',async()=>{
 const lease=await cache.lease(key('original'),async p=>{await writeFile(p,'active');});clock+=8*day;expect((await cache.collect()).removed).toBe(0);expect(await readFile(lease.path,'utf8')).toBe('active');lease.release();expect((await cache.collect()).removed).toBe(1);
});
it('coalesces rendering, publishes only a finished file and reuses indexed assets after restart',async()=>{
 let finish!:()=>void,entered!:()=>void,renders=0;const begun=new Promise<void>(r=>entered=r),gate=new Promise<void>(r=>finish=r);
 const render=async(p:string)=>{renders++;entered();await gate;await writeFile(p,'finished');};const a=cache.lease(key('preview'),render),b=cache.lease(key('preview'),render);await begun;await cache.collect();finish();const [x,y]=await Promise.all([a,b]);expect(x.path).toBe(y.path);expect(renders).toBe(1);expect(await readFile(x.path,'utf8')).toBe('finished');x.release();y.release();
 await cache.close();cache=new DocumentPreviewCache({directory:join(home,'derived'),now:()=>clock});const reused=await cache.lease(key('preview'),async()=>{throw Error('Must reuse finished asset');});expect(reused.path).toBe(x.path);reused.release();
});
it('keeps a good preview when an HD render fails and never deletes unregistered paths',async()=>{
 const preview=await put('preview');await expect(cache.lease(key('original'),async p=>{await writeFile(p,'partial');throw Error('disk full');})).rejects.toThrow('disk full');
 const unknown=join(home,'derived','unregistered.png');await writeFile(unknown,'not registered');await cache.collect();expect(await readFile(preview,'utf8')).toBe('0123456789');expect(await readFile(unknown,'utf8')).toBe('not registered');
});
it('accounts for disposable readonly snapshots, preserves active readers and keeps the 24 hour rule',async()=>{
 await cache.close();const readonlyDirectory=join(home,'readonly');cache=new DocumentPreviewCache({directory:join(home,'derived'),readonlyDirectory,now:()=>clock});const folder=join(readonlyDirectory,'22222222-2222-4222-8222-222222222222');await mkdir(folder,{recursive:true});await writeFile(join(folder,'original.pdf'),'cached original');await cache.trackSnapshot(folder);
 const release=await cache.holdReadonly();clock+=day;expect((await cache.collect()).removed).toBe(0);release();expect((await cache.collect()).removed).toBe(1);await expect(stat(folder)).rejects.toMatchObject({code:'ENOENT'});
 await expect(cache.trackSnapshot(join(home,'history'))).rejects.toMatchObject({status:400});
});
it('still expires old previews when more than one sweep of fresh HD entries exists',async()=>{
 const preview=await put('preview');clock+=31*day;for(let page=1;page<=200;page++)for(let n=0;n<6;n++){const item=await cache.lease({...key('original',page),version:'recent-'+n},async p=>{await writeFile(p,'x');});item.release();}
 expect((await cache.collect()).removed).toBe(1);await expect(stat(preview)).rejects.toMatchObject({code:'ENOENT'});
},60_000); // Publishes 1,200 files with fsync before checking a single collection.
