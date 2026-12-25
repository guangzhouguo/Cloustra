import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,rename,realpath,stat,symlink,chmod,lstat,lchmod,readlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
const transaction = await import('../updates/transaction.mjs').catch(()=>({}));
const text = path=>readFile(path,'utf8');
async function exchange(a,b){const temp=a+'.exchange';await rename(a,temp);await rename(b,a);await rename(temp,b);}
async function fixture(t){
 const base=await realpath(await mkdtemp(join(tmpdir(),'cloustra-transaction-')));t.after(()=>rm(base,{recursive:true,force:true}));
 const root=join(base,'source'),appPath=join(base,'Cloustra.app'),transactionDir=join(base,'transaction');
 const config={root,appPath,transactionDir,node:process.execPath,stageApp:join(transactionDir,'staged.app'),stageDist:join(transactionDir,'staged-dist'),buildId:'new-build',healthTimeoutMs:20};
 for(const path of [root,appPath,transactionDir,config.stageApp,config.stageDist,join(root,'dist'),join(root,'.local/development'),join(root,'scripts'),join(root,'.git'),join(root,'node_modules')])await mkdir(path,{recursive:true,mode:0o700});
 for(const [path,value]of [[join(appPath,'version'),'old'],[join(root,'dist/version'),'old'],[join(config.stageApp,'version'),'new'],[join(config.stageDist,'version'),'new'],[join(root,'.local/development/database'),'before'],[join(root,'.local/development/computer-id'),'same-id'],[join(root,'.git/keep'),'git'],[join(root,'node_modules/keep'),'modules']])await writeFile(path,value,{mode:0o600});
 const lifecycle=`import{readFileSync,writeFileSync,appendFileSync}from'node:fs';process.umask(0o077);const action=process.argv[2];if(process.cwd()!==${JSON.stringify(root)}||process.env.BUTLER_NATIVE_CHANNEL!=='development')throw Error('wrong invocation');appendFileSync('calls',action+'\\n');if(action==='start'&&readFileSync('dist/version','utf8')==='new'){writeFileSync('.local/development/database','migrated');writeFileSync('.local/development/new-file','created');writeFileSync('.local/development/server-process.json',JSON.stringify({root:process.cwd(),entry:process.cwd()+'/dist/server/server/index.js',node:process.execPath,pid:process.pid,port:4327,launchId:'new-launch',buildId:'new-build'}));}`;
 await writeFile(join(root,'scripts/lifecycle.mjs'),lifecycle,{mode:0o600});
 const deps={enterQuarantine:async()=>{},leaveQuarantine:async()=>{},assertStopped:async()=>{},withLock:async(_config,run)=>run(),swap:exchange,health:async()=>({app:'mac-butler',mode:'local',clientBuild:'new-build',launchId:'new-launch'}),delay:async()=>{}};
 return {base,root,config,deps,data:join(root,'.local/development')};
}

test('successful transaction backs up data before migration and preserves source and identities',async t=>{
 assert.equal(typeof transaction.applyTransaction,'function');const f=await fixture(t);
 await symlink('/missing/external',join(f.data,'external-link'));
 const result=await transaction.applyTransaction(f.config,f.deps);
 assert.equal(result.status,'committed',result.error);assert.equal(await text(join(f.config.appPath,'version')),'new');assert.equal(await text(join(f.root,'dist/version')),'new');
 assert.equal(await text(join(f.data,'database')),'migrated');assert.equal(await text(join(f.config.transactionDir,'data-backup/database')),'before');
 assert.equal((await stat(join(f.config.transactionDir,'data-backup/database'))).mode&0o777,0o600);
 assert.equal(await text(join(f.data,'computer-id')),'same-id');assert.equal(await text(join(f.root,'.git/keep')),'git');assert.equal(await text(join(f.root,'node_modules/keep')),'modules');
 assert.equal(await text(join(f.root,'calls')),'stop\nstart\n');
 assert.equal((await transaction.recoverTransaction(f.config,f.deps)).status,'committed');
});

