import {gitExecutable,gitNull,codeGitEnvironment} from './git-runtime.js';
import {sameHostPath} from './host-path.js';
import {privatePath} from '../../shared/private-files.mjs';
/** Trusted-host profile validation, shared by service bootstrap and local enrollment. */
import {spawnSync} from 'node:child_process';
import {constants,openSync,closeSync,readFileSync,lstatSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {safeCodeDirectory,validateCodeContract,type CodeContract} from './code-contract.js';
export type CodeProfile=Omit<CodeContract,'version'|'workspaceRoot'> & {id:string;label:string;workerProvider:'codex'|'deepseek-code'};
function fail(code:string):never {throw Object.assign(Error(code),{code,status:400});}
export function validateCodeProfile(raw:unknown,dataDir:string,providers:readonly string[]):CodeProfile {
 if(!raw||typeof raw!=='object'||Array.isArray(raw))fail('CODE_PROFILE_INVALID');
 if(Object.keys(raw).some(k=>!['id','label','workerProvider','sourceRepo','baseline','readFiles','testFiles','main','workers','repair','assessmentPolicy','project','artifactRequirements'].includes(k)))fail('CODE_PROFILE_INVALID');
 const p=raw as CodeProfile;
 if(typeof p.id!=='string'||!/^[A-Za-z0-9_-]{1,64}$/.test(p.id)||typeof p.label!=='string'||!p.label.trim()||p.label.length>120||!providers.includes(p.workerProvider))fail('CODE_PROFILE_INVALID');
 if(p.project&&p.workerProvider!=='codex')fail('CODE_PROJECT_PROVIDER_UNSUPPORTED');
 if(p.repair&&p.workerProvider!=='deepseek-code')fail('CODE_REPAIR_PROVIDER_UNSUPPORTED');
 const {id:_id,label:_label,workerProvider:_provider,...contract}=p;
 validateCodeContract({...contract,version:1,workspaceRoot:join(dataDir,'validation',p.id)});
 // Preserve the original key order for legacy preview execution hashes.
 return structuredClone(p);
}
export function readCodeProfiles(path:string):CodeProfile[]{
 safeCodeDirectory(dirname(path),true);
 for(let p=path;;){if(lstatSync(p).isSymbolicLink())fail('CODE_PROFILE_UNSAFE');const parent=dirname(p);if(parent===p)break;p=parent;}
 const s=lstatSync(path);if(!s.isFile()||s.nlink!==1||!privatePath(path,s)||s.size>128000)fail('CODE_PROFILE_UNSAFE');
 const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW);let value:any;
 try{value=JSON.parse(readFileSync(fd,'utf8'));}finally{closeSync(fd);}
 if(!value||value.version!==1||Object.keys(value).some(k=>!['version','profiles'].includes(k))||!Array.isArray(value.profiles)||value.profiles.length>32)fail('CODE_PROFILE_INVALID');
 return value.profiles;
}
/** Read committed source only: registration must not freeze an unusable baseline. */
export function verifyCodeProfileSource(profile:CodeProfile):void {
 const identity=spawnSync(gitExecutable(),['-c','core.hooksPath='+gitNull,'rev-parse','--show-toplevel',`${profile.baseline}^{commit}`],{windowsHide:true,cwd:profile.sourceRepo,env:codeGitEnvironment,encoding:'utf8',timeout:15000,maxBuffer:128*1024});
 if(identity.status!==0||identity.stdout.trim().split(/\r?\n/).length!==2||!sameHostPath(identity.stdout.trim().split(/\r?\n/)[0],profile.sourceRepo)||identity.stdout.trim().split(/\r?\n/)[1]!==profile.baseline)fail('CODE_SOURCE_BASELINE_INVALID');
 const result=spawnSync(gitExecutable(),['-c','core.hooksPath='+gitNull,'-c','core.fsmonitor=false','ls-tree','-r','-l','-z',profile.baseline],{windowsHide:true,cwd:profile.sourceRepo,env:codeGitEnvironment,maxBuffer:2*1024*1024,timeout:15000});
 if(result.status!==0)fail('CODE_SOURCE_BASELINE_INVALID');
 const rows=result.stdout.toString('utf8').split('\0').filter(Boolean).map(row=>{const tab=row.indexOf('\t'),head=row.slice(0,tab).trim().split(/\s+/);return {mode:head[0],kind:head[1],size:Number(head[3]),path:row.slice(tab+1)};});
 if(rows.length>(profile.project?8192:256)||rows.some(r=>!['100644','100755'].includes(r.mode)||r.kind!=='blob'||!Number.isSafeInteger(r.size))||rows.reduce((n,r)=>n+r.size,0)>(profile.project?512:16)*1024*1024)fail('CODE_UNSUPPORTED_SOURCE_TREE');
 const entries=new Map(rows.map(r=>[r.path,r])),writes=[profile.main,...Object.values(profile.workers)].flatMap(s=>s.writeFiles);
 if(profile.project){
  for(const path of ['package.json','package-lock.json','tsconfig.json','vitest.config.ts'])if(!entries.has(path))fail('CODE_PROJECT_CONFIGURATION_REQUIRED');
  return;
 }
 for(const file of profile.readFiles){
  const entry=entries.get(file);if(!entry){if(profile.testFiles.includes(file)||!writes.includes(file))fail('CODE_SOURCE_FILE_MISSING');continue;}
  if(entry.size>64000)fail('CODE_FILE_TOO_LARGE');
  const blob=spawnSync(gitExecutable(),['-c','core.hooksPath='+gitNull,'show',`${profile.baseline}:${file}`],{windowsHide:true,cwd:profile.sourceRepo,env:codeGitEnvironment,maxBuffer:64001,timeout:15000});
  if(blob.status!==0)fail('CODE_SOURCE_BASELINE_INVALID');try{new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(blob.stdout);}catch{fail('CODE_SOURCE_ENCODING_INVALID');}
 }
}
