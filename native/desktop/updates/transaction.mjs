import {execFile,spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {createHash,randomUUID} from 'node:crypto';
import {constants,chmod,lchmod,cp,lstat,mkdir,open,readdir,readFile,readlink,realpath,rename,unlink} from './raw-fs.mjs';
import {get} from 'node:http';
import {basename,dirname,isAbsolute,join,relative,resolve,sep} from 'node:path';

const uid=()=>process.getuid();
const execute=promisify(execFile);
const inside=(parent,child)=>child!==parent&&!relative(parent,child).startsWith(`..${sep}`)&&relative(parent,child)!=='..'&&!isAbsolute(relative(parent,child));
const overlaps=(a,b)=>a===b||inside(a,b)||inside(b,a);
const delay=ms=>new Promise(done=>setTimeout(done,ms));
const alive=pid=>{try{process.kill(pid,0);return true;}catch(error){return error.code!=='ESRCH';}};
const identity=info=>({dev:String(info.dev),ino:String(info.ino)});
const equal=(a,b)=>a?.dev===b?.dev&&a?.ino===b?.ino;
const applicationTarget=config=>config.mode?config.runtimePath:config.appPath;
const exists=async path=>{try{await lstat(path);return true;}catch(error){if(error.code==='ENOENT')return false;throw error;}};
async function directoryIdentity(path){return identity(await checkedPath(path,'directory'));}

// Resolve no symlink in mutable paths. Node may itself be a Homebrew symlink;
// its real executable must live outside every directory this transaction swaps.
async function checkedPath(path,type,{privatePath=false,systemOwned=false}={}){
 if(typeof path!=='string'||!isAbsolute(path)||resolve(path)!==path)throw Error('Update path must be canonical and absolute');
 const components=path.split(sep).filter(Boolean);let current=sep;
 for(const component of components){current=join(current,component);const info=await lstat(current);if(info.isSymbolicLink())throw Error(`Unsafe symlink path: ${current}`);}
 const info=await lstat(path);
 if(type==='directory'?!info.isDirectory():!info.isFile())throw Error(`Expected ordinary ${type} path: ${path}`);
 if(info.uid!==uid()&&!(systemOwned&&info.uid===0))throw Error(`Update path is not owned by this user: ${path}`);
 if(info.mode&(privatePath?0o077:0o022))throw Error(`Update path permissions must be ${privatePath?'private':'not writable by others'}: ${path}`);
 if(type==='file'&&info.nlink!==1)throw Error(`Unsafe hard-linked file path: ${path}`);
 return info;
}
function bounded(value,fallback,label){if(value===undefined)return fallback;if(!Number.isInteger(value)||value<0||value>30000)throw Error(`${label} must be 0–30000 ms`);return value;}
async function configuration(input,deps){
 if(!input||typeof input!=='object')throw Error('Missing update configuration');
 const config={};for(const key of ['transactionDir','appPath','root','stageApp','stageDist']){config[key]=input[key];await checkedPath(config[key],'directory',{privatePath:key==='transactionDir'});}
 if(input.mode!==undefined){
  if(!['runtime','runtime-only'].includes(input.mode))throw Error('Invalid runtime update mode');
  config.mode=input.mode;config.runtimePath=input.runtimePath;
  if(config.runtimePath!==join(config.root,'.local/desktop-runtime/current'))throw Error('Invalid runtime slot path');
  await checkedPath(dirname(config.runtimePath),'directory',{privatePath:true});await checkedPath(config.runtimePath,'directory',{privatePath:true});
  if(!/^[a-f0-9]{40,64}$/.test(input.immutableHash??''))throw Error('Invalid immutable shell identity');config.immutableHash=input.immutableHash;
  for(const path of [config.appPath,config.transactionDir,join(config.root,'dist'),join(config.root,'.local/development')])if(overlaps(path,config.runtimePath))throw Error('Runtime slot overlaps immutable application or update data');
 }
 config.dist=join(config.root,'dist');config.data=join(config.root,'.local/development');
 const localApp=inside(join(config.root,'.local'),config.appPath)&&!overlaps(config.appPath,config.data);
 if((overlaps(config.root,config.appPath)&&!localApp)||overlaps(config.root,config.transactionDir)||overlaps(config.appPath,config.transactionDir))throw Error('Update paths must not overlap runtime data or source directories');
 if(!inside(config.transactionDir,config.stageApp)||!inside(config.transactionDir,config.stageDist)||overlaps(config.stageApp,config.stageDist))throw Error('Stage paths must be separate directories contained inside transactionDir');
 for(const reserved of ['data-backup','data-backup.partial','failed-data','restore.partial','journal.json','worker.lock'])for(const staged of [config.stageApp,config.stageDist])if(overlaps(join(config.transactionDir,reserved),staged))throw Error('Stage path overlaps a reserved transaction path');
 if(typeof input.buildId!=='string'||!/^[a-zA-Z0-9._-]{1,128}$/.test(input.buildId))throw Error('Invalid update buildId');config.buildId=input.buildId;
 if(typeof input.node!=='string'||!isAbsolute(input.node))throw Error('External Node path must be absolute');config.node=await realpath(input.node);const node=await checkedPath(config.node,'file',{systemOwned:true});if(!(node.mode&0o111))throw Error('External Node is not executable');
 for(const path of [config.root,config.appPath,config.transactionDir])if(overlaps(path,config.node))throw Error('Node executable must be external to mutable update paths');
 await checkedPath(config.dist,'directory');await checkedPath(config.data,'directory');await checkedPath(join(config.root,'scripts/lifecycle.mjs'),'file');
 const device=(await lstat(config.transactionDir)).dev;for(const path of [config.appPath,config.dist,config.data,config.stageApp,config.stageDist,...(config.mode?[config.runtimePath]:[])])if((await lstat(path)).dev!==device)throw Error('Atomic update paths must share one filesystem');
 if(!deps.withLock||!deps.swap){if(typeof input.swapBinary!=='string'||!isAbsolute(input.swapBinary))throw Error('An external atomic swapBinary is required');config.swapBinary=input.swapBinary;await checkedPath(config.swapBinary,'file');if(!((await lstat(config.swapBinary)).mode&0o111))throw Error('Atomic swapBinary is not executable');if(overlaps(config.appPath,config.swapBinary)||overlaps(config.root,config.swapBinary)||inside(config.stageApp,config.swapBinary)||inside(config.stageDist,config.swapBinary))throw Error('Atomic swapBinary must remain outside swapped trees');}
 if(input.parentPid!==undefined&&(!Number.isSafeInteger(input.parentPid)||input.parentPid<2))throw Error('Invalid parent process ID');
 config.parentPid=input.parentPid;config.parentWaitMs=bounded(input.parentWaitMs,30000,'parentWaitMs');config.healthTimeoutMs=bounded(input.healthTimeoutMs,30000,'healthTimeoutMs');
 return config;
}
async function waitForParent(config){if(!config.parentPid)return;const until=Date.now()+config.parentWaitMs;while(alive(config.parentPid)){if(Date.now()>=until)throw Error('Original application parent is still running; update aborted safely');await delay(Math.min(100,Math.max(1,until-Date.now())));}}
async function syncDirectory(path){const handle=await open(path,constants.O_RDONLY);try{await handle.sync();}finally{await handle.close();}}
async function atomicJSON(path,value){const temp=`${path}.tmp-${randomUUID()}`;const handle=await open(temp,'wx',0o600);try{await handle.writeFile(JSON.stringify(value,null,2)+'\n');await handle.sync();}finally{await handle.close();}await rename(temp,path);await syncDirectory(dirname(path));}
async function privateJSON(path){await checkedPath(path,'file',{privatePath:true});return JSON.parse(await readFile(path,'utf8'));}
const quarantineDirectory=config=>join(dirname(config.data),basename(config.data)+' Updates');
async function localUpdateRequest(path,token){
 const response=await fetch('http://127.0.0.1:4327/api/desktop-updates/'+path,{method:token?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(5000),...(token?{headers:{Origin:'http://127.0.0.1:4327','X-Butler-Token':token,'Content-Type':'application/json'},body:'{}'}:{})});
 if(!response.ok)throw Error('Cannot verify local backend before update');return response.json();
}
export async function enterQuarantine(config,journal,deps={}){
 const status=await(deps.updateStatus??(()=>localUpdateRequest('status')))();
 if(!status.owned||status.projectRoot!==config.root||typeof status.csrfToken!=='string')throw Error('Local backend does not belong to this update');
 const directory=quarantineDirectory(config),file=join(directory,'active.json');await mkdir(directory,{recursive:true,mode:0o700});await checkedPath(directory,'directory',{privatePath:true});await syncDirectory(dirname(directory));
 if(await exists(file)){const previous=await privateJSON(file);if(previous.id!==journal.id&&!['committed','restored','cancelled'].includes(previous.phase))throw Error('Another desktop update is still active');}
 await atomicJSON(file,{format:1,id:journal.id,kind:'cloustra-content-update',dataDir:config.data,projectRoot:config.root,directory:config.transactionDir,phase:'validating'});
 const result=await(deps.drain??(token=>localUpdateRequest('drain',token)))(status.csrfToken);
 if(result.busy!==false)throw Error('仍有未完成的操作，请完成后再安装更新。');
}
export async function leaveQuarantine(config,journal){
 if(!journal.quarantineIntent)return;const directory=quarantineDirectory(config),file=join(directory,'active.json');if(!await exists(file))return;
 const marker=await privateJSON(file);if(marker.id!==journal.id||marker.kind!=='cloustra-content-update')return;
 await unlink(file);await syncDirectory(directory);
}
const releaseQuarantine=(config,journal,deps)=>(deps.leaveQuarantine??leaveQuarantine)(config,journal);
const savedConfig=config=>Object.fromEntries(['transactionDir','appPath','root','node','stageApp','stageDist','buildId','swapBinary','mode','runtimePath','immutableHash'].filter(key=>config[key]!==undefined).map(key=>[key,config[key]]));
async function save(config,journal,phase){journal.phase=phase;journal.updatedAt=new Date().toISOString();await atomicJSON(join(config.transactionDir,'journal.json'),journal);}
async function load(config){const journal=await privateJSON(join(config.transactionDir,'journal.json'));if(journal.version!==1||JSON.stringify(journal.config)!==JSON.stringify(savedConfig(config))||!journal.original||!journal.staged)throw Error('Journal does not match the requested transaction');for(const id of [journal.original.app,journal.original.dist,journal.original.data,journal.staged.app,journal.staged.dist])if(!id||!/^\d+$/.test(id.dev)||!/^\d+$/.test(id.ino))throw Error('Invalid journal directory identity');return journal;}

async function locked(config,operation,deps){
 if(deps.withLock)return deps.withLock(config,operation);
 const path=join(config.transactionDir,'worker.lock');
 if(await exists(path))await checkedPath(path,'file',{privatePath:true});
 const child=spawn(config.swapBinary,['--lock',path],{cwd:config.root,stdio:['pipe','pipe','pipe']});
 let stderr='';child.stderr.on('data',chunk=>{stderr=(stderr+chunk).slice(-4096);});
 // The helper holds an OS lock until this worker closes its pipe or dies.
 const closed=new Promise(done=>child.once('close',done));
 await new Promise((done,fail)=>{
  child.once('error',fail);
  child.once('close',code=>{const error=Error(stderr.trim()||'Cannot acquire update worker lock');if(code===77)error.code='UPDATER_BUSY';fail(error);});
  let ready='';child.stdout.on('data',part=>{ready+=part;if(ready==='locked\n')done();});
 });
 try{return await operation();}finally{child.stdin.end();await closed;}
}

async function command(file,args,{cwd,env,timeout=30000}={}){
 return new Promise((done,fail)=>{
  const child=spawn(file,args,{cwd,env,stdio:['ignore','ignore','pipe']});let stderr='';let timedOut=false;
  child.stderr.on('data',chunk=>{stderr=(stderr+chunk.toString()).slice(-4096);});
  const timer=setTimeout(()=>{timedOut=true;child.kill('SIGTERM');},timeout);timer.unref();
  child.once('error',error=>{clearTimeout(timer);fail(error);});child.once('close',code=>{clearTimeout(timer);code===0&&!timedOut?done():fail(Error(`${timedOut?'Timed out':'Failed'} ${args.at(-1)}: ${stderr.trim()||`exit ${code}`}`));});
 });
}
async function assertStopped(config,deps){
 if(deps.assertStopped)return deps.assertStopped(config);
 const expected=`${config.node} ${join(config.dist,'server/server/index.js')}`;
 let output;
 try{output=(await execute('/bin/ps',['-axo','pid=,uid=,command='],{encoding:'utf8',timeout:5000,maxBuffer:8*1024*1024,env:{...process.env,LC_ALL:'C'}})).stdout;}catch{throw Error('Cannot verify backend process absence; preserving data');}
 for(const line of output.split('\n')){
  const match=line.match(/^\s*(\d+)\s+(\d+)\s+(.+)$/);
  if(!match||Number(match[2])!==uid()||match[3]!==expected)continue;
  const pid=Number(match[1]);let cwd;
  try{
   if(process.platform==='linux')cwd=await readlink(`/proc/${pid}/cwd`);
   else{const result=await execute('/usr/sbin/lsof',['-a','-p',String(pid),'-d','cwd','-Fn'],{encoding:'utf8',timeout:3000,maxBuffer:65536});cwd=result.stdout.split('\n').find(value=>value.startsWith('n'))?.slice(1);}
  }catch{if(!alive(pid))continue;}
  if(cwd===config.root)throw Error('Exact backend process remains and is still running; no data was restored');
  if(alive(pid))throw Error('Backend process identity is ambiguous; preserving data');
 }
}
async function lifecycle(config,action,deps){
 if(deps.lifecycle)await deps.lifecycle(action,config);
 else{
  const env={...process.env,BUTLER_NATIVE_CHANNEL:'development',MAC_BUTLER_ROOT:config.root,MAC_BUTLER_DATA_DIR:config.data,MAC_BUTLER_PORT:'4327'};delete env.NODE_OPTIONS;delete env.NODE_PATH;
  await command(config.node,[join(config.root,'scripts/lifecycle.mjs'),action],{cwd:config.root,env});
 }
 if(action==='stop')await assertStopped(config,deps);
}

async function exchange(config,a,b,deps){await checkedPath(a,'directory');await checkedPath(b,'directory');if(deps.swap)await deps.swap(a,b);else await command(config.swapBinary,[a,b],{cwd:config.root});await syncDirectory(dirname(a));if(dirname(a)!==dirname(b))await syncDirectory(dirname(b));}

// Digest bytes, permissions and symlink text; never follow links in user data.
// Sync copies before their proof is published in the journal.
async function digestTree(base,sync=false){
 const hash=createHash('sha256');
 async function walk(path,name){
  const info=await lstat(path);if(info.uid!==uid())throw Error('Data backup contains a file owned by another user');
  if(!info.isDirectory()&&!info.isFile()&&!info.isSymbolicLink())throw Error('Data backup cannot safely copy a special file');
  hash.update(JSON.stringify([name,info.mode&0o7777,info.isDirectory()?'d':info.isSymbolicLink()?'l':'f'])+'\n');
  if(info.isSymbolicLink()){hash.update(JSON.stringify(await readlink(path)));return;}
  if(info.isDirectory()){for(const child of (await readdir(path)).sort())await walk(join(path,child),name?`${name}/${child}`:child);if(sync)await syncDirectory(path);return;}
  const handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);try{const current=await handle.stat();if(!equal(identity(info),identity(current)))throw Error('Data changed during backup');const buffer=Buffer.alloc(1024*1024);for(;;){const {bytesRead}=await handle.read(buffer,0,buffer.length,null);if(!bytesRead)break;hash.update(buffer.subarray(0,bytesRead));}if(sync)await handle.sync();}finally{await handle.close();}
 }
 await walk(base,'');return hash.digest('hex');
}
async function copyData(source,target){
 if(await exists(target))throw Error('Refusing to overwrite unverified backup');
 const links=[];
 // Darwin creates symlinks with the worker's umask. fs.cp preserves file
 // modes, but not the permissions of the links themselves.
 const filter=process.platform==='darwin'?async(from,to)=>{
  const info=await lstat(from);
  if(info.isSymbolicLink())links.push({to,mode:info.mode&0o7777});
  return true;
 }:undefined;
 await cp(source,target,{recursive:true,dereference:false,verbatimSymlinks:true,preserveTimestamps:true,errorOnExist:true,force:false,filter});
 for(const {to,mode} of links)await lchmod(to,mode);
 await chmod(target,(await lstat(source)).mode&0o7777);
 const digest=await digestTree(target,true);
 if(digest!==await digestTree(source))throw Error('Data backup verification failed');
 return digest;
}
async function backup(config,journal){
 const partial=join(config.transactionDir,'data-backup.partial'),path=join(config.transactionDir,'data-backup');await save(config,journal,'backup-intent');
 const digest=await copyData(config.data,partial);await rename(partial,path);await syncDirectory(config.transactionDir);
 journal.backup={identity:await directoryIdentity(path),digest};await save(config,journal,'backed-up');
}
async function pairState(live,staged,original,next){const a=await directoryIdentity(live),b=await directoryIdentity(staged);if(equal(a,original)&&equal(b,next))return 'original';if(equal(a,next)&&equal(b,original))return 'swapped';throw Error('Directory identity changed; preserving transaction for manual recovery');}
async function setPair(config,journal,kind,wanted,deps){
 const live=kind==='app'?applicationTarget(config):config.dist,stage=kind==='app'?config.stageApp:config.stageDist;
 if(await pairState(live,stage,journal.original[kind],journal.staged[kind])!==wanted){await save(config,journal,`${wanted==='original'?'rollback-':''}${kind}-swap-intent`);await exchange(config,live,stage,deps);if(await pairState(live,stage,journal.original[kind],journal.staged[kind])!==wanted)throw Error('Atomic swap did not exchange expected directories');}
 await save(config,journal,`${wanted==='original'?'rollback-':''}${kind}-swapped`);
}
function requestHealth(){return new Promise(done=>{
 let timer;const finish=value=>{clearTimeout(timer);done(value);};
 const request=get('http://127.0.0.1:4327/api/health',{timeout:1000,agent:false},response=>{
  let body='';response.setEncoding('utf8');response.on('data',part=>{body+=part;if(body.length>16384){response.destroy();finish(null);}});
  response.on('end',()=>{try{finish(response.statusCode===200?JSON.parse(body):null);}catch{finish(null);}});response.on('error',()=>finish(null));
 });
 timer=setTimeout(()=>{request.destroy();finish(null);},1000);
 request.on('timeout',()=>{request.destroy();finish(null);});request.on('error',()=>finish(null));
});}