test('macOS backup and restore preserve permissions on a link without touching its target',{skip:process.platform!=='darwin'},async t=>{
 const f=await fixture(t),link=join(f.data,'document-link'),target=join(f.base,'private-document');
 await writeFile(target,'original',{mode:0o600});
 await symlink(target,link);
 await lchmod(link,0o755);
 f.deps.health=async()=>({app:'different-service'});
 const previousMask=process.umask(0o077);
 try{
  const result=await transaction.applyTransaction(f.config,f.deps);
  assert.equal(result.status,'rolled-back');
  assert.match(result.error,/health/i);
  for(const copy of [link,join(f.config.transactionDir,'data-backup/document-link')]){
   assert.equal(await readlink(copy),target);
   assert.equal((await lstat(copy)).mode&0o777,0o755);
  }
  assert.equal((await stat(target)).mode&0o777,0o600);
 }finally{process.umask(previousMask);}
});
test('failed health rolls back app, runtime and data while preserving failed data',async t=>{
 assert.equal(typeof transaction.applyTransaction,'function');const f=await fixture(t);f.deps.health=async()=>({app:'different-service',mode:'local',clientBuild:'new-build',launchId:'new-launch'});
 const result=await transaction.applyTransaction(f.config,f.deps);
 assert.equal(result.status,'rolled-back');assert.match(result.error,/health/i);
 assert.equal(await text(join(f.config.appPath,'version')),'old');assert.equal(await text(join(f.root,'dist/version')),'old');assert.equal(await text(join(f.data,'database')),'before');
 await assert.rejects(text(join(f.data,'new-file')),/ENOENT/);assert.equal(await text(join(f.config.transactionDir,'failed-data/database')),'migrated');
 assert.equal(await text(join(f.root,'calls')),'stop\nstart\nstop\nstart\n');
 const again=await transaction.recoverTransaction(f.config,f.deps);assert.equal(again.status,'rolled-back');assert.equal(await text(join(f.root,'calls')),'stop\nstart\nstop\nstart\n');
});

test('failure before backup never swaps either artifact or overwrites an existing backup',async t=>{
 assert.equal(typeof transaction.applyTransaction,'function');const f=await fixture(t);await mkdir(join(f.config.transactionDir,'data-backup'));await writeFile(join(f.config.transactionDir,'data-backup/keep'),'unverified');
 await assert.rejects(transaction.applyTransaction(f.config,f.deps),/backup|reserved/i);
 assert.equal(await text(join(f.config.transactionDir,'data-backup/keep')),'unverified');assert.equal(await text(join(f.root,'dist/version')),'old');assert.equal(await text(join(f.data,'database')),'before');await assert.rejects(text(join(f.root,'calls')),/ENOENT/);
});

test('configuration rejects aliases, overlapping directories and uncontained stages before stopping',async t=>{
 assert.equal(typeof transaction.applyTransaction,'function');const f=await fixture(t);
 await symlink(f.config.stageApp,join(f.config.transactionDir,'alias.app'));
 for(const config of [{...f.config,stageApp:join(f.config.transactionDir,'alias.app')},{...f.config,stageDist:join(f.root,'dist')},{...f.config,appPath:f.root},{...f.config,transactionDir:join(f.root,'.local/development')}])await assert.rejects(transaction.applyTransaction(config,f.deps),/path|symlink|overlap|inside|contain/i);
 await chmod(f.config.transactionDir,0o777);await assert.rejects(transaction.applyTransaction(f.config,f.deps),/private|permission/i);
 await assert.rejects(text(join(f.root,'calls')),/ENOENT/);
});

test('a still-running parent prevents any backend stop or journal creation',async t=>{
 assert.equal(typeof transaction.applyTransaction,'function');const f=await fixture(t);
 await assert.rejects(transaction.applyTransaction({...f.config,parentPid:process.pid,parentWaitMs:0},f.deps),/parent|application/i);
 await assert.rejects(text(join(f.root,'calls')),/ENOENT/);await assert.rejects(text(join(f.config.transactionDir,'journal.json')),/ENOENT/);
});

const moduleURL=new URL('../updates/transaction.mjs',import.meta.url).href;
async function crashApply(f,swapNumber){
 const source=`import{applyTransaction}from${JSON.stringify(moduleURL)};import{rename}from'node:fs/promises';let count=0;await applyTransaction(${JSON.stringify(f.config)},{enterQuarantine:async()=>{},leaveQuarantine:async()=>{},withLock:async(_c,run)=>run(),swap:async(a,b)=>{const temp=a+'.exchange';await rename(a,temp);await rename(b,a);await rename(temp,b);if(++count===${swapNumber})process.exit(86);},health:async()=>null});`;
 const child=spawnSync(process.execPath,['--input-type=module','--eval',source],{encoding:'utf8'});assert.equal(child.status,86,child.stderr);
}

