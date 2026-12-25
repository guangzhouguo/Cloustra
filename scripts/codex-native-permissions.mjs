// The local app-server owns the rollout path, applied settings and their format.
import {constants} from 'node:fs';
import {open,realpath,lstat} from 'node:fs/promises';
import {basename,dirname,isAbsolute,relative,sep} from 'node:path';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';

export const permissionsRequired=()=>Object.assign(Error('原会话的权限设置需要确认。请在云舱打开本会话的 UW → 会话设置，重新选择权限。'),{reason:'native-permissions-required'});

const blockSize=128*1024,maxRecord=2*1024*1024,maxSearch=128*1024*1024;
// Keep only the start of oversized lines. Native image/tool payloads can be
// large; an oversized or ambiguous settings record must never reveal an older one.
function discardable(prefix){
 const kind=/^\s*\{\s*(?:"timestamp"\s*:\s*"[^"]*"\s*,\s*)?(?:"ordinal"\s*:\s*\d+\s*,\s*)?"type"\s*:\s*"([^"]+)"/.exec(prefix)?.[1];
 if(['response_item','world_state','token_usage_record','session_meta'].includes(kind))return true;
 return kind==='event_msg'&&/"payload"\s*:\s*\{\s*"type"\s*:\s*"(?!thread_settings_applied")[^"]+"/.test(prefix);
}
async function* reverseLines(file,size,start){
 const lower=Math.max(start,size-maxSearch);
 let pieces=[],length=0,prefix=Buffer.alloc(0);
 const finish=()=>{
  if(length<=maxRecord)return Buffer.concat(pieces.reverse(),length);
  if(!discardable(prefix.toString('utf8')))throw permissionsRequired();
  return null;
 };
 while(size>lower){
  const count=Math.min(size-lower,blockSize),block=Buffer.allocUnsafe(count);
  size-=count;
  if((await file.read(block,0,count,size)).bytesRead!==count)throw permissionsRequired();
  let end=count;
  while(end>0){
   const newline=block.lastIndexOf(10,end-1),piece=block.subarray(newline+1,end);
   if(piece.length){
    length+=piece.length;
    if(length<=maxRecord)pieces.push(piece);else pieces=[];
    prefix=piece.length>=1024?piece.subarray(0,1024):Buffer.concat([piece,prefix]).subarray(0,1024);
   }
   if(newline<0)break;
   if(length){const line=finish();if(line)yield line;}
   pieces=[];length=0;prefix=Buffer.alloc(0);end=newline;
  }
 }
 if(lower!==start)throw permissionsRequired();
 if(length){const line=finish();if(line)yield line;}
}
async function headerOf(file,size){
 const chunks=[];
 for(let pos=0;pos<Math.min(size,maxRecord);pos+=blockSize){
  const count=Math.min(size-pos,blockSize),block=Buffer.allocUnsafe(count);
  if((await file.read(block,0,count,pos)).bytesRead!==count)throw permissionsRequired();
  const end=block.indexOf(10);
  if(end>=0){chunks.push(block.subarray(0,end));return JSON.parse(Buffer.concat(chunks).toString('utf8'));}
  chunks.push(block);
 }
 throw permissionsRequired();
}
function stable(value){
 if(Array.isArray(value))return value.map(stable);
 if(value&&typeof value==='object')return Object.fromEntries(Object.keys(value).sort().map(key=>[key,stable(value[key])]));
 return value;
}
const profileOf=value=>value==null?null:{id:value.id,extends:value.extends??null};
function identity(settings){
 const {permission_profile:policy,active_permission_profile:profile,approval_policy:approval,approvals_reviewer:reviewer}=settings;
 if(!policy||typeof policy.type!=='string'||(profile!=null&&(typeof profile.id!=='string'||!profile.id))||
    approval==null||typeof reviewer!=='string'||!reviewer||!isAbsolute(settings.cwd??''))throw permissionsRequired();
 return {policy,profile:profileOf(profile),approval,reviewer,cwd:settings.cwd};
}
function legacySelector(policy){
 if(policy?.type==='read-only'||policy?.type==='danger-full-access')return {sandbox:policy.type};
 if(policy?.type==='workspace-write')return {sandbox:'workspace-write',config:{sandbox_workspace_write:{
  writable_roots:policy.writable_roots??[],network_access:policy.network_access??false,
  exclude_tmpdir_env_var:policy.exclude_tmpdir_env_var??false,exclude_slash_tmp:policy.exclude_slash_tmp??false,
 }}};
 return null;
}
const nativeSandboxTypes={'danger-full-access':'dangerFullAccess','read-only':'readOnly','workspace-write':'workspaceWrite'};
function forkTurnIdentity(threadId,context){
 if(context.thread_id!=null&&context.thread_id!==threadId)throw permissionsRequired();
 const actual=identity(context),sandbox=context.sandbox_policy;
 if(!sandbox||!['disabled','managed'].includes(actual.policy.type))throw permissionsRequired();
 if(!matchesSandbox(actual.policy,{type:nativeSandboxTypes[sandbox.type],networkAccess:sandbox.network_access??false}))throw permissionsRequired();
 return actual;
}
export async function persistedNativePermissions(thread,codexHome,after){
 const {id,path}=thread;
 if(path==null)return null;
 if(typeof path!=='string'||!isAbsolute(path)||!basename(path).startsWith('rollout-')||!basename(path).endsWith('-'+id+'.jsonl'))throw permissionsRequired();
 let file;
 try{
  const home=await realpath(codexHome),source=await realpath(path);
  if(!['sessions','archived_sessions'].includes(relative(home,source).split(sep)[0]))throw permissionsRequired();
  for(let dir=dirname(source);dir!==home;dir=dirname(dir)){
   const info=await lstat(dir);
   if(!info.isDirectory()||info.uid!==process.getuid()||info.mode&0o022)throw permissionsRequired();
  }
  if((await lstat(path)).isSymbolicLink())throw permissionsRequired();
  file=await open(source,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  const stat=await file.stat();
  if(!stat.isFile()||stat.uid!==process.getuid()||stat.nlink!==1||stat.mode&0o022)throw permissionsRequired();
  if(after&&(stat.dev!==after.dev||stat.ino!==after.ino||stat.size<=after.size))throw permissionsRequired();
  const last=Buffer.alloc(1);
  if(!stat.size||(await file.read(last,0,1,stat.size-1)).bytesRead!==1||last[0]!==10)throw permissionsRequired();
  const header=await headerOf(file,stat.size);
  if(header.type!=='session_meta'||header.payload?.id!==id)throw permissionsRequired();
  const forked=header.payload.forked_from_id||header.payload.history_base||thread.forkedFromId||thread.parentThreadId||thread.source?.subAgent;
  let authoritative,legacy,forkContext,forkRoots;
  for await(const line of reverseLines(file,stat.size,after?.size??0)){
   // Native output can include large images and tool results. Parse candidates
   // only and always check the actual top-level type, including for quoted JSON.
   if(!line.includes('"thread_settings_applied"')&&!line.includes('"turn_context"'))continue;
   const record=JSON.parse(line),payload=record.payload;
   if(record.type==='event_msg'&&payload?.type==='thread_settings_applied'){
    if(payload.thread_id!==id){if(!authoritative)throw permissionsRequired();break;}
    if(!authoritative)authoritative=payload.thread_settings;
    if(forkContext){
     const roots=authoritative.runtime_workspace_roots??header.payload.runtime_workspace_roots;
     if(!isDeepStrictEqual(forkContext,identity(authoritative))||forkRoots&&!isDeepStrictEqual(forkRoots,roots))throw permissionsRequired();
     break;
    }
   }else if(record.type==='turn_context'){
    if(after)throw permissionsRequired();
    // Forks can contain anonymous parent turns. Require every newer turn to
    // agree with the child's own applied settings before reusing that record.
    if(!authoritative&&forked){
     const actual=forkTurnIdentity(id,payload);
     if(forkContext&&!isDeepStrictEqual(forkContext,actual))throw permissionsRequired();
     forkContext=actual;
     if(Object.hasOwn(payload,'runtime_workspace_roots')){
      const roots=payload.runtime_workspace_roots;
      if(!Array.isArray(roots)||forkRoots&&!isDeepStrictEqual(forkRoots,roots))throw permissionsRequired();
      forkRoots=roots;
     }
     continue;
    }
    authoritative??=payload;
    if(isDeepStrictEqual(authoritative.permission_profile,payload.permission_profile))legacy=legacySelector(payload.sandbox_policy);
    break;
   }else continue;
   if(!authoritative)throw permissionsRequired();
   if(after||authoritative.active_permission_profile!=null||authoritative.permission_profile?.type==='disabled')break;
  }
  if(!authoritative){if(forkContext)throw permissionsRequired();return null;}
  const actual=identity(authoritative);
  const selector=actual.profile?{permissions:actual.profile.id}:actual.policy.type==='disabled'?{sandbox:'danger-full-access'}:legacy;
  if(!after&&!selector)throw permissionsRequired();
  const roots=authoritative.runtime_workspace_roots??header.payload.runtime_workspace_roots;
  const params={model:authoritative.model,...selector,approvalPolicy:actual.approval,approvalsReviewer:actual.reviewer,cwd:actual.cwd,...(roots?{runtimeWorkspaceRoots:roots}:{})};
  const fingerprint=createHash('sha256').update(JSON.stringify(stable({...actual,roots:roots??null}))).digest('hex');
  return {actual,params,fingerprint,stamp:{dev:stat.dev,ino:stat.ino,size:stat.size}};
 }catch{throw permissionsRequired();}finally{await file?.close();}
}
function matchesSandbox(policy,sandbox){
 if(!sandbox)return false;
 if(policy.type==='disabled'&&sandbox.type!=='dangerFullAccess')return false;
 if(policy.type==='managed'){
  if(!['readOnly','workspaceWrite'].includes(sandbox.type)||sandbox.networkAccess!==(policy.network==='enabled'))return false;
  if(policy.file_system?.type==='restricted'&&Array.isArray(policy.file_system.entries)){
   const writes=policy.file_system.entries.some(entry=>entry.access==='write');
   if(writes!==(sandbox.type==='workspaceWrite'))return false;
  }
 }
 return true;
}
export function matchesNativeResponse(expected,result){
 if(!matchesSandbox(expected.actual.policy,result.sandbox)||result.cwd!==expected.actual.cwd||!isDeepStrictEqual(expected.params.runtimeWorkspaceRoots??[],result.runtimeWorkspaceRoots??[]))return false;
 return isDeepStrictEqual(expected.actual.profile,profileOf(result.activePermissionProfile))&&
  isDeepStrictEqual(expected.actual.approval,result.approvalPolicy)&&expected.actual.reviewer===result.approvalsReviewer;
}
// dangerFullAccess fully describes the disabled native policy. Unlike a
// managed profile, there are no hidden path/network rules to read back.
export const permissionsFullyReported=expected=>isDeepStrictEqual(expected?.actual.policy,{type:'disabled'});
