import {afterEach,expect,it} from 'vitest';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,symlinkSync,existsSync,cpSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DeveloperVersions,readBuildInfo} from '../src/server/developer-versions';

const roots:string[]=[];
const info=(id:string)=>({format:1,application:'mac-butler',version:'0.1.0',buildId:id,builtAt:'2026-10-15T00:00:00.000Z',revision:null,apiVersion:1});
function fixture(){const root=mkdtempSync(join(tmpdir(),'butler-versions-'));roots.push(root);const client=join(root,'dist/client');mkdirSync(join(client,'assets'),{recursive:true});const data=join(root,'data');mkdirSync(data);return{root,client,data,store:new DeveloperVersions({allowed:true,projectRoot:root,dataDir:data})};}
function build(client:string,id:string){writeFileSync(join(client,'build-info.json'),JSON.stringify(info(id)));writeFileSync(join(client,'index.html'),`<script src="/assets/${id}.js"></script>`);writeFileSync(join(client,'assets',id+'.js'),id);}
afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});
it('keeps only the latest verified preview across restarts',()=>{
 const f=fixture();build(f.client,'build-a');f.store.capture();f.store.select('build-a');f.store.enable(true);
 build(f.client,'build-b');f.store.capture();f.store.select('build-b');
 const restarted=new DeveloperVersions({allowed:true,projectRoot:f.root,dataDir:f.data});
 expect(restarted.status()).toMatchObject({enabled:true,selected:'build-b'});
 expect(restarted.status().releases.map(r=>r.buildId)).toEqual(['build-b']);
 expect(existsSync(join(f.data,'developer-previews/build-a'))).toBe(false);
 expect(readFileSync(join(f.client,'index.html'),'utf8')).toContain('build-b');
});
it('rejects traversal, symlinks, unknown builds and mutations of a recorded build',()=>{
 const f=fixture();build(f.client,'build-a');f.store.capture();
 expect(()=>f.store.file('build-a','../state.json')).toThrow();
 expect(()=>f.store.select('missing')).toThrow();
 writeFileSync(join(f.client,'assets/build-a.js'),'changed');expect(()=>f.store.capture()).toThrow();
 build(f.client,'build-b');
 const link=join(f.client,'assets/secret');
 if(process.platform==='win32')symlinkSync(f.data,link,'junction');
 else symlinkSync('/etc/passwd',link);
 expect(()=>f.store.capture()).toThrow();
});
it('pins download workers and bridges while excluding separately distributed tools',()=>{
 const f=fixture();build(f.client,'download-build');
 const download=join(f.client,'tools/direct-download/1');mkdirSync(download,{recursive:true});
 mkdirSync(join(f.client,'tools/unrelated'),{recursive:true});
 writeFileSync(join(f.client,'tools/unrelated/large.bin'),'separate tool');
 writeFileSync(join(download,'worker.js'),'self.addEventListener("fetch",()=>{});');
 writeFileSync(join(download,'bridge.html'),'<script>parent.postMessage("ready",location.origin)</script>');
 f.store.latest();
 for(const name of ['worker.js','bridge.html'])expect(readFileSync(f.store.file('download-build','tools/direct-download/1/'+name),'utf8')).toBe(readFileSync(join(download,name),'utf8'));
 expect(()=>f.store.file('download-build','tools/unrelated/large.bin')).toThrow();
 writeFileSync(join(download,'worker.js'),'changed worker');
 expect(()=>f.store.capture()).toThrow('同一版本的文件已变化');
});
it('replaces the selection on capture and retains only one snapshot',()=>{
 const f=fixture();for(let n=0;n<7;n++){build(f.client,'build-'+n);f.store.capture();if(n===0)f.store.select('build-0');}
 expect(f.store.status().releases.map(r=>r.buildId)).toEqual(['build-6']);expect(f.store.status().selected).toBe('build-6');
});
it('preserves the exact download runtime of an open page when its preview is replaced',()=>{
 const f=fixture(),relative='tools/direct-download/1/';
 mkdirSync(join(f.client,relative),{recursive:true});
 for(const id of ['old','new']){
  build(f.client,id);
  for(const name of ['worker.js','bridge.html'])writeFileSync(join(f.client,relative,name),id+name);
  f.store.latest();
 }
 const restarted=new DeveloperVersions({allowed:true,projectRoot:f.root,dataDir:f.data});
 expect(restarted.status().releases.map(r=>r.buildId)).toEqual(['new']);
 expect(existsSync(join(f.data,'developer-previews/old'))).toBe(false);
 for(const name of ['worker.js','bridge.html']){
  expect(readFileSync(restarted.file('old',relative+name),'utf8')).toBe('old'+name);
  expect(readFileSync(restarted.file('new',relative+name),'utf8')).toBe('new'+name);
 }
 for(const path of ['index.html','assets/old.js',relative+'other.js',relative+'../worker.js'])expect(()=>restarted.file('old',path)).toThrow();
 expect(()=>restarted.file('unknown',relative+'worker.js')).toThrow();
 const archived=restarted.file('old',relative+'worker.js');rmSync(archived);
 if(process.platform==='win32')symlinkSync(f.client,archived,'junction');
 else symlinkSync(join(f.client,'index.html'),archived);
 expect(()=>restarted.file('old',relative+'worker.js')).toThrow();
});
it('updates an enabled preview on restart and prunes legacy snapshots even when the current snapshot already exists',()=>{
 const f=fixture();build(f.client,'old');f.store.capture();f.store.enable(true);
 const backup=join(f.root,'legacy');cpSync(join(f.data,'developer-previews/old'),backup,{recursive:true});
 build(f.client,'new');f.store.capture();cpSync(backup,join(f.data,'developer-previews/old'),{recursive:true});
 const restarted=new DeveloperVersions({allowed:true,projectRoot:f.root,dataDir:f.data});
 expect(restarted.status().releases.map(r=>r.buildId)).toEqual(['new']);
 build(f.client,'newer');
 expect(new DeveloperVersions({allowed:true,projectRoot:f.root,dataDir:f.data}).status()).toMatchObject({enabled:true,selected:'newer'});
});
it('retains the last good preview when a replacement build is incomplete',()=>{
 const f=fixture();build(f.client,'good');f.store.latest();build(f.client,'incomplete');rmSync(join(f.client,'index.html'));
 expect(()=>f.store.latest()).toThrow();
 expect(new DeveloperVersions({allowed:true,projectRoot:f.root,dataDir:f.data}).status()).toMatchObject({enabled:true,selected:'good'});
 expect(readFileSync(f.store.file('good','index.html'),'utf8')).toContain('good');
});
it('does not mistake HTML, missing files or malformed metadata for a published build',()=>{
 const f=fixture();expect(readBuildInfo(f.client)).toBeNull();writeFileSync(join(f.client,'build-info.json'),'<html>SPA fallback</html>');expect(readBuildInfo(f.client)).toBeNull();
 writeFileSync(join(f.client,'build-info.json'),JSON.stringify({...info('a'),buildId:'../escape'}));expect(readBuildInfo(f.client)).toBeNull();
});