test('recovery detects an exchange completed before its journal write and is repeatable',async t=>{
 const f=await fixture(t);await crashApply(f,1);
 assert.equal(await text(join(f.config.appPath,'version')),'new');assert.equal(await text(join(f.root,'dist/version')),'old');
 const result=await transaction.recoverTransaction(f.config,f.deps);assert.equal(result.status,'rolled-back');assert.equal(await text(join(f.config.appPath,'version')),'old');assert.equal(await text(join(f.root,'dist/version')),'old');
 const calls=await text(join(f.root,'calls'));await transaction.recoverTransaction(f.config,f.deps);assert.equal(await text(join(f.root,'calls')),calls);
});

test('recovery resumes a data exchange interrupted before its journal write',async t=>{
 const f=await fixture(t);await crashApply(f,5); // app, dist, rollback dist, rollback app, data restore
 assert.equal(await text(join(f.data,'database')),'before');assert.equal(await text(join(f.config.transactionDir,'failed-data/database')),'migrated');
 await transaction.recoverTransaction(f.config,f.deps);assert.equal(await text(join(f.data,'database')),'before');assert.equal(await text(join(f.config.appPath,'version')),'old');
});

test('recovery preserves an incomplete restore copy and retries it without losing failed data',async t=>{
 const f=await fixture(t);let stopCount=0;
 const lifecycle=async(action)=>{if(action==='stop'&&++stopCount===2)throw Error('stop temporarily unavailable');if(action==='start'){await writeFile(join(f.data,'database'),'migrated');}};
 await assert.rejects(transaction.applyTransaction(f.config,{...f.deps,lifecycle,health:async()=>null}),/recovery required/);
 await mkdir(join(f.config.transactionDir,'restore.partial'));await writeFile(join(f.config.transactionDir,'restore.partial/incomplete'),'preserve me');
 const result=await transaction.recoverTransaction(f.config,{...f.deps,lifecycle:async()=>{}});
 assert.equal(result.status,'rolled-back');assert.equal(await text(join(f.data,'database')),'before');assert.equal(await text(join(f.config.transactionDir,'failed-data/database')),'migrated');
 const names=await (await import('node:fs/promises')).readdir(f.config.transactionDir);assert.ok(names.some(name=>name.startsWith('restore.partial.incomplete-')));
});

test('a changed backup blocks destructive rollback and preserves both datasets',async t=>{
 const f=await fixture(t);let starts=0;
 const deps={...f.deps,lifecycle:async action=>{if(action==='start'){starts++;await writeFile(join(f.data,'database'),'migrated');await writeFile(join(f.config.transactionDir,'data-backup/database'),'corrupted');}},health:async()=>null};
 await assert.rejects(transaction.applyTransaction(f.config,deps),/Backup is unverified|changed/);assert.equal(starts,1);
 assert.equal(await text(join(f.data,'database')),'migrated');assert.equal(await text(join(f.config.transactionDir,'data-backup/database')),'corrupted');
 await assert.rejects(transaction.recoverTransaction(f.config,deps),/Backup is unverified|changed/);assert.equal(starts,1);
});

test('health rejects the right build from a different launch identity',async t=>{
 const f=await fixture(t);const result=await transaction.applyTransaction(f.config,{...f.deps,health:async()=>({app:'mac-butler',mode:'local',clientBuild:'new-build',launchId:'unrelated-process'})});assert.equal(result.status,'rolled-back');assert.equal(await text(join(f.data,'database')),'before');
});

test('native helper keeps app present during exchanges and OS lock excludes another worker',async t=>{
 const f=await fixture(t);const binary=join(f.config.transactionDir,'swap');
 const compiled=spawnSync('cc',['-O2','-Wall','-Wextra','-Werror',fileURLToPath(new URL('../updates/swap.c',import.meta.url)),'-o',binary],{encoding:'utf8'});assert.equal(compiled.status,0,compiled.stderr);
 // Compiler output inherits the caller umask; the updater requires a private helper.
 await chmod(binary,0o700);
 const {spawn}=await import('node:child_process');const holder=spawn(binary,['--lock',join(f.config.transactionDir,'worker.lock')],{stdio:['pipe','pipe','pipe']});t.after(()=>holder.kill());
 await new Promise((done,fail)=>{holder.once('error',fail);holder.stdout.once('data',data=>{assert.equal(data.toString(),'locked\n');done();});});
 await assert.rejects(transaction.applyTransaction({...f.config,swapBinary:binary},{health:f.deps.health,enterQuarantine:f.deps.enterQuarantine,leaveQuarantine:f.deps.leaveQuarantine}),error=>error.code==='UPDATER_BUSY');
 holder.stdin.end();await new Promise(done=>holder.once('close',done));
 const result=await transaction.applyTransaction({...f.config,swapBinary:binary},{health:f.deps.health,enterQuarantine:f.deps.enterQuarantine,leaveQuarantine:f.deps.leaveQuarantine});assert.equal(result.status,'committed',result.error);assert.equal(await text(join(f.config.appPath,'version')),'new');
});

