/** Trusted-host bridge for scoped real-source tasks. Never called by a model tool. */
import {createHash,randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {constants,existsSync,lstatSync,readFileSync,mkdirSync,writeFileSync,openSync,closeSync,fsyncSync,fchmodSync,renameSync,unlinkSync} from 'node:fs';
import {dirname,join,resolve,isAbsolute} from 'node:path';
import {pathToFileURL} from 'node:url';
import {planDelivery} from './lib/code-delivery-plan.mjs';
import {validateDelivery} from './lib/code-delivery-receipt.mjs';
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const fail=code=>{throw Object.assign(Error(code),{code});};
const ensure=(value,code='DELIVERY_HOST_INVALID')=>{if(!value)fail(code);};
const own=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
const safePath=p=>typeof p==='string'&&p.length>0&&p.length<=200&&p.split('/').every(s=>/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(s)&&!['node_modules','constructor','prototype','__proto__'].includes(s.toLowerCase())&&! /^(?:\.env|credentials|id_rsa)/i.test(s));
function checked(path,missing=false){
 ensure(isAbsolute(path)&&resolve(path)===path);
 for(let p=path;;p=dirname(p)){
  try{const s=lstatSync(p);ensure(!s.isSymbolicLink()&&(s.isDirectory()||s.isFile()&&s.nlink===1),'DELIVERY_UNSAFE_PATH');}
  catch(e){if(e.code!=='ENOENT'||!missing)throw e;}
  if(dirname(p)===p)break;
 }
 return path;
}
function privateFile(path){checked(path);const s=lstatSync(path);ensure(s.isFile()&&s.uid===process.getuid()&&!(s.mode&0o077)&&s.size<=4*1024*1024,'DELIVERY_UNSAFE_STORAGE');return JSON.parse(readFileSync(path,'utf8'));}
function privateParent(path){checked(dirname(path));const s=lstatSync(dirname(path));ensure(s.isDirectory()&&s.uid===process.getuid()&&!(s.mode&0o077),'DELIVERY_UNSAFE_STORAGE');}
function atomic(path,text){
 checked(path,true);const mode=existsSync(path)?lstatSync(path).mode&0o777:0o600;const tmp=join(dirname(path),'.delivery-'+randomUUID()+'.tmp');
 const fd=openSync(tmp,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_NOFOLLOW,0o600);
 try{fchmodSync(fd,mode);writeFileSync(fd,text);fsyncSync(fd);}finally{closeSync(fd);}
 renameSync(tmp,path);const parent=openSync(dirname(path),constants.O_RDONLY);try{fsyncSync(parent);}finally{closeSync(parent);}
}
function git(root,args){const r=spawnSync('/usr/bin/git',['-c','core.hooksPath=/dev/null',...args],{cwd:root,env:{PATH:'/usr/bin:/bin',HOME:'/nonexistent',GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1',GIT_TERMINAL_PROMPT:'0'},encoding:'utf8',maxBuffer:1024*1024,timeout:15000});ensure(r.status===0,'DELIVERY_GIT_FAILED');return r.stdout.trimEnd();}
function bytes(root,p){ensure(safePath(p));const path=checked(join(root,p),true);if(!existsSync(path))return null;const s=lstatSync(path);ensure(s.isFile()&&s.size<=64000,'DELIVERY_UNSAFE_FILE');const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW);try{return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(readFileSync(fd));}finally{closeSync(fd);}}
function identity(m){
 ensure(m.version===1&&typeof m.targetRoot==='string'&&typeof m.targetBranch==='string'&&m.targetBranch.startsWith('codex/')&&/^[a-f0-9]{40}$/.test(m.targetHead));
 checked(m.targetRoot);ensure(lstatSync(m.targetRoot).isDirectory());
 ensure(git(m.targetRoot,['rev-parse','--show-toplevel'])===m.targetRoot,'DELIVERY_TARGET_CHANGED');
 ensure(git(m.targetRoot,['rev-parse','HEAD'])===m.targetHead&&git(m.targetRoot,['branch','--show-current'])===m.targetBranch,'DELIVERY_TARGET_CHANGED');
 ensure(Array.isArray(m.paths)&&m.paths.length>0&&m.paths.length<=16&&m.paths.every(safePath)&&new Set(m.paths).size===m.paths.length&&m.before&&typeof m.before==='object'&&Object.keys(m.before).length===m.paths.length&&m.paths.every(p=>own(m.before,p)));
}
/** Freeze only explicitly selected files; source dirty/untracked bytes are retained, never reset. */
export function prepareDelivery(specPath,outDir){
 const spec=privateFile(resolve(specPath));ensure(spec.version===1&&spec.profile&&typeof spec.profile==='object');
 const root=checked(spec.targetRoot),p=spec.profile;
 ensure(Array.isArray(p.readFiles)&&p.readFiles.length>0&&p.readFiles.length<=64&&new Set(p.readFiles).size===p.readFiles.length&&p.readFiles.every(safePath));
 ensure(Array.isArray(p.testFiles)&&p.testFiles.length>0&&p.testFiles.length<=8&&p.testFiles.every(f=>p.readFiles.includes(f)&&f.endsWith('.test.mjs')));
 ensure(p.main&&p.workers&&typeof p.workers==='object'&&Object.keys(p.workers).length<=4);
 const paths=[p.main,...Object.values(p.workers)].flatMap(s=>{ensure(Array.isArray(s.writeFiles));return s.writeFiles;});
 ensure(paths.length>0&&paths.length<=16&&new Set(paths).size===paths.length&&paths.every(f=>safePath(f)&&p.readFiles.includes(f)&&!p.testFiles.includes(f)));
 const current=Object.fromEntries(p.readFiles.map(f=>[f,bytes(root,f)]));ensure(p.testFiles.every(f=>current[f]!==null));
 outDir=resolve(outDir);checked(outDir,true);ensure(!existsSync(outDir),'DELIVERY_FRESH_ROOT_REQUIRED');
 const targetHead=git(root,['rev-parse','HEAD']),targetBranch=git(root,['branch','--show-current']);
 const manifest={version:1,targetRoot:root,targetHead,targetBranch,profileId:p.id,baseline:'',paths,before:Object.fromEntries(paths.map(f=>[f,current[f]]))};
 identity(manifest);mkdirSync(outDir,{recursive:true,mode:0o700});const scope=join(outDir,'source');mkdirSync(scope,{mode:0o700});
 for(const [f,text] of Object.entries(current))if(text!==null){mkdirSync(dirname(join(scope,f)),{recursive:true,mode:0o700});writeFileSync(join(scope,f),text,{mode:0o600,flag:'wx'});}
 git(scope,['init','-q']);git(scope,['add','--',...p.readFiles.filter(f=>current[f]!==null)]);
 git(scope,['-c','user.name=Codex','-c','user.email=codex@localhost','commit','-qm','Freeze explicitly enrolled Mac Butler source']);
 manifest.baseline=git(scope,['rev-parse','HEAD']);
 const profile={...p,sourceRepo:scope,baseline:manifest.baseline};
 atomic(join(outDir,'profiles.json'),JSON.stringify({version:1,profiles:[profile]},null,2)+'\n');
 atomic(join(outDir,'manifest.json'),JSON.stringify(manifest,null,2)+'\n');
 atomic(join(outDir,'source-receipt.json'),JSON.stringify({targetHead,readHashes:Object.fromEntries(Object.entries(current).map(([f,v])=>[f,hash(v)]))},null,2)+'\n');
 return {manifest:join(outDir,'manifest.json'),profiles:join(outDir,'profiles.json'),baseline:manifest.baseline};
}
/** All files preflight before any write; durable intent enables exact prefix recovery. */
export function importDelivery(manifestPath,detail,{apply=false,journalPath,afterWrite}={}){
 const m=privateFile(resolve(manifestPath));identity(m);
 const files=validateDelivery(detail,{profileId:m.profileId,baseline:m.baseline,paths:m.paths});
 ensure(files.every(f=>f.before===m.before[f.path]),'DELIVERY_BASELINE_CHANGED');
 const read=()=>Object.fromEntries(files.map(f=>[f.path,bytes(m.targetRoot,f.path)]));
 if(!apply)return {applied:false,...planDelivery(files,read())};
 ensure(typeof journalPath==='string');journalPath=resolve(journalPath);privateParent(journalPath);checked(journalPath,true);
 const lockRoot=join(m.targetRoot,'.local','code-delivery');checked(lockRoot,true);mkdirSync(lockRoot,{recursive:true,mode:0o700});privateParent(join(lockRoot,'target.sqlite'));
 const lockPath=join(lockRoot,'target.sqlite');if(existsSync(lockPath)){checked(lockPath);const s=lstatSync(lockPath);ensure(s.isFile()&&s.uid===process.getuid()&&!(s.mode&0o077),'DELIVERY_UNSAFE_STORAGE');}
 else{const fd=openSync(lockPath,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_NOFOLLOW,0o600);closeSync(fd);}
 for(const suffix of ['-journal','-wal','-shm'])if(existsSync(lockPath+suffix)){checked(lockPath+suffix);const s=lstatSync(lockPath+suffix);ensure(s.isFile()&&s.uid===process.getuid()&&!(s.mode&0o077),'DELIVERY_UNSAFE_STORAGE');}
 const db=new DatabaseSync(lockPath);
 try{
  try{db.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE');}catch(e){if(e.errcode===5)fail('DELIVERY_BUSY');throw e;}
  identity(m);const planned=planDelivery(files,read());
  const receipt={version:1,manifestHash:hash(m),patchHash:hash(files),jobId:detail.id,digest:detail.final.digest,revision:detail.acceptance.revision,files};
  if(existsSync(journalPath)){
   const old=privateFile(journalPath);ensure(old.version===1&&old.manifestHash===receipt.manifestHash&&old.patchHash===receipt.patchHash&&old.jobId===receipt.jobId&&old.digest===receipt.digest&&old.revision===receipt.revision&&hash(old.files)===receipt.patchHash&&['prepared','applied'].includes(old.state),'DELIVERY_JOURNAL_CONFLICT');
   ensure(old.state!=='applied'||planned.writes.length===0,'DELIVERY_POST_APPLY_DRIFT');
  }else atomic(journalPath,JSON.stringify({...receipt,state:'prepared'},null,2)+'\n');
  for(const [index,f] of planned.writes.entries()){
   ensure(bytes(m.targetRoot,f.path)===f.before,'DELIVERY_CONFLICT');
   const path=checked(join(m.targetRoot,f.path),true);
   if(f.after===null){unlinkSync(path);const parent=openSync(dirname(path),constants.O_RDONLY);try{fsyncSync(parent);}finally{closeSync(parent);}}
   else{mkdirSync(dirname(path),{recursive:true,mode:0o700});checked(dirname(path));atomic(path,f.after);}
   afterWrite?.(index,f);
  }
  identity(m);ensure(planDelivery(files,read()).writes.length===0,'DELIVERY_CONFLICT');
  atomic(journalPath,JSON.stringify({...receipt,state:'applied'},null,2)+'\n');
  db.exec('COMMIT');return {applied:true,written:planned.writes.map(f=>f.path),unchanged:planned.unchanged,jobId:detail.id,digest:detail.final.digest};
 }finally{db.close();}
}
export async function fetchDelivery(base,jobId){
 const url=new URL(base);ensure(url.protocol==='http:'&&url.hostname==='127.0.0.1'&&url.port&&url.pathname==='/'&&!url.search&&!url.hash&&!url.username&&!url.password&&/^[a-f0-9-]{36}$/.test(jobId),'DELIVERY_LOCAL_URL_REQUIRED');
 const response=await fetch(url.origin+'/api/orchestration/code/jobs/'+jobId,{redirect:'error',signal:AbortSignal.timeout(15000)});
 ensure(response.ok,'DELIVERY_HTTP_FAILED');ensure(Number(response.headers.get('content-length')??0)<=4*1024*1024,'DELIVERY_RESPONSE_TOO_LARGE');
 // Bounded stream, including a peer that omits Content-Length.
 const reader=response.body.getReader();const chunks=[];let size=0;
 for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>4*1024*1024){await reader.cancel();fail('DELIVERY_RESPONSE_TOO_LARGE');}chunks.push(value);}
 return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
async function main(){
 const args=process.argv.slice(2),[action,...rest]=args;ensure(['prepare','inspect','apply'].includes(action));
 const options={};for(let i=0;i<rest.length;i+=2){ensure(['--spec','--out','--manifest','--url','--job','--journal'].includes(rest[i])&&rest[i+1]&&!own(options,rest[i]));options[rest[i]]=rest[i+1];}
 if(action==='prepare'){ensure(options['--spec']&&options['--out']&&Object.keys(options).length===2);return prepareDelivery(options['--spec'],options['--out']);}
 ensure(options['--manifest']&&options['--url']&&options['--job']&&Object.keys(options).length===(action==='apply'?4:3)&&!options['--spec']&&!options['--out']);
 return importDelivery(options['--manifest'],await fetchDelivery(options['--url'],options['--job']),{apply:action==='apply',journalPath:options['--journal']});
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)main().then(v=>console.log(JSON.stringify(v))).catch(e=>{console.error(e.code??'DELIVERY_FAILED');process.exitCode=1;});
