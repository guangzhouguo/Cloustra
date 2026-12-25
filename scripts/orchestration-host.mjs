/** Trusted local host lifecycle. Never exposed over HTTP or to model tools.
 * Switching requires a stopped, exclusively locked data directory; rollback
 * switches application bytes only and NEVER replaces current task data. */
import {DatabaseSync} from 'node:sqlite';
import {createHash,randomUUID} from 'node:crypto';
import {spawn,spawnSync,execFileSync} from 'node:child_process';
import {createServer} from 'node:net';
import {constants,existsSync,lstatSync,realpathSync,mkdirSync,readFileSync,writeFileSync,readdirSync,openSync,closeSync,fsyncSync,renameSync,chmodSync,symlinkSync,copyFileSync} from 'node:fs';
import {join,resolve,dirname,isAbsolute,relative} from 'node:path';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {scanManagedData} from './lib/orchestration-host-scan.mjs';
export {scanManagedData};
import {planManagedRelease} from './lib/orchestration-release-plan.mjs';
import {assertManagedIdentity} from './lib/orchestration-release-identity.mjs';
const idPattern=/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const fail=code=>{throw Object.assign(Error(code),{code});};
const ensure=(v,c)=>{if(!v)fail(c);};
const hash=v=>createHash('sha256').update(typeof v==='string'||Buffer.isBuffer(v)?v:JSON.stringify(v)).digest('hex');
function safe(path){ensure(isAbsolute(path)&&resolve(path)===path,'HOST_PATH_INVALID');for(let p=path;;p=dirname(p)){try{ensure(!lstatSync(p).isSymbolicLink(),'HOST_PATH_SYMLINK');}catch(e){if(e.code!=='ENOENT')throw e;}if(dirname(p)===p)break;}return path;}
function privateDir(path,create=false){safe(path);if(create)mkdirSync(path,{recursive:true,mode:0o700});const s=lstatSync(path);ensure(s.isDirectory()&&s.uid===process.getuid()&&!(s.mode&0o077),'HOST_STORAGE_UNSAFE');}
function read(path){safe(path);const s=lstatSync(path);ensure(s.isFile()&&s.nlink===1&&s.uid===process.getuid()&&!(s.mode&0o077)&&s.size<=8*1024*1024,'HOST_STORAGE_UNSAFE');return JSON.parse(readFileSync(path,'utf8'));}
function atomic(path,value){safe(path);const temp=path+'.'+randomUUID()+'.tmp',fd=openSync(temp,'wx',0o600);try{writeFileSync(fd,JSON.stringify(value,null,2)+'\n');fsyncSync(fd);}finally{closeSync(fd);}renameSync(temp,path);const parent=openSync(dirname(path),constants.O_RDONLY);try{fsyncSync(parent);}finally{closeSync(parent);}}
function lock(path){safe(path);if(existsSync(path)){const s=lstatSync(path);ensure(s.isFile()&&s.nlink===1&&s.uid===process.getuid()&&!(s.mode&0o077),'HOST_STORAGE_UNSAFE');}const db=new DatabaseSync(path);chmodSync(path,0o600);try{db.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE');}catch{db.close();fail('HOST_BUSY');}return ()=>db.close();}
function walk(root,visit,{skip=[]}={}){for(const entry of readdirSync(root,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name,'en'))){if(skip.includes(entry.name))continue;const p=join(root,entry.name);ensure(!entry.isSymbolicLink(),'HOST_PATH_SYMLINK');if(entry.isDirectory())walk(p,visit,{skip});else{ensure(entry.isFile()&&lstatSync(p).nlink===1,'HOST_FILE_UNSAFE');visit(p);}}}
function inventory(root,skip=[]){const files={};walk(root,p=>{files[relative(root,p)]=hash(readFileSync(p));},{skip});return files;}
function copyTree(source,target,filter=()=>true){mkdirSync(target,{recursive:true,mode:0o700});walk(source,p=>{const rel=relative(source,p);if(!filter(rel))return;const to=join(target,rel);mkdirSync(dirname(to),{recursive:true,mode:0o700});copyFileSync(p,to);chmodSync(to,lstatSync(p).mode&0o100?0o700:0o600);});}
// Dependencies remain a local reference, but every byte and symlink target is
// bound. Refuse startup/switch after drift; never silently use new dependencies.
export function dependencyFingerprint(root,{legacy=false}={}){
 const rows={},seen=new Set();function visit(path){const canonical=realpathSync(path);if(seen.has(canonical)){if(!legacy&&canonical!==path)rows['link:'+path]=canonical;return;}seen.add(canonical);const stat=lstatSync(canonical);
  if(stat.isDirectory()){for(const name of readdirSync(canonical).sort())if(!(canonical===realpathSync(root)&&['.vite','.vite-temp','.cache'].includes(name)))visit(join(canonical,name));}
  else if(stat.isFile())rows[canonical]=hash(readFileSync(canonical));else fail('HOST_DEPENDENCY_UNSAFE');
  if(canonical!==path)rows['link:'+path]=canonical;
 }visit(root);return hash(rows);
}
function pendingSwitches(control){return readdirSync(join(control,'operations')).filter(n=>n.endsWith('.json')).map(n=>read(join(control,'operations',n))).filter(v=>v.kind==='switch'&&v.state==='prepared');}
function runtimeFingerprint(app,{codeComparisonUi=false}={}){const hostRuntime=inventory(join(app,'dist/server'),['orchestration']);for(const [path,digest] of Object.entries(inventory(join(app,'scripts'))))if(!path.startsWith('orchestration-')&&!path.startsWith('lib/orchestration-'))hostRuntime['scripts/'+path]=digest;hostRuntime['package-lock.json']=hash(readFileSync(join(app,'package-lock.json')));// This pure shared module is consumed only by the code-task browser UI. Full release seals still cover it.
 if(codeComparisonUi)delete hostRuntime['shared/economics-comparison.js'];
 delete hostRuntime['release-info.json'];delete hostRuntime['build-info.json'];delete hostRuntime['release-files.json'];return hash(hostRuntime);}
function config(control){privateDir(control);const c=read(join(control,'config.json'));ensure(c.version===1&&c.control===control&&c.dataDir===join(control,'data')&&c.model&&c.workerModel,'HOST_CONFIG_INVALID');ensure(hash(readFileSync(c.codexBin))===c.codexSha256,'HOST_CODEX_BINARY_CHANGED');ensure(process.execPath===c.nodeBin&&hash(readFileSync(process.execPath))===c.nodeSha256,'HOST_NODE_CHANGED');return c;}
function state(control){return read(join(control,'state.json'));}
function release(control,id,{verifyDependencies=true,allowLegacySource=false}={}){ensure(idPattern.test(id),'HOST_RELEASE_INVALID');const r=read(join(control,'releases',id,'manifest.json'));ensure(r.id===id&&r.app===join(control,'releases',id,'app')&&hash(inventory(r.app,['node_modules','.local']))===r.digest,'HOST_RELEASE_CHANGED');if(verifyDependencies){const legacy=r.dependencies.algorithm===undefined;ensure(r.dependencies.algorithm===2||legacy&&allowLegacySource,'HOST_DEPENDENCY_MANIFEST_UPGRADE_REQUIRED');ensure(realpathSync(join(r.app,'node_modules'))===r.dependencies.root&&dependencyFingerprint(r.dependencies.root,{legacy})===r.dependencies.digest,'HOST_DEPENDENCIES_CHANGED');}return r;}
function proc(pid){try{return {pid,command:execFileSync('/bin/ps',['-p',String(pid),'-o','command='],{encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim(),startedAt:execFileSync('/bin/ps',['-p',String(pid),'-o','lstart='],{encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim()};}catch{return null;}}
async function health(c){try{const r=await fetch(`http://127.0.0.1:${c.port}/api/health`,{signal:AbortSignal.timeout(2000)});return r.ok?await r.json():null;}catch{return null;}}
async function observed(c,r,receipt){const h=await health(c),p=proc(receipt.pid);ensure(h&&p,'HOST_NOT_RUNNING');const savedPid=Number(readFileSync(join(c.dataDir,'server.pid'),'utf8'));ensure(savedPid===p.pid,'HOST_PID_CHANGED');return {...p,instanceId:h.instanceId,dataDir:c.dataDir,root:r.app,port:c.port};}
function offline(c){const release=lock(join(c.dataDir,'instance.sqlite'));const pidPath=join(c.dataDir,'server.pid');if(existsSync(pidPath)&&proc(Number(readFileSync(pidPath,'utf8')))){release();fail('HOST_MUST_BE_STOPPED');}return release;}
export function stageManagedRelease(control,source,id){
 const c=config(control);safe(source);ensure(idPattern.test(id)&&!existsSync(join(control,'releases',id)),'HOST_RELEASE_EXISTS');
 const client=JSON.parse(readFileSync(join(source,'dist/client/release-info.json'),'utf8')),server=JSON.parse(readFileSync(join(source,'dist/server/release-info.json'),'utf8'));
 ensure(client.channel==='development'&&JSON.stringify(client)===JSON.stringify(server),'HOST_BUILD_MISMATCH');
 ensure(readFileSync(join(source,'scripts/release-lib.mjs'),'utf8').includes("MAC_BUTLER_MANAGED_HOST==='1'"),'HOST_MANAGED_RUNTIME_REQUIRED');
 const compatibility=JSON.parse(readFileSync(join(source,'scripts/orchestration-host-compat.json'),'utf8'));ensure(compatibility.version===1&&compatibility.hostFamily==='mac-butler-managed-v1','HOST_COMPATIBILITY_INVALID');
 planManagedRelease({action:'upgrade',currentId:id,targetId:id,active:0,unknown:0,observed:[],supported:compatibility.supported});
 const app=join(control,'releases',id,'app');privateDir(dirname(app),true);copyTree(join(source,'dist'),join(app,'dist'));copyTree(join(source,'scripts'),join(app,'scripts'),p=>!p.split('/').includes('__pycache__')&&!p.endsWith('.pyc'));
 for(const f of ['package.json','package-lock.json']){copyFileSync(join(source,f),join(app,f));chmodSync(join(app,f),0o600);}symlinkSync(realpathSync(join(source,'node_modules')),join(app,'node_modules'),'dir');

 const r={version:1,id,app,source,build:server,compatibility,hostRuntimeDigest:runtimeFingerprint(app),dependencies:{algorithm:2,root:realpathSync(join(source,'node_modules')),digest:dependencyFingerprint(realpathSync(join(source,'node_modules')))},digest:hash(inventory(app,['node_modules','.local'])),createdAt:Date.now()};atomic(join(control,'releases',id,'manifest.json'),r);return {id,build:r.build.buildId,digest:r.digest};
}
export async function initManagedHost({control,root,port,codexBin,credentialFile,enabled=false,model='gpt-6.1-sol',workerModel='deepseek-flash'}){
 safe(control);safe(root);safe(codexBin);safe(credentialFile);ensure(!existsSync(control)&&Number.isInteger(port)&&port>=1024&&port<=65535&&![4317,4318,4327,4337].includes(port),'HOST_INIT_INVALID');
 privateDir(control,true);privateDir(join(control,'data'),true);privateDir(join(control,'operations'),true);privateDir(join(control,'checkpoints'),true);
 atomic(join(control,'config.json'),{version:1,control,dataDir:join(control,'data'),port,codexBin,codexSha256:hash(readFileSync(codexBin)),nodeBin:process.execPath,nodeSha256:hash(readFileSync(process.execPath)),credentialFile,model,workerModel,enabled});
 const first=stageManagedRelease(control,root,'initial');atomic(join(control,'state.json'),{version:1,current:'initial',previous:null});return first;
}
export async function startManagedHost(control,{afterLaunch}={}){
 ensure(!pendingSwitches(control).length,'HOST_SWITCH_RECOVERY_REQUIRED');
 const c=config(control),s=state(control),r=release(control,s.current);ensure(!await health(c),'HOST_PORT_OCCUPIED');
 const unlock=offline(c);try{const scan=scanManagedData(c.dataDir);ensure(!scan.economicsVersion||r.compatibility.economicsVersion===scan.economicsVersion,'HOST_ECONOMICS_UNSUPPORTED');ensure(!scan.receiptProjectionVersion||r.compatibility.receiptProjectionVersion===scan.receiptProjectionVersion,'HOST_RECEIPT_PROJECTION_UNSUPPORTED');ensure(!scan.contractPlanningVersion||r.compatibility.contractPlanningVersion===scan.contractPlanningVersion,'HOST_CONTRACT_PLANNING_UNSUPPORTED');ensure(!scan.workflowMemoryVersion||r.compatibility.workflowMemoryVersion===scan.workflowMemoryVersion,'HOST_WORKFLOW_MEMORY_UNSUPPORTED');planManagedRelease({action:'upgrade',currentId:s.current,targetId:s.current,active:scan.active,unknown:0,observed:scan.observed,supported:r.compatibility.supported});}finally{unlock();}
 const probe=createServer();await new Promise((yes,no)=>{probe.once('error',no);probe.listen(c.port,'127.0.0.1',yes)});await new Promise(yes=>probe.close(yes));
 const env={...process.env,MAC_BUTLER_MANAGED_HOST:'1',BUTLER_DEV_DATA_DIR:c.dataDir,BUTLER_DEV_PORT:String(c.port)};
 for(const k of ['MAC_BUTLER_ORCHESTRATION_ENABLED','MAC_BUTLER_CODE_TASKS_ENABLED','MAC_BUTLER_CODE_PROFILES','MAC_BUTLER_CODE_CREDENTIAL_FILE','MAC_BUTLER_CODE_WORKER_MODEL'])delete env[k];
 if(c.enabled)Object.assign(env,{MAC_BUTLER_ORCHESTRATION_ENABLED:'1',MAC_BUTLER_CODE_TASKS_ENABLED:'1',MAC_BUTLER_ORCHESTRATION_CODEX:c.codexBin,MAC_BUTLER_CODE_MODEL:c.model,MAC_BUTLER_CODE_WORKER_MODEL:c.workerModel,MAC_BUTLER_CODE_CREDENTIAL_FILE:c.credentialFile});
 const operation=randomUUID(),log=join(control,'operations',operation+'.log'),fd=openSync(log,'wx',0o600);
 const child=spawn(process.execPath,[join(r.app,'scripts/run-channel.mjs'),'start'],{cwd:r.app,env,detached:true,stdio:['ignore',fd,fd]});closeSync(fd);child.unref();
 const launch={kind:'start',state:'launched',launcher:proc(child.pid),release:s.current,at:Date.now()};ensure(launch.launcher,'HOST_START_FAILED');atomic(join(control,'operations',operation+'.json'),launch);afterLaunch?.(operation);
 try{
 const deadline=Date.now()+45000;
 while(Date.now()<deadline){
  ensure(child.exitCode===null&&child.signalCode===null,'HOST_START_FAILED');const h=await health(c);
  if(h&&existsSync(join(c.dataDir,'server.pid'))){
   const receipt=await completeLaunch(control,c,r,launch,operation);return {url:`http://127.0.0.1:${c.port}`,release:s.current,receipt};
  }await delay(300);
 }
 fail('HOST_START_TIMEOUT');
 }catch(e){const live=proc(child.pid);if(live&&live.startedAt===launch.launcher.startedAt&&live.command===launch.launcher.command)child.kill('SIGTERM');throw e;}
}

async function completeLaunch(control,c,r,launch,operation){
 const launcher=proc(launch.launcher.pid);ensure(launcher&&launcher.startedAt===launch.launcher.startedAt&&launcher.command===launch.launcher.command,'HOST_LAUNCH_IDENTITY_CHANGED');
 const h=await health(c);ensure(h&&h.clientBuild===r.build.buildId,'HOST_LAUNCH_IDENTITY_CHANGED');
 const pid=Number(readFileSync(join(c.dataDir,'server.pid'),'utf8')),p=proc(pid),parent=execFileSync('/bin/ps',['-p',String(pid),'-o','ppid='],{encoding:'utf8'}).trim();
 ensure(p&&Number(parent)===launch.launcher.pid&&p.command===`${process.execPath} ${join(r.app,'dist/server/server/index.js')}`,'HOST_LAUNCH_IDENTITY_CHANGED');
 const receipt={...p,instanceId:h.instanceId,dataDir:c.dataDir,root:r.app,port:c.port};assertManagedIdentity(receipt,receipt);
 atomic(join(control,'process.json'),receipt);atomic(join(control,'operations',operation+'.json'),{...launch,state:'ready',receipt,recoveredAt:Date.now()});return receipt;
}
export async function recoverManagedHost(control){
 const c=config(control),s=state(control),r=release(control,s.current),out=[];
 for(const name of readdirSync(join(control,'operations')).sort()){
  if(!name.endsWith('.json'))continue;const path=join(control,'operations',name),v=read(path);if(v.kind!=='start'||v.state!=='launched')continue;
  if(!proc(v.launcher.pid)){atomic(path,{...v,state:'exited'});out.push({operation:name.slice(0,-5),state:'exited'});continue;}
  ensure(v.release===s.current,'HOST_LAUNCH_IDENTITY_CHANGED');await completeLaunch(control,c,r,v,name.slice(0,-5));out.push({operation:name.slice(0,-5),state:'ready'});
 }
 if(pendingSwitches(control).length)out.push(...recoverManagedSwitches(control));return out;
}
export async function stopManagedHost(control){
 const c=config(control),s=state(control),r=release(control,s.current,{verifyDependencies:false}),receipt=read(join(control,'process.json'));
 assertManagedIdentity(receipt,await observed(c,r,receipt));const scan=scanManagedData(c.dataDir);ensure(!scan.active&&!scan.unknown,'HOST_WORK_UNSETTLED');
 process.kill(receipt.pid,'SIGTERM');const deadline=Date.now()+30000;while(proc(receipt.pid)){ensure(Date.now()<deadline,'HOST_STOP_TIMEOUT');await delay(200);}
 atomic(join(control,'operations',randomUUID()+'.json'),{kind:'stop',receipt,at:Date.now()});return {stopped:true,pid:receipt.pid};
}
function checkpointLocked(control,c){
 const scan=scanManagedData(c.dataDir);ensure(!scan.active&&!scan.unknown,'HOST_WORK_UNSETTLED');
 const id=randomUUID(),dir=join(control,'checkpoints',id);privateDir(dir,true);
 // Exclusively locked, stopped host: SQLite VACUUM INTO produces consistent,
 // standalone files even if a prior crash left WAL sidecars.
 copyTree(c.dataDir,join(dir,'data'),p=>!/(?:^|\/)instance\.sqlite(?:-.*)?$/.test(p)&&!p.endsWith('server.pid')&&!/\.sqlite(?:-(?:wal|shm|journal))?$/.test(p));
 walk(c.dataDir,p=>{if(!p.endsWith('.sqlite')||p.endsWith('/instance.sqlite'))return;const dest=join(dir,'data',relative(c.dataDir,p));mkdirSync(dirname(dest),{recursive:true,mode:0o700});const db=new DatabaseSync(p,{readOnly:true});try{db.exec(`VACUUM INTO '${dest.replaceAll("'","''")}'`);}finally{db.close();}chmodSync(dest,0o600);const check=new DatabaseSync(dest,{readOnly:true});try{ensure(check.prepare('PRAGMA integrity_check').get().integrity_check==='ok','HOST_CHECKPOINT_CORRUPT');}finally{check.close();}});
 const manifest={version:1,id,createdAt:Date.now(),release:state(control).current,scan,files:inventory(join(dir,'data'))};atomic(join(dir,'manifest.json'),manifest);ensure(hash(inventory(join(dir,'data')))===hash(manifest.files),'HOST_CHECKPOINT_CORRUPT');return {id,files:Object.keys(manifest.files).length,databases:scan.databases.length};
}
export function checkpointManagedHost(control){const c=config(control),unlock=offline(c);try{return checkpointLocked(control,c);}finally{unlock();}}
export function switchManagedRelease(control,target,action,{afterState}={}){
 ensure(!pendingSwitches(control).length,'HOST_SWITCH_RECOVERY_REQUIRED');
 const c=config(control),unlock=offline(c);try{
  const s=state(control),r=release(control,target),scan=scanManagedData(c.dataDir);
  ensure(!scan.economicsVersion||r.compatibility.economicsVersion===scan.economicsVersion,'HOST_ECONOMICS_UNSUPPORTED');ensure(!scan.receiptProjectionVersion||r.compatibility.receiptProjectionVersion===scan.receiptProjectionVersion,'HOST_RECEIPT_PROJECTION_UNSUPPORTED');ensure(!scan.contractPlanningVersion||r.compatibility.contractPlanningVersion===scan.contractPlanningVersion,'HOST_CONTRACT_PLANNING_UNSUPPORTED');ensure(!scan.workflowMemoryVersion||r.compatibility.workflowMemoryVersion===scan.workflowMemoryVersion,'HOST_WORKFLOW_MEMORY_UNSUPPORTED');
  const current=release(control,s.current,{allowLegacySource:true});const codeComparisonUi=r.compatibility.economicsVersion===1&&current.compatibility.economicsVersion===1;ensure(runtimeFingerprint(r.app,{codeComparisonUi})===runtimeFingerprint(current.app,{codeComparisonUi}),'HOST_RUNTIME_INCOMPATIBLE');ensure(dependencyFingerprint(r.dependencies.root)===dependencyFingerprint(current.dependencies.root),'HOST_RUNTIME_INCOMPATIBLE');
  const plan=planManagedRelease({action,currentId:s.current,targetId:target,active:scan.active,unknown:scan.unknown,observed:scan.observed,supported:r.compatibility.supported});if(plan.action==='none')return plan;
  const checkpoint=checkpointLocked(control,c),operation=randomUUID(),intent={kind:'switch',state:'prepared',plan,checkpoint,fromState:s,at:Date.now()};atomic(join(control,'operations',operation+'.json'),intent);
  atomic(join(control,'state.json'),{version:1,current:target,previous:s.current,lastOperation:operation});afterState?.(operation);atomic(join(control,'operations',operation+'.json'),{...intent,state:'committed'});
  return {operation,...plan,checkpoint};
 }finally{unlock();}
}
/** Resolve an interrupted pointer commit by inspecting durable state, never replaying it. */
export function recoverManagedSwitches(control){
 const c=config(control),unlock=offline(c);try{
  const s=state(control),out=[];
  for(const name of readdirSync(join(control,'operations')).sort()){
   if(!name.endsWith('.json'))continue;const path=join(control,'operations',name),v=read(path);
   if(v.kind!=='switch'||v.state!=='prepared')continue;
   const committed=s.lastOperation===name.slice(0,-5)&&s.current===v.plan.to&&s.previous===v.plan.from;
   const aborted=JSON.stringify(s)===JSON.stringify(v.fromState);
   ensure(committed||aborted,'HOST_SWITCH_CONFLICT');release(control,s.current);
   atomic(path,{...v,state:committed?'committed':'aborted',recoveredAt:Date.now()});out.push({operation:name.slice(0,-5),state:committed?'committed':'aborted'});
  }return out;
 }finally{unlock();}
}
export async function statusManagedHost(control){const c=config(control),s=state(control),h=await health(c);let ownership='stopped';const pidPath=join(c.dataDir,'server.pid');if(existsSync(pidPath)&&proc(Number(readFileSync(pidPath,'utf8'))))ownership='unhealthy';if(h){ownership='unknown';try{assertManagedIdentity(read(join(control,'process.json')),await observed(c,release(control,s.current,{verifyDependencies:false}),read(join(control,'process.json'))));ownership='owned';}catch{}}
 return {current:s.current,previous:s.previous,port:c.port,dataDir:c.dataDir,enabled:c.enabled,ownership,health:h,scan:scanManagedData(c.dataDir)};}
export function registerManagedProfiles(control,profiles,requestId){
 const c=config(control),r=release(control,state(control).current);ensure(c.enabled,'HOST_FEATURE_DISABLED');
 // Existing catalog is append-only; use compiled modules, not a second implementation.
 return import(pathToFileURL(join(r.app,'dist/server/server/orchestration/code-product.js')).href).then(async ({readCodeProfiles})=>{const {CodeCatalog}=await import(pathToFileURL(join(r.app,'dist/server/server/orchestration/code-catalog.js')).href);const catalog=new CodeCatalog(join(c.dataDir,'code-tasks'));try{const receipt=catalog.register(readCodeProfiles(resolve(profiles)),requestId);atomic(join(control,'operations','register-'+requestId+'.json'),{kind:'register',receipt});return receipt;}finally{catalog.close();}});
}
async function main(){
 const [action,...a]=process.argv.slice(2),o={};for(let i=0;i<a.length;i++){const k=a[i];ensure(k.startsWith('--')&&!Object.hasOwn(o,k),'HOST_ARGUMENTS_INVALID');if(k==='--enable')o[k]=true;else{ensure(a[i+1]&&!a[i+1].startsWith('--'),'HOST_ARGUMENTS_INVALID');o[k]=a[++i];}}
 const allowed={init:['--control','--root','--port','--codex','--credential-file','--enable'],stage:['--control','--root','--release'],register:['--control','--profiles','--request-id'],upgrade:['--control','--release'],rollback:['--control','--release'],status:['--control'],start:['--control'],stop:['--control'],checkpoint:['--control'],recover:['--control']};
 ensure(allowed[action]&&Object.keys(o).every(k=>allowed[action].includes(k)),'HOST_ARGUMENTS_INVALID');
 const control=resolve(o['--control']??'');ensure(o['--control'],'HOST_CONTROL_REQUIRED');
 if(action==='init')return initManagedHost({control,root:resolve(o['--root']),port:Number(o['--port']),codexBin:resolve(o['--codex']),credentialFile:resolve(o['--credential-file']),enabled:o['--enable']===true});
 if(action==='status')return statusManagedHost(control);
 privateDir(control);const unlock=lock(join(control,'manager.sqlite'));try{
  if(action==='start')return await startManagedHost(control);if(action==='stop')return await stopManagedHost(control);
  if(action==='stage')return stageManagedRelease(control,resolve(o['--root']),o['--release']);
  if(action==='recover')return await recoverManagedHost(control);
  if(action==='checkpoint')return checkpointManagedHost(control);
  if(action==='upgrade'||action==='rollback')return switchManagedRelease(control,o['--release'],action);
  if(action==='register')return await registerManagedProfiles(control,o['--profiles'],o['--request-id']);
  fail('HOST_ACTION_INVALID');
 }finally{unlock();}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))main().then(v=>console.log(JSON.stringify(v))).catch(e=>{console.error(e.code??'HOST_OPERATION_FAILED');process.exitCode=1;});