test('worker validates private config and waits for the original application before any stop',async t=>{
 const f=await fixture(t),binary=join(f.config.transactionDir,'swap');
 const compiled=spawnSync('cc',['-O2',fileURLToPath(new URL('../updates/swap.c',import.meta.url)),'-o',binary],{encoding:'utf8'});assert.equal(compiled.status,0,compiled.stderr);
 // Compiler output inherits the caller umask; the updater requires a private helper.
 await chmod(binary,0o700);
 const configPath=join(f.config.transactionDir,'config.json');await writeFile(configPath,JSON.stringify({...f.config,swapBinary:binary,parentPid:process.pid,parentWaitMs:0}),{mode:0o600});
 const worker=fileURLToPath(new URL('../updates/worker.mjs',import.meta.url));
 let result=spawnSync(process.execPath,[worker,'apply',configPath],{encoding:'utf8'});assert.equal(result.status,1);assert.match(result.stderr,/parent|application/);
 await chmod(configPath,0o644);result=spawnSync(process.execPath,[worker,'apply',configPath],{encoding:'utf8'});assert.equal(result.status,1);assert.match(result.stderr,/private/);await assert.rejects(text(join(f.root,'calls')),/ENOENT/);
});

test('an unrecorded backend prevents data restoration even when lifecycle stop reports success',async t=>{
 const f=await fixture(t);const {spawn}=await import('node:child_process');await mkdir(join(f.root,'dist/server/server'),{recursive:true});
 await writeFile(join(f.root,'dist/server/server/index.js'),"setInterval(()=>{},1000);process.stdout.write('ready');");
 const orphan=spawn(await realpath(process.execPath),[join(f.root,'dist/server/server/index.js')],{cwd:f.root,stdio:['ignore','pipe','ignore']});
 t.after(()=>orphan.kill());await new Promise(done=>orphan.stdout.once('data',done));
 const deps={...f.deps,assertStopped:undefined,lifecycle:async()=>{},health:async()=>null};
 const result=await transaction.applyTransaction(f.config,deps);assert.equal(result.status,'rolled-back');assert.match(result.error,/still running|process remains/);
 assert.equal(await text(join(f.data,'database')),'before');await assert.rejects(text(join(f.config.transactionDir,'data-backup/database')),/ENOENT/);
});

test('an installed app beneath root/.local can update without touching development data',async t=>{
 const f=await fixture(t),installed=join(f.root,'.local/Cloustra.app');await rename(f.config.appPath,installed);f.config.appPath=installed;
 const result=await transaction.applyTransaction(f.config,f.deps);assert.equal(result.status,'committed',result.error);assert.equal(await text(join(installed,'version')),'new');assert.equal(await text(join(f.data,'computer-id')),'same-id');
});

test('an app nested in runtime data is rejected before stopping',async t=>{
 const f=await fixture(t),installed=join(f.data,'nested.app');await rename(f.config.appPath,installed);f.config.appPath=installed;
 await assert.rejects(transaction.applyTransaction(f.config,f.deps),/overlap|data/);await assert.rejects(text(join(f.root,'calls')),/ENOENT/);
});

