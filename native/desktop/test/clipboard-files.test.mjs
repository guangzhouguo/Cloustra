import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,readdir,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {runInNewContext} from 'node:vm';
import {createClipboardFiles} from '../clipboard-files.mjs';

test('mac file copy stages only complete original bytes in a private location and cleans up on failure',async t=>{
 const root=await mkdtemp(join(tmpdir(),'clipboard-test-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const data=new Uint8Array([0,255,4,65]),written=[];
 let fail=false,focused=true;
 const service=createClipboardFiles(root,async url=>{
  if(fail)throw Error('write failed');
  const path=fileURLToPath(url);
  assert.deepEqual(await readFile(path),Buffer.from(data));
  assert.equal((await stat(path)).mode&0o777,0o600);
  written.push(path);
 },async()=>{});
 const allowed=()=>focused;
 for(const name of ['','..','../test','/tmp/other','a\\b','a:b','x\0y'])await assert.rejects(service.copy(name,data,allowed));
 await service.copy('文 件 #1.zip',data,allowed);
 assert.ok(written[0].endsWith('/文 件 #1.zip'));
 assert.equal((await readdir(root)).length,1);
 fail=true;await assert.rejects(service.copy('new.zip',data,allowed));
 assert.equal((await readdir(root)).length,1);
 fail=false;focused=false;await assert.rejects(service.copy('new.zip',data,allowed));
 assert.equal(written.length,1);
 focused=true;await service.copy('new.zip',data,allowed);
 await assert.rejects(stat(written[0]));
 service.dispose();assert.deepEqual(await readdir(root),[]);
});

test('only an active click can start a one-shot Mac file copy in either preload',async()=>{
 for(const [name,href,flag] of [['workbench','http://127.0.0.1:4327/','--cloustra-workbench-origin=http://127.0.0.1:4327'],
   ['console','https://hub.test/computers/device/','--cloustra-console-url=https://hub.test/computers/device/']]){
  const source=await readFile(new URL('../'+name+'-preload.cjs',import.meta.url),'utf8');
  const exposed={},called=[],navigator={userActivation:{isActive:false}};
  runInNewContext(source,{navigator,URL,location:new URL(href),window:{addEventListener(){}},process:{isMainFrame:true,platform:'darwin',argv:[flag]},
   require:()=>({contextBridge:{exposeInMainWorld:(k,v)=>{exposed[k]=v;}},ipcRenderer:{on(){},invoke:(...args)=>called.push(args)}})});
  const api=exposed.cloustraClipboardFile;
  assert.throws(()=>api.begin());navigator.userActivation.isActive=true;
  const complete=api.begin();navigator.userActivation.isActive=false;
  complete('demo',new Uint8Array([1]));assert.throws(()=>complete('demo',new Uint8Array([2])));
  assert.equal(called.length,1);assert.equal(called[0][0],'clipboard:copy-file');
 }
});