async function health(config,deps){
 const until=Date.now()+config.healthTimeoutMs;
 do{
  let record;try{record=await privateJSON(join(config.data,'server-process.json'));}catch{}
  let timer;const response=await Promise.race([(deps.health??requestHealth)(),new Promise(done=>{timer=setTimeout(()=>done(null),Math.max(1,Math.min(1000,until-Date.now())));})]).finally(()=>clearTimeout(timer));
  if(record?.root===config.root&&record.entry===join(config.dist,'server/server/index.js')&&record.node===config.node&&record.port===4327&&record.buildId===config.buildId&&typeof record.launchId==='string'&&record.launchId&&response?.app==='mac-butler'&&response.mode==='local'&&response.clientBuild===config.buildId&&response.launchId===record.launchId)return;
  if(Date.now()>=until)break;await (deps.delay??delay)(Math.min(200,until-Date.now()));
 }while(Date.now()<=until);
 throw Error('New backend health and launch identity verification failed');
}
async function restoreData(config,journal,deps){
 const backupPath=join(config.transactionDir,'data-backup'),failed=join(config.transactionDir,'failed-data'),partial=join(config.transactionDir,'restore.partial');
 if(!journal.backup||!equal(await directoryIdentity(backupPath),journal.backup.identity)||await digestTree(backupPath)!==journal.backup.digest)throw Error('Backup is unverified or changed; data preserved for manual recovery');
 if(!journal.restore){
  if(await exists(failed))throw Error('Unverified failed-data path; preserving recovery materials');
  if(await exists(partial)){await rename(partial,join(config.transactionDir,`restore.partial.incomplete-${randomUUID()}`));await syncDirectory(config.transactionDir);}
  await copyData(backupPath,partial);
  journal.restore={original:await directoryIdentity(config.data),replacement:await directoryIdentity(partial)};
  await save(config,journal,'restore-prepared');
 }
 // A crash may have happened immediately after the copy was renamed or swapped.
 if(!await exists(failed)){if(!await exists(partial))throw Error('Missing restore copy');await rename(partial,failed);await syncDirectory(config.transactionDir);}
 const state=await pairState(config.data,failed,journal.restore.original,journal.restore.replacement);
 if(state==='original'){await save(config,journal,'data-restore-intent');await exchange(config,config.data,failed,deps);}
 if(await pairState(config.data,failed,journal.restore.original,journal.restore.replacement)!=='swapped')throw Error('Data restore exchange failed');
 await save(config,journal,'data-restored');
}
async function rollback(config,journal,deps){
 if(['committed','rolled-back'].includes(journal.status)){await releaseQuarantine(config,journal,deps);return journal;}
 if(config.mode==='runtime-only'){
  await setPair(config,journal,'app','original',deps);journal.status='rolled-back';await save(config,journal,'rolled-back');return journal;
 }
 if(!journal.rollbackStartIntent){
  if(journal.newStartIntent&&!journal.rollbackStopped){await save(config,journal,'rollback-stop-intent');await lifecycle(config,'stop',deps);journal.rollbackStopped=true;await save(config,journal,'rollback-stopped');}
  await setPair(config,journal,'dist','original',deps);await setPair(config,journal,'app','original',deps);
  if(journal.newStartIntent)await restoreData(config,journal,deps);
  journal.rollbackStartIntent=true;await save(config,journal,'rollback-start-intent');
 }
 if(journal.stopIntent)await lifecycle(config,'start',deps);
 journal.status='rolled-back';await save(config,journal,'rolled-back');await releaseQuarantine(config,journal,deps);return journal;
}