test('an orphan started by the new backend blocks rollback until it has exited',async t=>{
 const f=await fixture(t);const {spawn}=await import('node:child_process');await mkdir(join(f.config.stageDist,'server/server'),{recursive:true});
 await writeFile(join(f.config.stageDist,'server/server/index.js'),"setInterval(()=>{},1000);process.stdout.write('ready');");let orphan;
 const deps={...f.deps,assertStopped:undefined,health:async()=>null,lifecycle:async action=>{if(action==='start'){await writeFile(join(f.data,'database'),'migrated');orphan=spawn(await realpath(process.execPath),[join(f.root,'dist/server/server/index.js')],{cwd:f.root,stdio:['ignore','pipe','ignore']});await new Promise(done=>orphan.stdout.once('data',done));}}};
 t.after(()=>orphan?.kill());await assert.rejects(transaction.applyTransaction(f.config,deps),/process remains|still running/);
 assert.equal(await text(join(f.data,'database')),'migrated');assert.equal(await text(join(f.config.transactionDir,'data-backup/database')),'before');
 const closed=new Promise(done=>orphan.once('close',done));orphan.kill();await closed;
 const result=await transaction.recoverTransaction(f.config,{...deps,lifecycle:async()=>{}});assert.equal(result.status,'rolled-back');assert.equal(await text(join(f.data,'database')),'before');
});

test('a health request that never resolves still times out and restores old data',async t=>{
 const f=await fixture(t);const result=await transaction.applyTransaction(f.config,{...f.deps,health:async()=>new Promise(()=>{})});assert.equal(result.status,'rolled-back');assert.equal(await text(join(f.data,'database')),'before');
});

test('stage validation runs again after backup and rejects a changed target before swapping',async t=>{
 const f=await fixture(t);let validations=0;
 const result=await transaction.applyTransaction(f.config,{...f.deps,validateStages:async()=>{validations++;assert.equal(await text(join(f.config.stageApp,'version')),'new','stage changed');},lifecycle:async action=>{if(action==='stop')await writeFile(join(f.config.stageApp,'version'),'changed');}});
 assert.equal(result.status,'rolled-back');assert.match(result.error,/stage changed/);assert.equal(validations,2);assert.equal(await text(join(f.config.appPath,'version')),'old');assert.equal(await text(join(f.root,'dist/version')),'old');assert.equal(await text(join(f.config.transactionDir,'data-backup/database')),'before');
});

test('preflight validates configuration without waiting, locking, writing or starting services',async t=>{
 assert.equal(typeof transaction.validateTransactionConfig,'function');const f=await fixture(t),binary=join(f.config.transactionDir,'swap');
 const compiled=spawnSync('cc',['-O2',fileURLToPath(new URL('../updates/swap.c',import.meta.url)),'-o',binary],{encoding:'utf8'});assert.equal(compiled.status,0,compiled.stderr);
 // Compiler output inherits the caller umask; the updater requires a private helper.
 await chmod(binary,0o700);
 const result=await transaction.validateTransactionConfig({...f.config,swapBinary:binary,parentPid:process.pid,parentWaitMs:0});assert.equal(result.root,f.root);assert.equal(result.node,await realpath(process.execPath));
 for(const path of [join(f.config.transactionDir,'journal.json'),join(f.config.transactionDir,'worker.lock'),join(f.root,'calls')])await assert.rejects(text(path),/ENOENT/);
});

test('recovery before the first journal safely cancels without stopping the backend',async t=>{
 const f=await fixture(t);const result=await transaction.recoverTransaction(f.config,f.deps);assert.equal(result.status,'rolled-back');assert.equal(result.notStarted,true);
 await assert.rejects(text(join(f.root,'calls')),/ENOENT/);assert.equal(await text(join(f.config.appPath,'version')),'old');
 assert.equal((await transaction.recoverTransaction(f.config,f.deps)).status,'rolled-back');await assert.rejects(transaction.applyTransaction(f.config,f.deps),/already exists/);
});

