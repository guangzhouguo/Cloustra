import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync,symlinkSync,linkSync,rmSync,chmodSync,lstatSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {importDelivery,prepareDelivery,fetchDelivery} from '../../scripts/orchestration-delivery.mjs';
const moduleUrl=pathToFileURL(resolve('scripts/orchestration-delivery.mjs')).href;
const hash='a'.repeat(64),baseline='b'.repeat(40),paths=['src/a.mjs','src/b.mjs'];
const git=(root,args)=>{const r=spawnSync('/usr/bin/git',['-c','core.hooksPath=/dev/null',...args],{cwd:root,encoding:'utf8'});assert.equal(r.status,0,r.stderr);return r.stdout.trim();};
function fixture(t){
 mkdirSync('.local',{recursive:true});const dir=mkdtempSync(resolve('.local/delivery-contract-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const target=join(dir,'target'),privateDir=join(dir,'private');mkdirSync(target);mkdirSync(privateDir,{mode:0o700});mkdirSync(join(target,'src'));
 for(const p of paths)writeFileSync(join(target,p),'old\n');
 git(target,['init','-q']);git(target,['checkout','-qb','codex/delivery-test']);git(target,['add','src']);git(target,['-c','user.name=Test','-c','user.email=test@localhost','commit','-qm','base']);
 const manifest={version:1,targetRoot:target,targetHead:git(target,['rev-parse','HEAD']),targetBranch:'codex/delivery-test',profileId:'real-code',baseline,paths,before:Object.fromEntries(paths.map(p=>[p,'old\n']))};
 const manifestPath=join(privateDir,'manifest.json'),journalPath=join(privateDir,'journal.json');writeFileSync(manifestPath,JSON.stringify(manifest),{mode:0o600});
 const detail={id:'b11059db-d13b-42a7-811d-938a24a152f7',status:'completed',active:false,preview:{profileId:'real-code',contract:{baseline,main:{writeFiles:paths},workers:{}}},commands:[{status:'completed',unresolvedFailure:false}],final:{verified:true,digest:hash,treeHash:hash},acceptance:{decision:'accept',digest:hash,revision:1},diffs:[{actor:'final-main-tree',state:'final-verified',files:paths.map(path=>({path,before:'old\n',after:'new\n'}))}]};
 return {dir,target,privateDir,manifest,manifestPath,journalPath,detail};
}
const fails=(fn,code)=>assert.throws(fn,e=>e.code===code);
test('inspection does not write, accepted delivery applies once, exact repeat is idempotent',t=>{
 const f=fixture(t);assert.equal(importDelivery(f.manifestPath,f.detail).writes.length,2);assert.equal(existsSync(f.journalPath),false);
 assert.equal(readFileSync(join(f.target,paths[0]),'utf8'),'old\n');
 assert.equal(importDelivery(f.manifestPath,f.detail,{apply:true,journalPath:f.journalPath}).written.length,2);
 const again=importDelivery(f.manifestPath,f.detail,{apply:true,journalPath:f.journalPath});assert.equal(again.written.length,0);assert.equal(again.unchanged.length,2);
 assert.equal(JSON.parse(readFileSync(f.journalPath)).state,'applied');assert.equal(git(f.target,['rev-parse','HEAD']),f.manifest.targetHead);
});
test('last-file human edit prevents first-file write',t=>{const f=fixture(t);writeFileSync(join(f.target,paths[1]),'human edit');fails(()=>importDelivery(f.manifestPath,f.detail,{apply:true,journalPath:f.journalPath}),'DELIVERY_CONFLICT');assert.equal(readFileSync(join(f.target,paths[0]),'utf8'),'old\n');assert.equal(existsSync(f.journalPath),false);});
test('actual SIGKILL after first write retains intent and recovers exact missing suffix',t=>{
 const f=fixture(t);const runner=`import {importDelivery} from ${JSON.stringify(moduleUrl)};importDelivery(${JSON.stringify(f.manifestPath)},${JSON.stringify(f.detail)},{apply:true,journalPath:${JSON.stringify(f.journalPath)},afterWrite(){process.kill(process.pid,'SIGKILL')}});`;
 const r=spawnSync(process.execPath,['--input-type=module','-e',runner],{encoding:'utf8'});assert.equal(r.signal,'SIGKILL');
 assert.equal(JSON.parse(readFileSync(f.journalPath)).state,'prepared');assert.equal(readFileSync(join(f.target,paths[0]),'utf8'),'new\n');assert.equal(readFileSync(join(f.target,paths[1]),'utf8'),'old\n');
 const recovered=importDelivery(f.manifestPath,f.detail,{apply:true,journalPath:f.journalPath});assert.deepEqual(recovered.written,[paths[1]]);assert.deepEqual(recovered.unchanged,[paths[0]]);
});
test('human edit after interruption blocks recovery and preserves all evidence',t=>{const f=fixture(t);assert.throws(()=>importDelivery(f.manifestPath,f.detail,{apply:true,journalPath:f.journalPath,afterWrite(){throw Error('lost ack');}}));writeFileSync(join(f.target,paths[1]),'human');const before=readFileSync(f.journalPath,'utf8');fails(()=>importDelivery(f.manifestPath,f.detail,{apply:true,journalPath:f.journalPath}),'DELIVERY_CONFLICT');assert.equal(readFileSync(f.journalPath,'utf8'),before);assert.equal(readFileSync(join(f.target,paths[1]),'utf8'),'human');});
test('post-apply revert cannot silently replay a completed delivery',t=>{const f=fixture(t);importDelivery(f.manifestPath,f.detail,{apply:true,journalPath:f.journalPath});writeFileSync(join(f.target,paths[0]),'old\n');fails(()=>importDelivery(f.manifestPath,f.detail,{apply:true,journalPath:f.journalPath}),'DELIVERY_POST_APPLY_DRIFT');});
test('changed target branch is refused',t=>{const f=fixture(t);git(f.target,['checkout','-qb','codex/other']);fails(()=>importDelivery(f.manifestPath,f.detail),'DELIVERY_TARGET_CHANGED');});
test('different journal cannot authorize a new accepted revision',t=>{const f=fixture(t);importDelivery(f.manifestPath,f.detail,{apply:true,journalPath:f.journalPath});f.detail.acceptance.revision=2;fails(()=>importDelivery(f.manifestPath,f.detail,{apply:true,journalPath:f.journalPath}),'DELIVERY_JOURNAL_CONFLICT');});
test('symlink and hardlink files are refused without touching referent',t=>{const f=fixture(t);const p=join(f.target,paths[0]),outside=join(f.dir,'outside');writeFileSync(outside,'secret');rmSync(p);symlinkSync(outside,p);fails(()=>importDelivery(f.manifestPath,f.detail),'DELIVERY_UNSAFE_PATH');rmSync(p);linkSync(outside,p);fails(()=>importDelivery(f.manifestPath,f.detail),'DELIVERY_UNSAFE_PATH');assert.equal(readFileSync(outside,'utf8'),'secret');});
test('host baseline mismatch rejects superficially accepted patch',t=>{const f=fixture(t);f.detail.diffs[0].files[0].before='forged';fails(()=>importDelivery(f.manifestPath,f.detail),'DELIVERY_BASELINE_CHANGED');});
test('world-readable manifest is refused',t=>{const f=fixture(t);chmodSync(f.manifestPath,0o644);fails(()=>importDelivery(f.manifestPath,f.detail),'DELIVERY_UNSAFE_STORAGE');});
test('prepare snapshots only explicitly enrolled bytes, preserving dirty source and absent new modules',t=>{
 const f=fixture(t);writeFileSync(join(f.target,paths[0]),'dirty source\n');const tests='tests/native.test.mjs';mkdirSync(join(f.target,'tests'));writeFileSync(join(f.target,tests),'import test from "node:test"; test("ok",()=>{});\n');
 writeFileSync(join(f.target,'credentials.json'),'DO NOT COPY');
 const slot={goal:'test',writeFiles:['src/new.mjs'],testFiles:[tests],requiredOutputFields:['implementation']};
 const spec={version:1,targetRoot:f.target,profile:{id:'real-code',label:'real',workerProvider:'deepseek-code',readFiles:[paths[0],'src/new.mjs',tests],testFiles:[tests],main:slot,workers:{}}};
 const specPath=join(f.privateDir,'spec.json');writeFileSync(specPath,JSON.stringify(spec),{mode:0o600});const out=join(f.privateDir,'task');const result=prepareDelivery(specPath,out);
 assert.equal(readFileSync(join(out,'source',paths[0]),'utf8'),'dirty source\n');assert.equal(existsSync(join(out,'source','credentials.json')),false);assert.equal(readFileSync(join(f.target,paths[0]),'utf8'),'dirty source\n');
 const m=JSON.parse(readFileSync(result.manifest));assert.equal(m.before['src/new.mjs'],null);assert.equal(m.targetHead,f.manifest.targetHead);
 fails(()=>prepareDelivery(specPath,out),'DELIVERY_FRESH_ROOT_REQUIRED');
});
test('remote URL and redirect-capable URL variations are refused before network',async()=>{for(const url of ['http://example.com:99','http://localhost:99','http://127.0.0.1:99/x','http://user@127.0.0.1:99','http://127.0.0.1:99/?q=x'])await assert.rejects(()=>fetchDelivery(url,'a'.repeat(36)),e=>e.code==='DELIVERY_LOCAL_URL_REQUIRED');});
test('new file creation and deletion retain absence versus empty text',t=>{const f=fixture(t);rmSync(join(f.target,paths[0]));f.manifest.before[paths[0]]=null;writeFileSync(f.manifestPath,JSON.stringify(f.manifest),{mode:0o600});f.detail.diffs[0].files=[{path:paths[0],before:null,after:''},{path:paths[1],before:'old\n',after:null}];importDelivery(f.manifestPath,f.detail,{apply:true,journalPath:f.journalPath});assert.equal(readFileSync(join(f.target,paths[0]),'utf8'),'');assert.equal(existsSync(join(f.target,paths[1])),false);assert.equal(importDelivery(f.manifestPath,f.detail,{apply:true,journalPath:f.journalPath}).written.length,0);});
test('one OS lock fences concurrent writers even with different journals',async t=>{
 const {spawn}=await import('node:child_process');const f=fixture(t);
 const runner=`import {importDelivery} from ${JSON.stringify(moduleUrl)};importDelivery(${JSON.stringify(f.manifestPath)},${JSON.stringify(f.detail)},{apply:true,journalPath:${JSON.stringify(f.journalPath)},afterWrite(){process.stdout.write('READY\\n');Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,30000);}});`;
 const child=spawn(process.execPath,['--input-type=module','-e',runner],{stdio:['ignore','pipe','pipe']});let error='';child.stderr.on('data',b=>error+=b);
 try{await new Promise((yes,no)=>{const timer=setTimeout(()=>no(Error('writer did not become ready: '+error)),5000);child.stdout.once('data',()=>{clearTimeout(timer);yes();});child.once('exit',()=>{clearTimeout(timer);no(Error('writer exited early: '+error));});});
  fails(()=>importDelivery(f.manifestPath,f.detail,{apply:true,journalPath:join(f.privateDir,'second.json')}),'DELIVERY_BUSY');assert.equal(existsSync(join(f.privateDir,'second.json')),false);
 }finally{const exited=new Promise(yes=>child.once('exit',yes));child.kill('SIGKILL');await exited;}
 assert.equal(importDelivery(f.manifestPath,f.detail,{apply:true,journalPath:f.journalPath}).written.length,1);
});
test('host CAS treats a BOM prefix as actual changed bytes',t=>{const f=fixture(t);writeFileSync(join(f.target,paths[0]),'\ufeffold\n');fails(()=>importDelivery(f.manifestPath,f.detail),'DELIVERY_CONFLICT');assert.equal(readFileSync(join(f.target,paths[0]),'utf8'),'\ufeffold\n');});

test('host replacement preserves an existing executable permission',t=>{const f=fixture(t);const p=join(f.target,paths[0]);chmodSync(p,0o755);importDelivery(f.manifestPath,f.detail,{apply:true,journalPath:f.journalPath});assert.equal(lstatSync(p).mode&0o777,0o755);});