it('initializes a new development installation but respects an explicit disabled preview',()=>{
 const f=fixture();build(f.client,'development-first');
 writeFileSync(join(f.client,'release-info.json'),JSON.stringify({...info('development-first'),channel:'development',tag:null}));
 expect(new DeveloperVersions({allowed:true,projectRoot:f.root,dataDir:f.data}).status().enabled).toBe(false);
 writeFileSync(join(f.data,'cloud-inbox.json'),'{}');
 const first=new DeveloperVersions({allowed:true,projectRoot:f.root,dataDir:f.data});expect(first.status()).toMatchObject({enabled:true,selected:'development-first'});
 first.enable(false);expect(new DeveloperVersions({allowed:true,projectRoot:f.root,dataDir:f.data}).status().enabled).toBe(false);
 const stable=fixture();build(stable.client,'stable-first');
 writeFileSync(join(stable.client,'release-info.json'),JSON.stringify({...info('stable-first'),revision:'a'.repeat(40),channel:'stable',tag:'v0.1.0'}));
 expect(new DeveloperVersions({projectRoot:stable.root,dataDir:stable.data}).status().enabled).toBe(false);
});
it('ignores a previously enabled snapshot on a stable host and preserves it for the development host',()=>{
 const f=fixture();build(f.client,'old-development');f.store.latest();
 const disabled=new DeveloperVersions({projectRoot:f.root,dataDir:f.data,allowed:false});
 expect(disabled.status()).toEqual({enabled:false,selected:null,releases:[]});
 expect(disabled.activePreview()).toBeNull();
 expect(()=>disabled.latest()).toThrow(/仅开发版/);
 expect(()=>disabled.file('old-development','index.html')).toThrow(/仅开发版/);
 expect(f.store.activePreview()).toBe('old-development');
});