test('missing journal with backup evidence is preserved for manual recovery',async t=>{
 const f=await fixture(t);await mkdir(join(f.config.transactionDir,'data-backup'));await writeFile(join(f.config.transactionDir,'data-backup/evidence'),'keep');
 await assert.rejects(transaction.recoverTransaction(f.config,f.deps),/journal|evidence|manual/);assert.equal(await text(join(f.config.transactionDir,'data-backup/evidence')),'keep');await assert.rejects(text(join(f.root,'calls')),/ENOENT/);
});
test('business quarantine remains active through failed shell validation and data rollback',async t=>{
 const f=await fixture(t),gate=join(f.root,'.local/development Updates/active.json');
 const deps={...f.deps,enterQuarantine:(config,journal)=>transaction.enterQuarantine(config,journal,{updateStatus:async()=>({owned:true,projectRoot:f.root,csrfToken:'fixture'}),drain:async()=>({busy:false})}),
  leaveQuarantine:async(config,journal)=>{assert.equal(await text(join(f.data,'database')),'before');await transaction.leaveQuarantine(config,journal);},
  validateShell:async()=>{assert.equal(JSON.parse(await text(gate)).phase,'validating');throw Error('updated shell failed');}};
 const result=await transaction.applyTransaction(f.config,deps);assert.equal(result.status,'rolled-back');assert.match(result.error,/shell failed/);
 await assert.rejects(text(gate),/ENOENT/);assert.equal(await text(join(f.config.appPath,'version')),'old');
});
test('busy work cancels an update before stopping and releases only its own quarantine',async t=>{
 const f=await fixture(t),gate=join(f.root,'.local/development Updates/active.json');
 const result=await transaction.applyTransaction(f.config,{...f.deps,enterQuarantine:(config,journal)=>transaction.enterQuarantine(config,journal,{updateStatus:async()=>({owned:true,projectRoot:f.root,csrfToken:'fixture'}),drain:async()=>({busy:true})}),leaveQuarantine:transaction.leaveQuarantine});
 assert.equal(result.status,'rolled-back');await assert.rejects(text(join(f.root,'calls')),/ENOENT/);await assert.rejects(text(gate),/ENOENT/);
});
async function runtimeFixture(t,mode='runtime'){
 const f=await fixture(t),runtimePath=join(f.root,'.local/desktop-runtime/current');await mkdir(join(f.root,'.local/desktop-runtime'),{mode:0o700});await mkdir(runtimePath,{mode:0o700});await writeFile(join(runtimePath,'version'),'old');
 f.config={...f.config,mode,runtimePath,immutableHash:'a'.repeat(40)};return f;
}
test('full runtime update exchanges modules and dist while leaving the signed App untouched',async t=>{
 const f=await runtimeFixture(t);const result=await transaction.applyTransaction(f.config,f.deps);assert.equal(result.status,'committed',result.error);
 assert.equal(await text(join(f.config.appPath,'version')),'old');assert.equal(await text(join(f.config.runtimePath,'version')),'new');assert.equal(await text(join(f.root,'dist/version')),'new');
 assert.equal((await transaction.recoverTransaction(f.config,f.deps)).status,'committed');
});
test('shell-only update keeps active backend, backend data and dist untouched',async t=>{
 const f=await runtimeFixture(t,'runtime-only');f.deps.enterQuarantine=async()=>{throw Error('backend busy');};
 const result=await transaction.applyTransaction(f.config,f.deps);assert.equal(result.status,'committed',result.error);
 assert.equal(await text(join(f.config.appPath,'version')),'old');assert.equal(await text(join(f.config.runtimePath,'version')),'new');assert.equal(await text(join(f.root,'dist/version')),'old');assert.equal(await text(join(f.data,'database')),'before');
 await assert.rejects(text(join(f.root,'calls')),/ENOENT/);
});
test('failed shell-only startup rolls back modules without restoring or restarting backend data',async t=>{
 const f=await runtimeFixture(t,'runtime-only');f.deps.validateShell=async()=>{throw Error('module startup failed');};
 const result=await transaction.applyTransaction(f.config,f.deps);assert.equal(result.status,'rolled-back');assert.equal(await text(join(f.config.runtimePath,'version')),'old');assert.equal(await text(join(f.config.appPath,'version')),'old');assert.equal(await text(join(f.data,'database')),'before');await assert.rejects(text(join(f.root,'calls')),/ENOENT/);
});
test('runtime recovery identifies a completed module exchange after a crash, retaining the immutable App',async t=>{
 const f=await runtimeFixture(t);await crashApply(f,1);assert.equal(await text(join(f.config.appPath,'version')),'old');assert.equal(await text(join(f.config.runtimePath,'version')),'new');
 const result=await transaction.recoverTransaction(f.config,f.deps);assert.equal(result.status,'rolled-back');assert.equal(await text(join(f.config.runtimePath,'version')),'old');assert.equal(await text(join(f.config.appPath,'version')),'old');
});
test('runtime mode rejects a different slot or unsigned shell identity before stopping any service',async t=>{
 const f=await runtimeFixture(t);
 for(const config of [{...f.config,runtimePath:f.config.stageApp},{...f.config,immutableHash:'invalid'},{...f.config,mode:'other'}])await assert.rejects(transaction.applyTransaction(config,f.deps),/runtime|identity|mode/i);
 await assert.rejects(text(join(f.root,'calls')),/ENOENT/);
});
