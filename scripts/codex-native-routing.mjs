// Cloustra's native transport only. Never writes native settings or credentials.
import {constants} from 'node:fs';
import {persistedNativePermissions,matchesNativeResponse,permissionsFullyReported,permissionsRequired} from './codex-native-permissions.mjs';
import {mkdir,open,link,unlink,lstat,rename} from 'node:fs/promises';
import {basename,isAbsolute,join} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
const object=v=>v&&typeof v==='object'&&!Array.isArray(v)?v:{};
const selectionChanged=()=>Error('云舱的额度或运行状态已变化，本次发送尚未开始。');
const fail=()=>Error('尚未确认原生会话的额度来源，暂未开始新的模型请求。');
const reads=new Set(['thread/read','thread/list','thread/loaded/list','thread/turns/list','thread/items/list','thread/goal/get','thread/attachment/list','thread/attachmentOwner/list','thread/queue/list']);
// These local operations neither load a model nor start a turn. Native read-state
// revisions still decide whether the caller can mark the observed transcript.
export const requiresNativeThreadRouting=method=>/^(thread|turn|review)\//.test(method)&&!reads.has(method)&&method!=='turn/interrupt'&&method!=='thread/readState/update';
const managedOperations=new Set(['thread/start','thread/resume','thread/fork','thread/unsubscribe','thread/archive','thread/delete','thread/name/set','thread/metadata/update','thread/attachment/add','thread/attachment/remove','thread/section/move','thread/settings/update','thread/queue/add','thread/queue/start','thread/queue/update','thread/queue/remove','turn/start','turn/steer']);
const sourceOperations=new Set(['thread/resume','thread/fork','turn/start','turn/steer','thread/queue/add','thread/queue/start','thread/queue/update','thread/settings/update','thread/compact/start','review/start']);
async function privateJson(path,maxSize){
 let file;
 try{
  file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  const stat=await file.stat();
  if(!stat.isFile()||stat.nlink!==1||stat.mode&0o077||stat.uid!==process.getuid()||stat.size>maxSize)throw fail();
  return JSON.parse(await file.readFile('utf8'));
 }catch(error){if(error.code==='ENOENT')return null;throw error;}finally{await file?.close();}
}
const resumeKeys=['model','cwd','approvalPolicy','approvalsReviewer','sandbox','permissions'];
const permissionConfigKeys=['permissions','default_permissions','permissions_profile','sandbox_mode','sandbox_workspace_write','approval_policy','approvals_reviewer','profile'];
function mergeSelectors(previous,next){
 const update={...next};
 // Native null means no override. Named profiles and legacy sandbox selectors
 // are mutually exclusive; a new explicit selector replaces the saved one.
 for(const key of resumeKeys)if(update[key]==null)delete update[key];
 const merged={...previous,...update};
 if(update.permissions!=null&&update.sandbox==null)delete merged.sandbox;
 if(update.sandbox!=null&&update.permissions==null)delete merged.permissions;
 return merged;
}
export function nativeRouteBase(base){
 const url=new URL(base);
 if(url.protocol!=='http:'||url.hostname!=='127.0.0.1'||!url.port||Number(url.port)<1024||url.username||url.password||url.search||url.hash||!/^\/[A-Za-z0-9_-]{43}\/v1$/.test(url.pathname))throw fail();
 return url.href;
}
export class NativeThreadRouting {
 constructor({directory,codexHome}){this.codexHome=codexHome;this.directory=join(directory,'native-inference-routes');this.bound=new Map();this.subscribers=new Map();this.personalSubscribers=new Map();this.rejoining=new Map();this.closedClients=new WeakSet();this.detaching=new Set();this.restoring=new Map();this.awaitingPermissions=new Map();this.tails=new Map();this.uncertainLoads=new Set();this.unknownLoad=false;}
 enqueue(id,operation){
  const key=typeof id==='string'?id:Symbol();
  const work=(this.tails.get(key)??Promise.resolve()).catch(()=>{}).then(operation);
  this.tails.set(key,work);
  const settled=()=>{if(this.tails.get(key)===work)this.tails.delete(key);};
  void work.then(settled,settled);return work;
 }
 disconnect(client){
  this.closedClients.add(client);
  for(const [id,clients] of this.subscribers)this.detach(id,clients,client);
  for(const id of this.personalSubscribers.keys())this.detachPersonal(id,client);
  for(const [id,clients] of this.rejoining){clients.delete(client);if(!clients.size)this.rejoining.delete(id);}
 }
 rememberPersonal(id,client){
  if(this.closedClients.has(client))return;
  const clients=this.personalSubscribers.get(id)??new Set();
  clients.add(client);this.personalSubscribers.set(id,clients);
 }
 detachPersonal(id,client){
  const clients=this.personalSubscribers.get(id);
  if(clients?.delete(client)&&!clients.size)this.personalSubscribers.delete(id);
 }
 nativeThreadClosed(id){this.personalSubscribers.delete(id);}
 detach(id,clients,client){
  if(clients?.delete(client)&&!clients.size){this.subscribers.delete(id);this.detaching.add(id);}
 }
 file(id){if(typeof id!=='string'||!id||id.length>256)throw fail();return join(this.directory,createHash('sha256').update(id).digest('hex')+'.json');}
 async read(id,suffix=''){
  const value=await privateJson(this.file(id)+suffix,2048);
  if(value===null)return null;
  if(value.version!==1||value.threadId!==id)throw fail();
  return nativeRouteBase(value.baseUrl);
 }
 async register(id,base,suffix=''){
  nativeRouteBase(base);const target=this.file(id)+suffix;await mkdir(this.directory,{recursive:true,mode:0o700});
  const s=await lstat(this.directory);if(!s.isDirectory()||s.isSymbolicLink()||s.mode&0o077||s.uid!==process.getuid())throw fail();
  const old=await this.read(id,suffix);if(old){if(old!==base)throw fail();return;}
  const temp=target+'.'+randomUUID()+'.tmp',file=await open(temp,'wx',0o600);
  try{await file.writeFile(JSON.stringify({version:1,threadId:id,baseUrl:base}));await file.sync();}finally{await file.close();}
  try{await link(temp,target);}catch(e){if(e.code!=='EEXIST')throw e;}finally{await unlink(temp);}
  if(await this.read(id,suffix)!==base)throw fail();
 }
 async resumeRecord(id){
  const value=await privateJson(this.file(id)+'.resume',65536);
  if(value!==null&&(value.version!==1||value.threadId!==id))throw fail();
  return value;
 }
 async shouldRestore(id,base,desktop){
  const pending=await this.read(id,'.restore-personal');
  if(pending){if(pending!==base)throw fail();return true;}
  if(!desktop)return false;
  const record=await privateJson(this.file(id)+'.device',8192);
  if(!record)return false;
  if(record.version!==1||record.threadId!==id||record.baseUrl!==base||typeof record.desktopState!=='string'||
     !isAbsolute(record.desktopState)||basename(record.desktopState)!=='native-desktop-presence.json')throw fail();
  const presence=await privateJson(record.desktopState,1024);
  if(!presence)return false;
  if(presence.version!==1||typeof presence.active!=='boolean')throw fail();
  if(!presence.active)return true;
  if(!Number.isSafeInteger(presence.pid)||presence.pid<2||presence.pid>0x7fffffff)throw fail();
  try{process.kill(presence.pid,0);return false;}catch(error){return error.code==='ESRCH';}
 }
 async resumeOptions(id){return (await this.resumeRecord(id))?.params??null;}
 async saveResumeOptions(id,params,pendingPermissions){
  // Replay only explicit native request selectors, never infer a permission
  // profile from a partial response or copy a parent's effective permissions.
  const selected=Object.fromEntries(resumeKeys.filter(k=>params[k]!==undefined).map(k=>[k,params[k]]));
  const config=object(params.config),permissions=Object.fromEntries(Object.entries(config).filter(([k])=>permissionConfigKeys.some(p=>k===p||k.startsWith(p+'.'))));
  if(Object.keys(permissions).length)selected.config=permissions;
  const path=this.file(id)+'.resume',temp=path+'.'+randomUUID()+'.tmp';const file=await open(temp,'wx',0o600);
  try{await file.writeFile(JSON.stringify({version:1,threadId:id,params:selected,pendingPermissions}));await file.sync();}finally{await file.close();}
  try{await rename(temp,path);}finally{await unlink(temp).catch(()=>{});}
 }
 async isLoaded(id,send){
  let cursor;const seen=new Set();
  for(;;){
   const result=await send('thread/loaded/list',cursor?{cursor}:{});
   if(!Array.isArray(result?.data))throw fail();
   if(result.data.includes(id))return true;
   if(result.nextCursor===null)return false;
   if(typeof result.nextCursor!=='string'||!result.nextCursor||seen.has(result.nextCursor)||seen.size>=100)throw fail();
   cursor=result.nextCursor;seen.add(cursor);
  }
 }
 restorePersonal(id,base,send){
  return this.enqueue(id,async()=>{
   nativeRouteBase(base);
   if(await this.read(id)===base)await this.register(id,base,'.restore-personal');
   return this.restoreIdleThread(id,base,send,false);
  });
 }
 async personalResume(id,native){
  if(native.id!==id)throw fail();
  const record=await this.resumeRecord(id),expected=await persistedNativePermissions(native,this.codexHome);
  if(record?.pendingPermissions&&record.pendingPermissions!==expected?.fingerprint)throw permissionsRequired();
  const selectors=expected?.params??record?.params;
  if(!selectors||!expected&&(this.codexHome||selectors.approvalPolicy==null||selectors.approvalsReviewer==null||
     selectors.permissions==null&&selectors.sandbox==null))throw permissionsRequired();
  const params={...selectors,model:native.model??selectors.model,threadId:id,excludeTurns:true};
  return {params,check(result){
   if(result?.thread?.id!==id||expected&&!matchesNativeResponse(expected,result))throw permissionsRequired();
  }};
 }
 async idleThread(id,send,loaded,{allowFailedTurn=false}={}){
  const native=object(object(await send('thread/read',{threadId:id,includeTurns:false})).thread);
  const head=await send('thread/turns/list',{threadId:id,limit:1,sortDirection:'desc',itemsView:'notLoaded'});
  const queue=await send('thread/queue/list',{threadId:id,limit:1});
  // Codex retains systemError after a failed turn, including a final HTTP 409
  // from the shared source. That marker is stale state, not running work, so a
  // cold reload of the same thread may take over once nothing else is pending.
  const failedThread=native.status?.type==='systemError';
  const failedTurn=Array.isArray(head?.data)&&head.data.length===1&&head.data[0]?.status==='failed';
  const finishedWithError=allowFailedTurn&&failedThread&&failedTurn;
  if(native.id!==id||(!['idle','notLoaded'].includes(native.status?.type)&&!finishedWithError)||
     !Array.isArray(head?.data)||head.data.some(turn=>!['completed','failed','interrupted'].includes(turn.status))||
     !Array.isArray(queue?.data)||queue.data.length||queue.nextCursor!==null)throw Error(failedThread&&!finishedWithError?
      '原会话仍停在上一次失败的状态，暂不能切换额度。':'原生会话尚未空闲，暂不能切换额度。');
  if(loaded){
   const terminals=await send('thread/backgroundTerminals/list',{threadId:id,limit:1});
   if(!Array.isArray(terminals?.data)||terminals.data.length||terminals.nextCursor!==null)throw Error('原会话的后台终端仍在运行或状态未知，暂不能切换额度。');
  }
  return native;
 }
 async unloadIdle(id,send,clients,params,check){
  for(const client of clients){
   if(this.closedClients.has(client))continue;
   const {status}=await client('thread/unsubscribe',{threadId:id});
   if(!['unsubscribed','notSubscribed','notLoaded'].includes(status))throw fail();
  }
  if(await this.isLoaded(id,send)){
   // The native server may retain an idle thread after the last unsubscribe.
   // Request zero idle retention on one temporary resume of this same ID.
   // Other subscribers or a live task prevent replacement inside the server.
   const temporary=await send('thread/resume',{...params,config:{...object(params.config),thread_unload_delay_secs:0}});
   try{check(temporary);}finally{
    const {status}=await send('thread/unsubscribe',{threadId:id});
    if(status!=='unsubscribed'&&status!=='notLoaded')throw fail();
   }
   const deadline=Date.now()+2200;
   while(await this.isLoaded(id,send)){
    if(Date.now()>=deadline)throw Error('原生应用中的其他连接仍在使用此会话。本次发送尚未开始。');
    await new Promise(resolve=>setTimeout(resolve,50));
   }
  }
 }
 async restoreIdleThread(id,base,send,desktop){
  const route=await this.read(id);
  if(!route&&await this.read(id,'.personal')===base)return {restored:true};
  if(route!==base)throw fail();
  // A lost load reply elsewhere cannot invalidate this thread's known route.
  // Keep uncertain/unproved loads fenced, while allowing a proven idle thread
  // (including a restore already in progress) to return to its native endpoint.
  if(this.unknownLoad||this.uncertainLoads.has(id))throw fail();
  const requested=()=>this.shouldRestore(id,base,desktop);
  const loaded=await this.isLoaded(id,send);
  const native=await this.idleThread(id,send,loaded,{allowFailedTurn:true});
  if(loaded){
   const clients=[...(this.subscribers.get(id)??[])].filter(client=>!this.closedClients.has(client));
   if(this.bound.get(id)!==base&&this.restoring.get(id)!==base)throw fail();
   const {params,check}=await this.personalResume(id,native);
   if(!await requested())throw selectionChanged();
   this.restoring.set(id,base);
   // From the first unsubscribe onward, the old source can no longer be
   // attested. The pending record keeps new turns fenced through any failure.
   this.bound.delete(id);
   await this.unloadIdle(id,send,clients,params,check);
   // Only a confirmed cold load can restore the configured original endpoint.
   const returning=await requested();
   const target=returning?params:{...params,modelProvider:'openai',config:{...object(params.config),openai_base_url:base}};
   let rejoined=false;
   for(const client of clients){
    if(this.closedClients.has(client))continue;
    check(await client('thread/resume',target));rejoined=true;
    if(returning)this.rememberPersonal(id,client);
   }
   if(!returning){
    if(rejoined)this.bound.set(id,base);
    this.restoring.delete(id);throw selectionChanged();
   }
  }else if(!await requested())throw selectionChanged();
  await rename(this.file(id),this.file(id)+'.personal');
  this.bound.delete(id);this.subscribers.delete(id);this.detaching.delete(id);this.restoring.delete(id);this.awaitingPermissions.delete(id);
  for(const suffix of ['.device','.restore-personal'])await unlink(this.file(id)+suffix).catch(error=>{if(error.code!=='ENOENT')throw error;});
  return {restored:true};
 }
 async adopt(id,base,send){
  nativeRouteBase(base);
  if(await this.read(id))return false;
  const thread=object(object(await send('thread/read',{threadId:id,includeTurns:false})).thread);
  const parent=object(object(object(thread.source).subAgent).thread_spawn).parent_thread_id;
  if(thread.id!==id||typeof parent!=='string'||parent===id||!await this.proof(parent,base))return false;
  await this.register(id,base);this.bound.set(id,base);return true;
 }
 async proof(id,base){return !this.uncertainLoads.has(id)&&nativeRouteBase(base)===await this.read(id)&&this.bound.get(id)===base;}
 request(method,value,send,requiredBase,desktopHistory=false,desktop=false){
  if(!requiresNativeThreadRouting(method)){if(requiredBase)throw fail();return send(method,value);}
  // GUI and backend operations share a queue only for the same native thread.
  // A slow load/admission must not hold unrelated threads behind its deadline.
  return this.enqueue(object(value).threadId,async()=>{
   let dispatched=false;
   try{return await this.execute(method,value,async(name,params)=>{if(name===method||name==='thread/settings/update')dispatched=true;return send(name,params);},requiredBase,desktopHistory,send,desktop);}
   catch(error){
    // A rejected permission restore may load the thread, but never submits a
    // turn. Keep UW's explicit permission recovery available in that case.
    if(!dispatched||method==='thread/resume'&&error.reason==='native-permissions-required')error.delivery='not-sent';
    else if(!Number.isInteger(error.code))error.delivery='unknown';
    throw error;
   }
  });
 }
 async execute(method,value,send,requiredBase,desktopHistory,client,desktop){
  let original=object(value);const id=original.threadId;
  if(requiredBase)nativeRouteBase(requiredBase);
  let saved=typeof id==='string'?await this.read(id):null,retired=null;
  // Settings on a loaded runtime do not send inference or change its network
  // route. Check inside this shared gate so a pending personal restore cannot
  // unload a running thread merely because UW is reading its permissions.
  const settingsRead=method==='thread/resume'&&original.excludeTurns===true&&Object.keys(original).every(k=>k==='threadId'||k==='excludeTurns');
  const hotSettings=!requiredBase&&!desktopHistory&&typeof id==='string'&&(settingsRead||method==='thread/settings/update')&&await this.isLoaded(id,client);
  // A targeted steer writes to the running turn. Native Codex rejects a stale
  // turn ID, and a registered route still needs its original proof below.
  const targetedSteer=method==='turn/steer'&&typeof original.expectedTurnId==='string'&&original.expectedTurnId.length>0;
  if(typeof id==='string'&&sourceOperations.has(method)&&!hotSettings&&!targetedSteer){
   if(saved&&await this.shouldRestore(id,saved,desktop)){
    if(requiredBase)throw fail();
    await this.restoreIdleThread(id,saved,client,desktop);saved=null;
   }
   if(!saved&&!requiredBase){
    retired=await this.read(id,'.personal');
    if(retired){
     if(object(original.config).openai_base_url===retired){
      const config={...original.config};delete config.openai_base_url;
      value=original={...original,config};
     }
     // A loaded thread can belong to the backend alone. The native window
     // needs its own subscription to receive the turn it is about to start.
     if(method!=='thread/resume'&&!this.personalSubscribers.get(id)?.has(client)&&(desktop||!await this.isLoaded(id,client))){
      const native=object(object(await client('thread/read',{threadId:id,includeTurns:false})).thread);
      const {params,check}=await this.personalResume(id,native);
      check(await client('thread/resume',params));this.rememberPersonal(id,client);
     }
    }
   }
  }
  if(saved&&requiredBase&&saved!==requiredBase)throw fail();
  const base=saved??requiredBase;
  let params=value,cold=false,recoveringHot=false,recoveringPending=false,expected,native,personalClients;
  if(base&&!hotSettings){
   if(!managedOperations.has(method))throw Error('此原生操作尚未验证主机推理路由，未执行；原会话与当前任务保持不变。');
   if(this.uncertainLoads.has(id)||this.unknownLoad&&!(typeof id==='string'&&await this.proof(id,base)))throw fail();
   if(method==='thread/start'||method==='thread/resume'||method==='thread/fork'){
    if(method==='thread/resume'&&original.history!=null)throw fail();
    if(method!=='thread/start'){
     // The native process is new and all loading entrances are gated. A hot
     // unproved thread cannot be repaired by a config-ignoring resume.
     const loaded=await this.isLoaded(id,send);
     if(loaded&&!await this.proof(id,base)){
      if(!saved&&requiredBase&&method==='thread/resume'&&(this.personalSubscribers.get(id)?.size||this.codexHome)){
       personalClients=new Set(this.personalSubscribers.get(id));
      }else{
       if(this.awaitingPermissions.get(id)!==base)throw fail();
       if(method==='thread/resume'&&(desktopHistory||Object.keys(original).every(k=>k==='threadId'||k==='excludeTurns'))){
        native=object(object(await send('thread/read',{threadId:id,includeTurns:false})).thread);
        const pending=await this.resumeRecord(id);
        expected=native.id===id?await persistedNativePermissions(native,this.codexHome):null;
        if(!permissionsFullyReported(expected)||expected.fingerprint!==pending?.pendingPermissions)throw permissionsRequired();
        recoveringPending=true;
       }else{
        if(!(method==='thread/resume'&&requiredBase&&original.permissions!=null&&original.approvalPolicy!=null&&original.approvalsReviewer!=null))throw permissionsRequired();
        recoveringHot=true;
       }
      }
     }
     cold=!loaded||!!personalClients||this.detaching.has(id);if(cold)this.bound.delete(id);
    }
    const config=object(original.config);
    if(original.modelProvider&&original.modelProvider!=='openai'||config.model_provider&&config.model_provider!=='openai'||Object.keys(config).some(k=>k==='model_providers'||k.startsWith('model_providers.'))||original.predictionMode)throw fail();
    if(method==='thread/resume'){
     const view=desktopHistory&&original.history==null;
     const record=view&&!cold?null:await this.resumeRecord(id);
     let savedOptions=record?.params??null;
     if(recoveringPending)savedOptions={...savedOptions,...expected.params};
     if(cold){
      native=object(object(await send('thread/read',{threadId:id,includeTurns:false})).thread);
      if(native.id!==id||original.path!=null&&original.path!==native.path||original.history!=null)throw fail();
      const explicit=!view&&(original.permissions!=null||original.sandbox!=null);
      if(explicit&&record?.pendingPermissions&&!(requiredBase&&original.permissions!=null&&original.approvalPolicy!=null&&original.approvalsReviewer!=null))throw permissionsRequired();
      if(!explicit){
       expected=await persistedNativePermissions(native,this.codexHome);
       if(record?.pendingPermissions&&expected?.fingerprint!==record.pendingPermissions)throw permissionsRequired();
       if(!expected&&(this.codexHome!=null||Object.hasOwn(native,'path')||savedOptions?.approvalPolicy==null||savedOptions?.approvalsReviewer==null))throw permissionsRequired();
       if(expected){
        const name=expected.actual.profile?.id;
        if(name&&!name.startsWith(':')){
         const definition=object(object(await send('config/read',{cwd:expected.actual.cwd})).config).permissions?.[name];
         if(!definition||(definition.extends??null)!==expected.actual.profile.extends)throw permissionsRequired();
        }
        savedOptions={model:native.model,...expected.params};
       }
      }
     }
     if(view){
      // A desktop window rejoining for history supplies its own startup defaults.
      // The native process owns hot settings. Only the recorded selectors can
      // restore them after restart. Never apply the window's defaults here.
      if(original.path!=null&&!cold){
       const current=object(object(await send('thread/read',{threadId:id,includeTurns:false})).thread);
       if(current.id!==id||current.path!==original.path)throw fail();
      }
      params={...savedOptions,threadId:id};
      for(const key of ['excludeTurns','initialTurnsPage','path'])if(original[key]!=null)params[key]=original[key];
     }else{
      if(!cold&&!recoveringHot&&(resumeKeys.some(k=>original[k]!=null&&JSON.stringify(original[k])!==JSON.stringify(savedOptions?.[k]))||Object.entries(config).some(([k,v])=>permissionConfigKeys.some(p=>k===p||k.startsWith(p+'.'))&&JSON.stringify(v)!==JSON.stringify(object(savedOptions?.config)[k]))))throw Error('原会话已加载；请通过原生模型或权限设置应用更改，未把本次恢复当作设置已生效。');
      params={...mergeSelectors(savedOptions,original),config:{...object(savedOptions?.config),...config}};
     }
     if(cold&&!expected&&params.sandbox==null&&params.permissions==null&&!Object.keys(object(params.config)).some(k=>['permissions_profile','sandbox_mode','default_permissions'].includes(k)))throw permissionsRequired();
     if((cold||!view)&&params.model==null){
      native??=object(object(await send('thread/read',{threadId:id,includeTurns:false})).thread);
      if(native.id!==id)throw fail();if(typeof native.model==='string')params.model=native.model;
     }
    }
    // Codex reads idle retention when loading the runtime. Let the last
    // subscriber detach and rejoin before releasing the shared endpoint.
    params={...params,modelProvider:'openai',config:{...object(params?.config),openai_base_url:base,thread_unload_delay_secs:1}};
    if(method==='thread/resume'){
     if(recoveringHot){
      if(original.path!=null||original.sandbox!=null||Object.keys(config).some(k=>permissionConfigKeys.some(prefix=>k===prefix||k.startsWith(prefix+'.'))))throw fail();
      await send('thread/settings/update',{threadId:id,permissions:original.permissions,approvalPolicy:original.approvalPolicy,approvalsReviewer:original.approvalsReviewer});
     }
     if(personalClients){
      const idle=await this.idleThread(id,client,true,{allowFailedTurn:true});
      const personal=await this.personalResume(id,idle);
      // Snapshot before unsubscribe: native thread/closed also clears the live set.
      try{
       await this.unloadIdle(id,client,personalClients,personal.params,personal.check);
       await this.register(id,base);
      }catch(error){
       // Before registration every detached window still belongs to the personal route.
       if(!await this.read(id)){
        for(const peer of personalClients){
         if(this.closedClients.has(peer))continue;
         personal.check(await peer('thread/resume',personal.params));this.rememberPersonal(id,peer);
        }
       }
       throw error;
      }
      this.rejoining.set(id,personalClients);
     }else await this.register(id,base);
     // A native load can persist a re-resolved permission profile. Keep the
     // original fingerprint through a mismatch, a lost reply or a process exit.
     if(expected)await this.saveResumeOptions(id,params,expected.fingerprint);
    }
   }else if(!['thread/unsubscribe','thread/archive','thread/unarchive','thread/delete'].includes(method)&&!await this.proof(id,base))throw fail();
  }
  let result;try{result=await send(method,params);}catch(e){if(e.uncertain&&['thread/start','thread/resume','thread/fork','thread/unarchive'].includes(method)){
   // A path/history load may resolve to a different native ID. Do not allow
   // an old attestation to restore that potentially affected thread.
   if(typeof id==='string'&&original.path==null&&original.history==null)this.uncertainLoads.add(id);
   else this.unknownLoad=true;
  }throw e;}
  if(base&&!hotSettings&&['thread/start','thread/resume','thread/fork'].includes(method)){
   const returned=object(object(result).thread).id;
   if(typeof returned!=='string'||method==='thread/resume'&&returned!==id||object(result).modelProvider!=='openai')throw fail();
   if(recoveringHot&&(result.activePermissionProfile?.id!==original.permissions||result.approvalsReviewer!==original.approvalsReviewer||JSON.stringify(result.approvalPolicy)!==JSON.stringify(original.approvalPolicy)))throw permissionsRequired();
   if(expected){
    this.awaitingPermissions.set(id,base);
    if(!matchesNativeResponse(expected,result))throw permissionsRequired();
    if(!permissionsFullyReported(expected)){
     // Managed profiles can contain path rules absent from the public response.
     await send('thread/settings/update',{threadId:id,approvalPolicy:result.approvalPolicy});
     const applied=await persistedNativePermissions(native,this.codexHome,expected.stamp);
     if(applied?.fingerprint!==expected.fingerprint)throw permissionsRequired();
    }
   }
   await this.register(returned,base);
   if(method!=='thread/resume'||cold||recoveringHot||recoveringPending){
    await this.saveResumeOptions(returned,{...params,approvalPolicy:result.approvalPolicy??params.approvalPolicy,approvalsReviewer:result.approvalsReviewer??params.approvalsReviewer});
   }
   this.personalSubscribers.delete(returned);this.bound.set(returned,base);this.awaitingPermissions.delete(returned);
   if(!this.closedClients.has(client)){
    const clients=this.subscribers.get(returned)??new Set();clients.add(client);this.subscribers.set(returned,clients);this.detaching.delete(returned);
   }else if(!this.subscribers.has(returned))this.detaching.add(returned);
   const peers=this.rejoining.get(returned);
   if(peers){
    for(const peer of peers){
     if(peer!==client&&!this.closedClients.has(peer)){
      try{
       const joined=await peer('thread/resume',{threadId:returned,excludeTurns:true});
       if(joined?.thread?.id!==returned)throw fail();
      }catch(error){if(!this.closedClients.has(peer))throw error;}
      if(!this.closedClients.has(peer)){
       const clients=this.subscribers.get(returned)??new Set();clients.add(peer);this.subscribers.set(returned,clients);this.detaching.delete(returned);
      }
     }
     peers.delete(peer);
    }
    this.rejoining.delete(returned);
   }
  }
  if(base&&['turn/start','thread/settings/update'].includes(method)){
   const previous=await this.resumeOptions(id),next=mergeSelectors(previous,Object.fromEntries(resumeKeys.filter(k=>original[k]!==undefined).map(k=>[k,original[k]])));
   if(original.sandboxPolicy!=null){
    // Leave the next cold load to the native thread's applied permissions.
    await unlink(this.file(id)+'.resume').catch(e=>{if(e.code!=='ENOENT')throw e;});
   }else if(previous!==null||(original.approvalPolicy!=null&&(original.permissions!=null||original.sandbox!=null))){
    // An accepted explicit selector plus approval policy can restore a lost
    // snapshot. A model-only update or an ordinary turn cannot supply defaults.
    await this.saveResumeOptions(id,next);
   }
  }
  if(!base&&['thread/start','thread/resume','thread/fork'].includes(method)&&typeof result?.thread?.id==='string')this.rememberPersonal(result.thread.id,client);
  if(method==='thread/unsubscribe')this.detachPersonal(id,client);
  if(method==='thread/delete'||method==='thread/archive')this.nativeThreadClosed(id);
  // Only the final subscriber may race a delayed native unload.
  if(base&&method==='thread/unsubscribe')this.detach(id,this.subscribers.get(id),client);
  if(method==='thread/delete'){this.rejoining.delete(id);this.subscribers.delete(id);this.bound.delete(id);this.detaching.delete(id);this.awaitingPermissions.delete(id);}
  return result;
 }
}