function restartInBackground(f:ReturnType<typeof fixture>){
 return new DeveloperVersions({allowed:true,projectRoot:f.root,dataDir:f.data,refresh:'background'});
}
it('blocks only preview access until full startup verification and coalesces concurrent captures',async()=>{
 const f=fixture();build(f.client,'initial');f.store.latest();
 build(f.client,'next');
 const host=restartInBackground(f);
 expect(host.busy).toBe(true);
 expect(host.activePreview()).toBeNull();
 expect(host.status().enabled).toBe(false);
 const first=host.refresh(),again=host.refresh(),login=host.refresh(true);
 expect(first).toBe(again);
 const [release,account]=await Promise.all([first,login]);
 expect(release.buildId).toBe('next');expect(account).toEqual(release);
 expect(host.activePreview()).toBe('next');
 expect(host.status().releases.map(r=>r.buildId)).toEqual(['next']);
 expect(host.busy).toBe(false);
});
it('cannot silently re-enable preview after a disable during background capture',async()=>{
 const f=fixture();build(f.client,'initial');f.store.latest();
 const host=restartInBackground(f);
 const pending=host.refresh(true);
 host.enable(false);
 await expect(pending).rejects.toThrow('预览选择已更改');
 expect(host.activePreview()).toBeNull();
 expect(restartInBackground(f).busy).toBe(false);
});
it('does not expose a tampered same-build preview after restart and checks again on manual refresh',async()=>{
 const f=fixture();build(f.client,'initial');f.store.latest();
 const file=f.store.file('initial','assets/initial.js');
 writeFileSync(file,'changed');
 const host=restartInBackground(f);
 await host.settled();
 expect(host.activePreview()).toBeNull();
 expect(()=>host.enable(true)).toThrow();
 writeFileSync(file,'initial');
 await host.refresh(true);expect(host.activePreview()).toBe('initial');
 writeFileSync(file,'changed again');
 await expect(host.refresh(true)).rejects.toThrow('预览文件校验失败');
 expect(host.activePreview()).toBeNull();
});
it('retains only a verified previous snapshot on incomplete upgrade',async()=>{
 const f=fixture();build(f.client,'good');f.store.latest();build(f.client,'bad');rmSync(join(f.client,'index.html'));
 const host=restartInBackground(f);
 await host.settled();expect(host.activePreview()).toBe('good');
 writeFileSync(f.store.file('good','assets/good.js'),'changed');
 const next=restartInBackground(f);
 await next.settled();expect(next.activePreview()).toBeNull();
});
it('does not publish a capture for a different build or allow a later login to join it',async()=>{
 const f=fixture();build(f.client,'first');f.store.latest();
 const host=restartInBackground(f);
 build(f.client,'second');
 await expect(host.refresh(true)).rejects.toThrow('构建正在变化');
 await host.settled();
 expect(host.status().selected).toBe('first');
 await host.refresh(true);expect(host.activePreview()).toBe('second');
});
it('starts no worker for stable or explicitly disabled installations',()=>{
 const f=fixture();build(f.client,'development');f.store.latest();
 const stable=new DeveloperVersions({allowed:false,projectRoot:f.root,dataDir:f.data,refresh:'background'});
 expect(stable.busy).toBe(false);expect(stable.activePreview()).toBeNull();
 expect(()=>stable.refresh()).toThrow('仅开发版');
 f.store.enable(false);expect(restartInBackground(f).busy).toBe(false);
});