async function newJournal(config){return {version:1,id:randomUUID(),config:savedConfig(config),status:'applying',original:{app:await directoryIdentity(applicationTarget(config)),dist:await directoryIdentity(config.dist),data:await directoryIdentity(config.data)},staged:{app:await directoryIdentity(config.stageApp),dist:await directoryIdentity(config.stageDist)}};}

/** Apply an already prepared, validated update. Only this explicit operation stops the backend. */
export async function applyTransaction(input,deps={}){
 const config=await configuration(input,deps);await waitForParent(config);
 return locked(config,async()=>{
  for(const name of ['journal.json','data-backup','data-backup.partial','failed-data','restore.partial'])if(await exists(join(config.transactionDir,name)))throw Error(`Reserved transaction backup/journal already exists: ${name}`);
  const journal=await newJournal(config);
  await save(config,journal,'prepared');
  try{
   await deps.validateStages?.(config);
   if(config.mode==='runtime-only'){
    await setPair(config,journal,'app','swapped',deps);await deps.validateShell?.(config);
    journal.status='committed';await save(config,journal,'committed');return journal;
   }
   journal.quarantineIntent=true;await save(config,journal,'quarantine-intent');await (deps.enterQuarantine??enterQuarantine)(config,journal);
   journal.stopIntent=true;await save(config,journal,'stop-intent');await lifecycle(config,'stop',deps);await save(config,journal,'stopped');
   await backup(config,journal);await deps.validateStages?.(config);await setPair(config,journal,'app','swapped',deps);await setPair(config,journal,'dist','swapped',deps);
   journal.newStartIntent=true;await save(config,journal,'new-start-intent');await lifecycle(config,'start',deps);await save(config,journal,'new-started');await health(config,deps);
   await deps.validateShell?.(config);
   journal.status='committed';await save(config,journal,'committed');await releaseQuarantine(config,journal,deps);return journal;
  }catch(error){journal.error=error instanceof Error?error.message:String(error);await save(config,journal,'failed');try{return await rollback(config,journal,deps);}catch(recoveryError){journal.recoveryError=recoveryError instanceof Error?recoveryError.message:String(recoveryError);await save(config,journal,'recovery-required');throw Error(`Update recovery required: ${journal.recoveryError}`,{cause:error});}}
 },deps);
}
/** Idempotent recovery. Never deletes recovery materials or kills a port owner. */
export async function recoverTransaction(input,deps={}){
 const config=await configuration(input,deps);await waitForParent(config);
 return locked(config,async()=>{
  if(!await exists(join(config.transactionDir,'journal.json'))){
   const reserved=['data-backup','data-backup.partial','failed-data','restore.partial'];
   const names=await readdir(config.transactionDir);
   if(names.some(name=>reserved.includes(name)||name.startsWith('restore.partial.incomplete-')||name.startsWith('journal.json.tmp-')))throw Error('Missing journal with recovery evidence; manual recovery required');
   const journal=await newJournal(config);journal.status='rolled-back';journal.notStarted=true;
   await save(config,journal,'rolled-back');return journal;
  }
  return rollback(config,await load(config),deps);
 },deps);
}

/** The worker accepts only a private ordinary config file inside its transaction. */
export async function readWorkerConfig(path){
 const input=await privateJSON(path);if(!input.transactionDir||!inside(input.transactionDir,path))throw Error('Config path must be inside its transaction directory');return input;
}

/** Read-only preflight for the application before asking the user to quit. */
export async function validateTransactionConfig(input){return configuration(input,{});}
/** Flush recovery code, artifacts and their directory entries before publishing active.json. */
export async function syncUpdateTree(path){await digestTree(path,true);await syncDirectory(dirname(path));}
