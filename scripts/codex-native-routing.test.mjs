import {afterEach,it,expect,vi} from 'vitest';
import {mkdtemp,rm,mkdir,appendFile,writeFile,readFile,unlink,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const clean=[];afterEach(async()=>{for(const f of clean.splice(0))await f();});
const base='http://127.0.0.1:43210/'+ 'a'.repeat(43)+'/v1';
async function setup(persisted=false){
 const directory=await mkdtemp(join(tmpdir(),'native-routing-'));clean.push(()=>rm(directory,{recursive:true,force:true}));
 const {NativeThreadRouting}=await import('./codex-native-routing.mjs');
 const router=new NativeThreadRouting({directory,codexHome:persisted?directory:undefined});const loaded=new Map(),calls=[];
 const send=async(method,params)=>{calls.push({method,params});if(method==='thread/loaded/list')return {data:[...loaded.keys()],nextCursor:null};
 if(method==='thread/resume'||method==='thread/start'){const id=params.threadId??'new';if(!loaded.has(id))loaded.set(id,params.config?.openai_base_url??'personal');return {thread:{id},model:'fixture',modelProvider:'openai',cwd:'/work',approvalPolicy:params.approvalPolicy??'on-request',approvalsReviewer:params.approvalsReviewer??'user'};}
 if(method==='thread/read')return {thread:{id:params.threadId,model:'fixture'}};
 if(method==='thread/unsubscribe'){loaded.delete(params.threadId);return {status:'unsubscribed'};}return {accepted:true};};
 return {directory,router,loaded,calls,send,NativeThreadRouting};
}
it('restores a persisted route when GUI wins the resume race after process restart',async()=>{
 const f=await setup();await f.router.register('original',base);
 const router=new f.NativeThreadRouting({directory:f.directory,codexHome:f.router.codexHome});
 const input={threadId:'original',excludeTurns:true,sandbox:'workspace-write',approvalPolicy:'on-request'};
 await Promise.all([router.request('thread/resume',input,f.send),router.request('thread/resume',input,f.send,base)]);
 expect(f.loaded.get('original')).toBe(base);expect(await router.proof('original',base)).toBe(true);
 expect(f.calls.filter(c=>c.method==='thread/resume').every(c=>c.params.approvalPolicy==='on-request')).toBe(true);
});
it('keeps a persisted route through same-process unloading and reloading',async()=>{
 const f=await setup();await f.router.request('thread/start',{sandbox:'workspace-write'},f.send,base);
 await f.router.request('thread/unsubscribe',{threadId:'new'},f.send);
 await f.router.request('thread/resume',{threadId:'new'},f.send);
 expect(f.loaded.get('new')).toBe(base);expect(await f.router.proof('new',base)).toBe(true);expect(f.calls.at(-1).params.sandbox).toBe('workspace-write');
});
it('does not pretend a hot unbound thread accepted routing configuration',async()=>{
 const f=await setup();f.loaded.set('existing','personal');
 await expect(f.router.request('thread/resume',{threadId:'existing'},f.send,base)).rejects.toThrow(/原生/);
 expect(f.loaded.get('existing')).toBe('personal');expect(await f.router.proof('existing',base)).toBe(false);
});
it('does not alter personal sessions, and prevents registered sends before routing proof',async()=>{
 const f=await setup();const personal={threadId:'personal',approvalPolicy:'untrusted',config:{custom:1}};
 await f.router.request('thread/resume',personal,f.send);expect(f.calls.at(-1).params).toEqual(personal);
 await f.router.register('managed',base);
 await expect(f.router.request('thread/queue/add',{threadId:'managed'},f.send)).rejects.toThrow();
 expect(f.calls.some(c=>c.method==='thread/queue/add')).toBe(false);
});
it('does not persist or attest a failed native creation, or allow route replacement',async()=>{
 const f=await setup();await expect(f.router.request('thread/start',{},async()=>{throw Error('native failure');},base)).rejects.toThrow('native failure');
 expect(await f.router.proof('new',base)).toBe(false);
 await f.router.register('existing',base);await expect(f.router.register('existing',base.replace('43210','43211'))).rejects.toThrow();
});
it('another native client may keep a routed thread loaded after unsubscribe',async()=>{
 const f=await setup();await f.router.request('thread/start',{sandbox:'workspace-write'},f.send,base);
 await f.router.request('thread/unsubscribe',{threadId:'new'},async()=>({status:'unsubscribed'}));
 await f.router.request('thread/resume',{threadId:'new'},f.send);
 expect(f.loaded.get('new')).toBe(base);
});
it('adopts a native child only from a proven parent in native RPC metadata',async()=>{
 const f=await setup();await f.router.request('thread/start',{sandbox:'workspace-write'},f.send,base);
 const read=async()=>({thread:{id:'child',source:{subAgent:{thread_spawn:{parent_thread_id:'new'}}}}});
 expect(await f.router.adopt('child',base,read)).toBe(true);expect(await f.router.proof('child',base)).toBe(true);
 expect(await f.router.adopt('forged',base,read)).toBe(false);
});
it('blocks later loading after an uncertain native loading result',async()=>{
 const f=await setup();await expect(f.router.request('thread/resume',{threadId:'personal'},async()=>{throw Object.assign(Error('timeout'),{uncertain:true});})).rejects.toThrow('timeout');
 await expect(f.router.request('thread/resume',{threadId:'personal'},f.send,base)).rejects.toThrow();expect(f.calls).toEqual([]);
});
it('keeps existing Mini turns usable after an unrelated loading timeout',async()=>{
 const f=await setup();await f.router.request('thread/start',{sandbox:'workspace-write'},f.send,base);
 await expect(f.router.request('thread/resume',{threadId:'personal'},async()=>{throw Object.assign(Error('timeout'),{uncertain:true});})).rejects.toMatchObject({delivery:'unknown'});
 expect(await f.router.proof('new',base)).toBe(true);
 await expect(f.router.request('turn/start',{threadId:'new'},f.send)).resolves.toEqual({accepted:true});
});
it('admits a second pool thread while another thread is still awaiting native admission',async()=>{
 const f=await setup();
 await f.router.request('thread/resume',{threadId:'first',sandbox:'workspace-write'},f.send,base);
 await f.router.request('thread/resume',{threadId:'second',sandbox:'workspace-write'},f.send,base);
 let entered,release;
 const started=new Promise(resolve=>entered=resolve),held=new Promise(resolve=>release=resolve);
 const send=async(method,params)=>{
  if(method==='turn/start'&&params.threadId==='first'){entered();await held;}
  return f.send(method,params);
 };
 const first=f.router.request('turn/start',{threadId:'first'},send,base);
 await started;
 let secondDone=false;
 const second=f.router.request('turn/start',{threadId:'second'},send,base).then(result=>{secondDone=true;return result;});
 try{await expect.poll(()=>secondDone,{timeout:300}).toBe(true);}
 finally{release();await Promise.all([first,second]);}
 expect(await f.router.proof('first',base)).toBe(true);
 expect(await f.router.proof('second',base)).toBe(true);
});
it('does not fence an unrelated new pool thread after a known thread load times out',async()=>{
 const f=await setup();
 await expect(f.router.request('thread/resume',{threadId:'slow'},async()=>{throw Object.assign(Error('timeout'),{uncertain:true});})).rejects.toMatchObject({delivery:'unknown'});
 await expect(f.router.request('thread/start',{sandbox:'workspace-write'},f.send,base)).resolves.toMatchObject({thread:{id:'new'}});
 expect(await f.router.proof('new',base)).toBe(true);
 await expect(f.router.request('thread/resume',{threadId:'slow',sandbox:'workspace-write'},f.send,base)).rejects.toMatchObject({delivery:'not-sent'});
});
it('keeps native operations ordered within one thread while its admission is pending',async()=>{
 const f=await setup();await f.router.request('thread/start',{sandbox:'workspace-write'},f.send,base);
 let entered,release,calls=0;
 const started=new Promise(resolve=>entered=resolve),held=new Promise(resolve=>release=resolve);
 const send=async(method,params)=>{if(method==='turn/start'){calls++;if(calls===1){entered();await held;}}return f.send(method,params);};
 const first=f.router.request('turn/start',{threadId:'new'},send,base);await started;
 const next=f.router.request('turn/start',{threadId:'new'},send,base);
 await new Promise(resolve=>setImmediate(resolve));expect(calls).toBe(1);
 release();await Promise.all([first,next]);expect(calls).toBe(2);expect(f.router.tails.size).toBe(0);
});
it.each(['thread/guardianReview','thread/sample','thread/compact/start','review/start','thread/realtime/start','thread/unknown/new'])('rejects unsupported managed inference %s before dispatch',async(method)=>{
 const f=await setup();await f.router.request('thread/start',{sandbox:'workspace-write'},f.send,base);f.calls.length=0;
 await expect(f.router.request(method,{threadId:'new'},f.send)).rejects.toMatchObject({delivery:'not-sent'});expect(f.calls).toEqual([]);
});
it('marks failed persistence after native creation as unknown, not retryable',async()=>{
 const f=await setup();f.router.register=async()=>{throw Error('disk failure');};
 await expect(f.router.request('thread/start',{},f.send,base)).rejects.toMatchObject({delivery:'unknown'});
 expect(f.calls.filter(c=>c.method==='thread/start')).toHaveLength(1);
});
it('does not recreate unknown permission selectors on an ordinary subsequent turn',async()=>{
 const f=await setup();await f.router.request('thread/start',{sandbox:'workspace-write'},f.send,base);
 await f.router.request('turn/start',{threadId:'new',sandboxPolicy:{type:'readOnly'}},f.send);
 await f.router.request('turn/start',{threadId:'new'},f.send);expect(await f.router.resumeOptions('new')).toBeNull();
 const restarted=new f.NativeThreadRouting({directory:f.directory,codexHome:f.router.codexHome});f.loaded.clear();
 await expect(restarted.request('thread/resume',{threadId:'new'},f.send)).rejects.toMatchObject({delivery:'not-sent'});
 await expect(restarted.request('thread/resume',{threadId:'new',sandbox:'read-only'},f.send)).resolves.toMatchObject({thread:{id:'new'}});
});
it('rejects unverifiable hot permission profile and default-selector changes',async()=>{
 const f=await setup();await f.router.request('thread/start',{config:{permissions_profile:'original-profile'}},f.send,base);
 await expect(f.router.request('thread/resume',{threadId:'new',config:{permissions_profile:'different-profile'}},f.send)).rejects.toMatchObject({delivery:'not-sent'});
 await expect(f.router.request('thread/resume',{threadId:'new',sandbox:'danger-full-access'},f.send)).rejects.toMatchObject({delivery:'not-sent'});
});
it('restores a legacy thread with its explicit named profile and retains it across restart',async()=>{
 const f=await setup();await f.router.register('original',base);
 await f.router.request('thread/resume',{threadId:'original',permissions:':workspace',approvalPolicy:'on-request'},f.send);
 f.loaded.clear();const restarted=new f.NativeThreadRouting({directory:f.directory,codexHome:f.router.codexHome});
 await restarted.request('thread/resume',{threadId:'original',permissions:null},f.send);
 expect(f.calls.at(-1).params).toMatchObject({threadId:'original',permissions:':workspace',approvalPolicy:'on-request'});
 expect(f.calls.at(-1).params.sandbox).toBeUndefined();expect(await restarted.proof('original',base)).toBe(true);
});
it('preserves an explicit native profile change without replaying the obsolete sandbox selector',async()=>{
 const f=await setup();await f.router.request('thread/start',{sandbox:'workspace-write'},f.send,base);
 await f.router.request('thread/settings/update',{threadId:'new',permissions:':read-only',approvalPolicy:'on-request',approvalsReviewer:'user'},f.send);
 f.loaded.clear();const restarted=new f.NativeThreadRouting({directory:f.directory,codexHome:f.router.codexHome});
 await restarted.request('thread/resume',{threadId:'new'},f.send);
 expect(f.calls.at(-1).params).toMatchObject({permissions:':read-only',approvalPolicy:'on-request'});
 expect(f.calls.at(-1).params.sandbox).toBeUndefined();
});
it('rejects a hot named profile override instead of pretending the native resume applied it',async()=>{
 const f=await setup();await f.router.request('thread/start',{permissions:':workspace'},f.send,base);
 await expect(f.router.request('thread/resume',{threadId:'new',permissions:':danger-full-access'},f.send)).rejects.toMatchObject({delivery:'not-sent'});
});
it('lets an explicit cold legacy sandbox selector replace a saved named profile',async()=>{
 const f=await setup();await f.router.request('thread/start',{permissions:':read-only'},f.send,base);
 f.loaded.clear();const restarted=new f.NativeThreadRouting({directory:f.directory,codexHome:f.router.codexHome});
 await restarted.request('thread/resume',{threadId:'new',sandbox:'workspace-write'},f.send);
 expect(f.calls.at(-1).params.sandbox).toBe('workspace-write');expect(f.calls.at(-1).params.permissions).toBeUndefined();
});
it('keeps the named profile when a native turn supplies a null sandbox policy',async()=>{
 const f=await setup();await f.router.request('thread/start',{permissions:':read-only',approvalPolicy:'on-request'},f.send,base);
 await f.router.request('turn/start',{threadId:'new',permissions:null,sandboxPolicy:null},f.send);
 f.loaded.clear();const restarted=new f.NativeThreadRouting({directory:f.directory,codexHome:f.router.codexHome});
 await restarted.request('thread/resume',{threadId:'new'},f.send);
 expect(f.calls.at(-1).params).toMatchObject({permissions:':read-only',approvalPolicy:'on-request'});
});
it('continues a proven hot thread after a turn invalidates its cold-resume selectors',async()=>{
 const f=await setup();await f.router.request('thread/start',{permissions:':workspace',approvalPolicy:'on-request'},f.send,base);
 await f.router.request('turn/start',{threadId:'new',sandboxPolicy:{type:'readOnly'}},f.send);
 await expect(f.router.request('thread/resume',{threadId:'new'},f.send,base)).resolves.toMatchObject({thread:{id:'new'}});
 expect(await f.router.resumeOptions('new')).toBeNull();
 await expect(f.router.request('thread/resume',{threadId:'new',permissions:':danger-full-access'},f.send,base)).rejects.toMatchObject({delivery:'not-sent'});
 f.loaded.clear();const restarted=new f.NativeThreadRouting({directory:f.directory,codexHome:f.router.codexHome});
 await expect(restarted.request('thread/resume',{threadId:'new'},f.send,base)).rejects.toMatchObject({delivery:'not-sent'});
});
it('restores cold selectors after an explicit successful permission and approval update',async()=>{
 const f=await setup();await f.router.request('thread/start',{permissions:':workspace'},f.send,base);
 await f.router.request('turn/start',{threadId:'new',sandboxPolicy:{type:'readOnly'}},f.send);
 await f.router.request('thread/settings/update',{threadId:'new',permissions:':read-only',approvalPolicy:'on-request',approvalsReviewer:'user'},f.send);
 f.loaded.clear();const restarted=new f.NativeThreadRouting({directory:f.directory,codexHome:f.router.codexHome});
 await restarted.request('thread/resume',{threadId:'new'},f.send,base);
 expect(f.calls.at(-1).params).toMatchObject({permissions:':read-only',approvalPolicy:'on-request'});
 expect(f.calls.at(-1).params.sandbox).toBeUndefined();
});
it('does not recover missing selectors from a partial or failed settings update',async()=>{
 const f=await setup();await f.router.request('thread/start',{permissions:':workspace'},f.send,base);
 await f.router.request('turn/start',{threadId:'new',sandboxPolicy:{type:'readOnly'}},f.send);
 await f.router.request('thread/settings/update',{threadId:'new',model:'fixture'},f.send);
 await f.router.request('thread/settings/update',{threadId:'new',permissions:':read-only'},f.send);
 await f.router.request('thread/settings/update',{threadId:'new',approvalPolicy:'never'},f.send);
 await expect(f.router.request('thread/settings/update',{threadId:'new',permissions:':read-only',approvalPolicy:'on-request'},async()=>{throw Error('rejected');})).rejects.toThrow('rejected');
 expect(await f.router.resumeOptions('new')).toBeNull();
});

async function persistedThread(f, id, records, header={}){
 const {writeFile}=await import('node:fs/promises');
 await mkdir(join(f.directory,'sessions'),{recursive:true});
 const path=join(f.directory,'sessions','rollout-fixture-'+id+'.jsonl');
 const write=async entries=>writeFile(path,[{type:'session_meta',payload:{...header,id}},...entries].map(x=>JSON.stringify(x)+'\n').join(''),{mode:0o600});
 await write(records);
 const send=async(method,params)=>{
  if(method==='thread/read')return {thread:{id,model:'fixture',path}};
  if(method==='thread/settings/update')await appendFile(path,JSON.stringify(records.findLast(r=>r.payload?.thread_id===id))+'\n');
  return f.send(method,params);
 };
 return {send,write};
}
const readOnly={type:'managed',file_system:{type:'restricted',entries:[{path:{type:'special',value:{kind:'root'}},access:'read'}]},network:'restricted'};
function settingsRecord(id,profile,policy,reviewer='user'){
 return {type:'event_msg',payload:{type:'thread_settings_applied',thread_id:id,thread_settings:{model:'fixture',cwd:'/work',runtime_workspace_roots:['/work'],permission_profile:profile===':danger-full-access'?{type:'disabled'}:readOnly,active_permission_profile:{id:profile},approval_policy:policy,approvals_reviewer:reviewer}}};
}
it('uses the latest applied native settings even after a stale relay snapshot and quoted permission records',async()=>{
 const f=await setup(true),id='original',selected=settingsRecord(id,':read-only','on-request','auto_review');
 const fake=settingsRecord(id,':danger-full-access','never');
 const history=await persistedThread(f,id,[fake,selected,{type:'response_item',payload:{type:'message',content:[{text:JSON.stringify(fake)}]}}]);
 await f.router.register(id,base);await f.router.saveResumeOptions(id,{permissions:':danger-full-access',approvalPolicy:'never'});
 const send=async(method,params)=>{
  const result=await history.send(method,params);
  return method==='thread/resume'?{...result,approvalsReviewer:params.approvalsReviewer,approvalPolicy:params.approvalPolicy,activePermissionProfile:{id:params.permissions},sandbox:{type:'readOnly',networkAccess:false},runtimeWorkspaceRoots:['/work']}:result;
 };
 await f.router.request('thread/resume',{threadId:id},send,base);
 expect(f.calls.find(c=>c.method==='thread/resume').params).toMatchObject({permissions:':read-only',approvalPolicy:'on-request',approvalsReviewer:'auto_review'});
 expect(await f.router.proof(id,base)).toBe(true);
});
it.each(['response_item','event_msg'])('restores original settings past a large ordinal-bearing %s record',async type=>{
 const f=await setup(true),id='original';
 const selected=settingsRecord(id,':read-only','on-request');
 const output='x'.repeat(2600000);
 const history=await persistedThread(f,id,[selected,{
  timestamp:'2026-11-29T05:34:35.918Z',ordinal:395,type,
  payload:type==='response_item'?{type:'custom_tool_call_output',output}:{type:'item_completed',thread_id:id,item:{output}},
 }]);
 const {persistedNativePermissions}=await import('./codex-native-permissions.mjs');
 const {thread}=await history.send('thread/read',{threadId:id});
 const restored=await persistedNativePermissions(thread,f.directory);
 expect(restored.params).toEqual({model:'fixture',permissions:':read-only',approvalPolicy:'on-request',approvalsReviewer:'user',cwd:'/work',runtimeWorkspaceRoots:['/work']});
});
it('does not replace a large ordinal-bearing settings record with older permissions',async()=>{
 const f=await setup(true),id='original';
 const latest=settingsRecord(id,':read-only','on-request');
 latest.payload.thread_settings.cwd='/'+ 'x'.repeat(2600000);
 const history=await persistedThread(f,id,[settingsRecord(id,':danger-full-access','never'),{
  timestamp:'2026-11-29T05:34:35.918Z',ordinal:395,...latest,
 }]);
 const {persistedNativePermissions}=await import('./codex-native-permissions.mjs');
 const {thread}=await history.send('thread/read',{threadId:id});
 await expect(persistedNativePermissions(thread,f.directory)).rejects.toMatchObject({reason:'native-permissions-required'});
});
it('rejects inherited settings from a different thread before loading or registering a turn',async()=>{
 const f=await setup(true),id='child';
 const history=await persistedThread(f,id,[settingsRecord('parent',':danger-full-access','never')]);
 await expect(f.router.request('thread/resume',{threadId:id},history.send,base)).rejects.toMatchObject({delivery:'not-sent',reason:'native-permissions-required'});
 expect(f.calls.some(c=>c.method==='thread/resume')).toBe(false);
});
function forkHistory(id,readOnlyProfile=false){
 const applied=readOnlyProfile?settingsRecord(id,':read-only','on-request'):settingsRecord(id,':danger-full-access','never');
 const {thread_settings:settings}=applied.payload;
 if(!readOnlyProfile)delete settings.active_permission_profile;
 const context={type:'turn_context',payload:{cwd:settings.cwd,permission_profile:settings.permission_profile,active_permission_profile:settings.active_permission_profile,approval_policy:settings.approval_policy,approvals_reviewer:settings.approvals_reviewer,sandbox_policy:{type:readOnlyProfile?'read-only':'danger-full-access'}}};
 const header={forked_from_id:'parent',history_base:{thread_id:'parent'},runtime_workspace_roots:['/old']};
 return {applied,context,header};
}
it.each([true,false])('restores a fork from its own applied settings corroborated by later anonymous turns (named read-only: %s)',async named=>{
 const f=await setup(true),id='child';
 const {applied,context,header}=forkHistory(id,named);
 const history=await persistedThread(f,id,[settingsRecord('parent',':read-only','on-request'),applied,context,context],header);
 const send=async(method,params)=>{
  const result=await history.send(method,params);
  return method==='thread/resume'?{...result,activePermissionProfile:named?{id:':read-only'}:null,sandbox:named?{type:'readOnly',networkAccess:false}:{type:'dangerFullAccess'},runtimeWorkspaceRoots:['/work']}:result;
 };
 await f.router.request('thread/resume',{threadId:id},send,base);
 expect(f.calls.find(c=>c.method==='thread/resume').params).toMatchObject({threadId:id,...named?{permissions:':read-only',approvalPolicy:'on-request'}:{sandbox:'danger-full-access',approvalPolicy:'never'},approvalsReviewer:'user',runtimeWorkspaceRoots:['/work']});
 expect(await f.router.proof(id,base)).toBe(true);
});
it.each([
 ['ancestor checkpoint',{},'parent'],['missing checkpoint',{},null],
 ['changed approval',{approval_policy:'on-request'},'child'],['changed reviewer',{approvals_reviewer:'auto_review'},'child'],
 ['changed directory',{cwd:'/other'},'child'],['changed roots',{runtime_workspace_roots:[]},'child'],
 ['changed policy',{permission_profile:readOnly},'child'],['changed sandbox',{sandbox_policy:{type:'read-only'}},'child'],
 ['incomplete turn',{permission_profile:null},'child'],['foreign turn',{thread_id:'parent'},'child'],
 ['checkpoint superseded',{approval_policy:'on-request'},'child',true]
])('keeps an unconfirmed fork blocked before native dispatch: %s',async(_label,change,owner,allChanged)=>{
 const f=await setup(true),id='child';
 const {applied,context,header}=forkHistory(owner);
 const changed={...context,payload:{...context.payload,...change}};
 const history=await persistedThread(f,id,[...(owner?[applied]:[]),changed,allChanged?changed:context],header);
 await expect(f.router.request('thread/resume',{threadId:id},history.send,base)).rejects.toMatchObject({reason:'native-permissions-required',delivery:'not-sent'});
 expect(f.calls.some(c=>c.method==='thread/resume')).toBe(false);
});
it('revokes a previous hot proof and keeps a changed native policy blocked across a retry and restart',async()=>{
 const f=await setup(true),id='new',previous=settingsRecord(id,':read-only','on-request');
 const history=await persistedThread(f,id,[previous]);
 await f.router.request('thread/start',{permissions:':read-only'},f.send,base);f.loaded.clear();
 const changed=settingsRecord(id,':read-only','on-request');changed.payload.thread_settings.permission_profile={type:'disabled'};
 const send=async(method,params)=>{
  const result=await history.send(method,params);
  if(method!=='thread/resume')return result;
  await history.write([previous,changed]);
  return {...result,approvalsReviewer:'user',activePermissionProfile:{id:':read-only'},sandbox:{type:'readOnly',networkAccess:false}};
 };
 await expect(f.router.request('thread/resume',{threadId:id},send,base)).rejects.toThrow();
 expect(await f.router.proof(id,base)).toBe(false);
 await expect(f.router.request('turn/start',{threadId:id},send,base)).rejects.toMatchObject({delivery:'not-sent'});
 f.loaded.clear();const restarted=new f.NativeThreadRouting({directory:f.directory,codexHome:f.router.codexHome});
 await expect(restarted.request('thread/resume',{threadId:id},send,base)).rejects.toMatchObject({delivery:'not-sent',reason:'native-permissions-required'});
 expect(f.calls.filter(c=>c.method==='thread/resume')).toHaveLength(1);
});

it.each([{cwd:'/wrong'},{sandbox:{type:'dangerFullAccess'}},{runtimeWorkspaceRoots:['/elsewhere']}])('rejects a public resume response that disagrees with native settings (%j)',async override=>{
 const f=await setup(true),id='original',record=settingsRecord(id,':read-only','on-request');
 const history=await persistedThread(f,id,[record]);
 const send=async(method,params)=>{
  const result=await history.send(method,params);
  return method==='thread/resume'?{...result,approvalsReviewer:'user',activePermissionProfile:{id:':read-only'},sandbox:{type:'readOnly',networkAccess:false},runtimeWorkspaceRoots:['/work'],...override}:result;
 };
 await expect(f.router.request('thread/resume',{threadId:id},send,base)).rejects.toThrow();
 expect(await f.router.proof(id,base)).toBe(false);
});

it('keeps proof and avoids cold permission reads when a second native client remains subscribed',async()=>{
 const f=await setup(),id='new',second=(m,p)=>f.send(m,p);
 await f.router.request('thread/start',{sandbox:'read-only'},f.send,base);
 await f.router.request('thread/resume',{threadId:id},second,base);
 await f.router.request('thread/unsubscribe',{threadId:id},f.send);
 // The fake server only models one client; retain the real second subscription.
 f.loaded.set(id,base);f.calls.length=0;
 await f.router.request('thread/resume',{threadId:id},second,base,true);
 expect(f.calls.map(c=>c.method)).toEqual(['thread/loaded/list','thread/resume']);
 expect(await f.router.proof(id,base)).toBe(true);
});
it('denies proof until native acknowledges parameters with a fresh applied record',async()=>{
 const f=await setup(true),id='original',record=settingsRecord(id,':read-only','on-request');
 const history=await persistedThread(f,id,[record]);
 const send=async(method,params)=>{
  if(method==='thread/settings/update')return {};
  const result=await history.send(method,params);
  return method==='thread/resume'?{...result,approvalsReviewer:'user',activePermissionProfile:{id:':read-only'},sandbox:{type:'readOnly',networkAccess:false},runtimeWorkspaceRoots:['/work']}:result;
 };
 await expect(f.router.request('thread/resume',{threadId:id},send,base)).rejects.toThrow();
 await expect(f.router.request('thread/resume',{threadId:id},send,base)).rejects.toMatchObject({delivery:'not-sent',reason:'native-permissions-required'});
 expect(await f.router.proof(id,base)).toBe(false);
});
it('restores full access from the native response without rewriting unchanged settings',async()=>{
 const f=await setup(true),id='original',record=settingsRecord(id,':danger-full-access','never');
 const history=await persistedThread(f,id,[record]);
 const send=async(method,params)=>{
  if(method==='thread/settings/update')throw Error('Unnecessary permissions write');
  const result=await history.send(method,params);
  return method==='thread/resume'?{...result,activePermissionProfile:{id:':danger-full-access'},sandbox:{type:'dangerFullAccess'},runtimeWorkspaceRoots:['/work']}:result;
 };
 await f.router.request('thread/resume',{threadId:id,excludeTurns:true},send,base);
 expect(await f.router.proof(id,base)).toBe(true);
 expect((await f.router.resumeRecord(id)).pendingPermissions).toBeUndefined();
});
it.each([false,true])('recovers a pending full-access resume only when original permissions still agree (changed=%s)',async changed=>{
 const f=await setup(true),id='original',record=settingsRecord(id,':danger-full-access','never');
 const history=await persistedThread(f,id,[record]);let interrupted=true;
 const send=async(method,params)=>{
  if(method==='thread/settings/update')throw Error('Unnecessary permissions write');
  const result=await history.send(method,params);
  return method==='thread/resume'?{...result,activePermissionProfile:{id:':danger-full-access'},sandbox:{type:'dangerFullAccess'},runtimeWorkspaceRoots:interrupted?[]:['/work']}:result;
 };
 await expect(f.router.request('thread/resume',{threadId:id},send,base)).rejects.toMatchObject({reason:'native-permissions-required'});
 expect(await f.router.proof(id,base)).toBe(false);interrupted=false;
 if(changed){
  await history.write([record,settingsRecord(id,':read-only','on-request')]);
  await expect(f.router.request('thread/resume',{threadId:id,excludeTurns:true},send,base)).rejects.toMatchObject({reason:'native-permissions-required'});
  expect(await f.router.proof(id,base)).toBe(false);
 }else{
  await f.router.request('thread/resume',{threadId:id,excludeTurns:true},send,base);
  expect(await f.router.proof(id,base)).toBe(true);
  expect((await f.router.resumeRecord(id)).pendingPermissions).toBeUndefined();
  await f.router.request('thread/queue/add',{threadId:id,input:[]},send,base);
  expect(f.calls.filter(c=>c.method==='thread/queue/add')).toHaveLength(1);
 }
});
it('does not substitute global approvals for a partial old selector snapshot',async()=>{
 const f=await setup(true),id='original';await f.router.register(id,base);
 await f.router.saveResumeOptions(id,{permissions:':danger-full-access'});
 await expect(f.router.request('thread/resume',{threadId:id},f.send,base)).rejects.toMatchObject({reason:'native-permissions-required',delivery:'not-sent'});
 expect(f.calls.some(c=>c.method==='thread/resume')).toBe(false);
});
it('will not re-resolve a saved selector when the native rollout has no permission evidence',async()=>{
 const f=await setup(true),id='original';await f.router.register(id,base);
 await f.router.saveResumeOptions(id,{permissions:'custom',approvalPolicy:'on-request',approvalsReviewer:'user'});
 const history=await persistedThread(f,id,[]);
 await expect(f.router.request('thread/resume',{threadId:id},history.send,base)).rejects.toMatchObject({reason:'native-permissions-required',delivery:'not-sent'});
 expect(f.calls.some(c=>c.method==='thread/resume')).toBe(false);
});

it('restores the original endpoint on the original idle thread and removes its persisted pooled route',async()=>{
 const f=await setup();let busy=true;
 const rpc=async(method,params)=>{
  if(method==='thread/read')return {thread:{id:params.threadId,model:'fixture',status:{type:busy?'active':'idle'}}};
  if(method==='thread/turns/list')return {data:busy?[{status:'inProgress'}]:[],nextCursor:null};
  if(method==='thread/queue/list'||method==='thread/backgroundTerminals/list')return {data:[],nextCursor:null};
  return f.send(method,params);
 };
 await f.router.request('thread/start',{sandbox:'read-only',approvalPolicy:'on-request'},rpc,base);
 await expect(f.router.restorePersonal('new',base,rpc)).rejects.toThrow();
 expect(f.loaded.get('new')).toBe(base);expect(await f.router.proof('new',base)).toBe(true);
 busy=false;
 await f.router.restorePersonal('new',base,rpc);
 expect(f.loaded.get('new')).toBe('personal');
 expect(await f.router.read('new')).toBeNull();
 await f.router.request('turn/start',{threadId:'new'},rpc);
 expect(f.loaded.get('new')).toBe('personal');
 const reopened=new f.NativeThreadRouting({directory:f.directory});
 expect(await reopened.read('new')).toBeNull();
});

it('subscribes a new native window before its first turn on a restored thread already loaded by the backend',async()=>{
 const f=await setup(),id='original';
 await f.router.register(id,base,'.personal');
 const selectors={approvalPolicy:'on-request',approvalsReviewer:'user',sandbox:'read-only'};
 await f.router.saveResumeOptions(id,selectors);
 f.loaded.set(id,'personal');
 const gui=(method,params)=>f.send(method,params);
 for(let i=0;i<2;i++)await f.router.request('turn/start',{threadId:id},gui,undefined,false,true);
 expect(f.calls.filter(c=>c.method==='thread/resume').map(c=>c.params)).toEqual([{...selectors,model:'fixture',threadId:id,excludeTurns:true}]);
 const events=f.calls.map(c=>c.method);
 expect(events.indexOf('thread/resume')).toBeLessThan(events.indexOf('turn/start'));
 expect(events.filter(method=>method==='turn/start')).toHaveLength(2);
});

it('restores a proven original route after an unrelated native resume times out',async()=>{
 const f=await setup();
 const rpc=async(method,params)=>{
  if(method==='thread/read')return {thread:{id:params.threadId,model:'fixture',status:{type:'systemError'}}};
  if(method==='thread/turns/list')return {data:[{status:'failed'}],nextCursor:null};
  if(method==='thread/queue/list'||method==='thread/backgroundTerminals/list')return {data:[],nextCursor:null};
  return f.send(method,params);
 };
 await f.router.request('thread/start',{sandbox:'read-only',approvalPolicy:'on-request',approvalsReviewer:'user'},rpc,base);
 await expect(f.router.request('thread/resume',{threadId:'other'},async()=>{throw Object.assign(Error('Native RPC outcome unknown'),{uncertain:true});})).rejects.toThrow();
 expect(await f.router.proof('new',base)).toBe(true);
 await expect(f.router.restorePersonal('new',base,rpc)).resolves.toEqual({restored:true});
 expect(f.loaded.get('new')).toBe('personal');
 await f.router.request('turn/start',{threadId:'new'},rpc,undefined,false,true);
 expect(f.calls.filter(c=>c.method==='turn/start')).toHaveLength(1);
});

async function originalWindow(){
 const f=await setup(),id='new',route=f.router.file(id),desktopState=join(f.directory,'native-desktop-presence.json');
 const state={threadStatus:'idle',head:'completed',queue:0,terminals:0};
 const rpc=async(method,params)=>{
  if(method==='thread/read')return {thread:{id,model:'fixture',status:{type:f.loaded.has(id)?state.threadStatus:'notLoaded'}}};
  if(method==='thread/turns/list')return {data:state.head?[{status:state.head}]:[],nextCursor:null};
  if(method==='thread/queue/list')return {data:Array(state.queue).fill({}),nextCursor:null};
  if(method==='thread/backgroundTerminals/list')return {data:Array(state.terminals).fill({}),nextCursor:null};
  return f.send(method,params);
 };
 await f.router.request('thread/start',{sandbox:'read-only',approvalPolicy:'on-request'},rpc,base);
 const write=(path,data)=>writeFile(path,JSON.stringify(data),{mode:0o600});
 const device=()=>write(route+'.device',{version:1,threadId:id,baseUrl:base,desktopState});
 const request=(method='turn/start',params={})=>f.router.request(method,{threadId:id,...params},rpc,undefined,method==='thread/resume',true);
 return {...f,rpc,id,route,desktopState,device,request,state,write};
}
it.each([false,true])('does not restore a thread while a native load may still target it (ambiguous path=%s)',async(ambiguous)=>{
 const f=await originalWindow();
 const params=ambiguous?{threadId:'other',path:'/unknown/native-history'}:{threadId:f.id,excludeTurns:true};
 await expect(f.router.request('thread/resume',params,async(method,params)=>{
  if(method==='thread/resume')throw Object.assign(Error('late native load'),{uncertain:true});
  return f.rpc(method,params);
 },ambiguous?undefined:base)).rejects.toThrow('late native load');
 const before=f.calls.filter(c=>c.method==='thread/unsubscribe').length;
 await expect(f.router.restorePersonal(f.id,base,f.rpc)).rejects.toThrow('尚未确认原生会话');
 expect(f.calls.filter(c=>c.method==='thread/unsubscribe')).toHaveLength(before);
 expect(f.loaded.get(f.id)).toBe(base);
});
it('delivers multiple appends to the active turn while a personal restore is pending',async()=>{
 const f=await originalWindow();
 await f.router.register(f.id,base,'.restore-personal');
 Object.assign(f.state,{threadStatus:'active',head:'inProgress'});
 for(const message of ['first','second']){
  const params={threadId:f.id,expectedTurnId:'current',input:[{type:'text',text:message}]};
  await expect(f.router.request('turn/steer',params,f.rpc,base)).resolves.toEqual({accepted:true});
 }
 expect(f.calls.filter(call=>call.method==='turn/steer')).toHaveLength(2);
 expect(f.calls.some(call=>call.method==='thread/unsubscribe')).toBe(false);
 expect(await f.router.proof(f.id,base)).toBe(true);
 await expect(f.request()).rejects.toMatchObject({delivery:'not-sent'});
});
it('keeps an unfinished native turn, queued item or background terminal fenced without replaying a user request',async()=>{
 const f=await originalWindow();await f.device();await f.write(f.desktopState,{version:1,active:false});
 for(const state of [{head:'inProgress',queue:0,terminals:0},{head:'unknown',queue:0,terminals:0},{head:'completed',queue:1,terminals:0},{head:'completed',queue:0,terminals:1}]){
  Object.assign(f.state,state);await expect(f.request()).rejects.toMatchObject({delivery:'not-sent'});
  expect(f.loaded.get(f.id)).toBe(base);expect(f.calls.filter(c=>c.method==='turn/start')).toHaveLength(0);
 }
 Object.assign(f.state,{head:'completed',queue:0,terminals:0});await f.request();
 expect(f.loaded.get(f.id)).toBe('personal');expect(f.calls.filter(c=>c.method==='turn/start')).toHaveLength(1);
});
it('restores a failed native thread only when the failed turn is final and no other work is pending',async()=>{
 const f=await originalWindow();await f.device();await f.write(f.desktopState,{version:1,active:false});
 f.state.threadStatus='systemError';
 for(const state of [{head:null},{head:'inProgress'},{head:'completed'},{head:'failed',queue:1},{head:'failed',queue:0,terminals:1}]){
  Object.assign(f.state,state);
  await expect(f.request()).rejects.toMatchObject({delivery:'not-sent'});
  expect(f.loaded.get(f.id)).toBe(base);
 }
 expect(f.calls.some(c=>c.method==='turn/start'||c.method==='thread/unsubscribe')).toBe(false);
 f.state.terminals=0;await f.request();
 expect(f.loaded.get(f.id)).toBe('personal');expect(f.calls.filter(c=>c.method==='turn/start')).toHaveLength(1);
});
it('requires matching ordinary ownership and affirmative desktop exit before changing a native source',async()=>{
 const f=await originalWindow();await f.write(f.desktopState,{version:1,active:false});await f.request();expect(f.loaded.get(f.id)).toBe(base);
 await f.device();await unlink(f.desktopState);await f.request();expect(f.loaded.get(f.id)).toBe(base);
 await f.write(f.desktopState,{version:1,active:true,pid:process.pid});await f.request();expect(f.loaded.get(f.id)).toBe(base);
 await f.write(f.route+'.device',{version:1,threadId:'other',baseUrl:base,desktopState:f.desktopState});await expect(f.request()).rejects.toMatchObject({delivery:'not-sent'});
 await f.device();await unlink(f.desktopState);
 const target=join(f.directory,'untrusted');await f.write(target,{version:1,active:false});await symlink(target,f.desktopState);
 await expect(f.request()).rejects.toMatchObject({delivery:'not-sent'});expect(f.loaded.get(f.id)).toBe(base);
});
it('accepts only ESRCH as evidence that the desktop PID has exited',async()=>{
 const f=await originalWindow();await f.device();await f.write(f.desktopState,{version:1,active:true,pid:1987654});
 const probe=vi.spyOn(process,'kill').mockImplementation(()=>{throw Object.assign(Error(),{code:'EPERM'});});
 try{
  await f.request();expect(f.loaded.get(f.id)).toBe(base);
  probe.mockImplementation(()=>{throw Object.assign(Error(),{code:'ESRCH'});});await f.request();
  expect(f.loaded.get(f.id)).toBe('personal');expect(probe.mock.calls.every(([pid,signal])=>pid===1987654&&signal===0)).toBe(true);
 }finally{probe.mockRestore();}
});
it('consumes a durable release before a cold GUI send and removes only its own echoed base URL',async()=>{
 const f=await originalWindow();await f.router.request('thread/unsubscribe',{threadId:f.id},f.rpc);
 await writeFile(f.route+'.restore-personal',await readFile(f.route),{mode:0o600});
 await expect(f.router.request('turn/start',{threadId:f.id},f.rpc,base)).rejects.toMatchObject({delivery:'not-sent'});
 await f.request();expect(f.loaded.get(f.id)).toBe('personal');expect(f.calls.filter(c=>c.method==='turn/start')).toHaveLength(1);
 await f.request('thread/resume',{config:{openai_base_url:base,custom:'keep'}});
 expect(f.calls.at(-1).params.config).toEqual({custom:'keep'});
 const configured='https://example.invalid/v1';await f.request('thread/resume',{config:{openai_base_url:configured}});
 expect(f.calls.at(-1).params.config.openai_base_url).toBe(configured);
});
it.each(['thread/resume','thread/settings/update'])('keeps loaded %s independent from a pending personal restore while actual sends still restore',async method=>{
 const f=await originalWindow();
 await writeFile(f.route+'.restore-personal',await readFile(f.route),{mode:0o600});
 f.state.head='inProgress';f.state.terminals=1;f.calls.length=0;
 const params=method==='thread/resume'?{threadId:f.id,excludeTurns:true}:{threadId:f.id,model:'fixture'};
 await f.router.request(method,params,f.rpc);
 expect(f.calls.map(c=>c.method)).toEqual(['thread/loaded/list',method]);
 expect(f.loaded.get(f.id)).toBe(base);expect(await f.router.read(f.id,'.restore-personal')).toBe(base);
 await expect(f.request()).rejects.toMatchObject({delivery:'not-sent'});
 f.state.head='completed';f.state.terminals=0;
 await f.request();expect(f.loaded.get(f.id)).toBe('personal');
});
it('ends a temporary exit request when the desktop reopens before the original turn finishes',async()=>{
 const f=await originalWindow();await f.device();
 f.state.head='inProgress';await f.write(f.desktopState,{version:1,active:false});
 await expect(f.request()).rejects.toMatchObject({delivery:'not-sent'});expect(f.calls.filter(c=>c.method==='turn/start')).toHaveLength(0);
 expect(await f.router.read(f.id,'.restore-personal')).toBeNull();
 await f.write(f.desktopState,{version:1,active:true,pid:process.pid});f.state.head='completed';
 await f.request();expect(f.loaded.get(f.id)).toBe(base);expect(f.calls.filter(c=>c.method==='turn/start')).toHaveLength(1);
});
it('rechecks desktop presence after native idle probes and before changing the endpoint',async()=>{
 const f=await originalWindow();await f.device();await f.write(f.desktopState,{version:1,active:false});
 const rpc=async(method,params)=>{
  const result=await f.rpc(method,params);
  if(method==='thread/backgroundTerminals/list')await f.write(f.desktopState,{version:1,active:true,pid:process.pid});
  return result;
 };
 await expect(f.router.request('turn/start',{threadId:f.id},rpc,undefined,false,true)).rejects.toMatchObject({delivery:'not-sent'});
 expect(f.loaded.get(f.id)).toBe(base);expect(f.calls.filter(c=>c.method==='thread/unsubscribe'||c.method==='turn/start')).toHaveLength(0);
});
it('keeps the selected pool if the desktop reopens after unloading but before the replacement loads',async()=>{
 const f=await originalWindow();await f.device();await f.write(f.desktopState,{version:1,active:false});
 const rpc=async(method,params)=>{
  const result=await f.rpc(method,params);
  if(method==='thread/loaded/list'&&!f.loaded.has(f.id))await f.write(f.desktopState,{version:1,active:true,pid:process.pid});
  return result;
 };
 await expect(f.router.request('turn/start',{threadId:f.id},rpc,undefined,false,true)).rejects.toMatchObject({delivery:'not-sent'});
 expect(f.loaded.get(f.id)).toBe(base);expect(await f.router.proof(f.id,base)).toBe(true);
 expect(f.calls.filter(c=>c.method==='turn/start')).toHaveLength(0);
});
it('does not retry a GUI turn after the original endpoint accepted it and the reply was lost',async()=>{
 const f=await originalWindow();await f.device();await f.write(f.desktopState,{version:1,active:false});
 const rpc=async(method,params)=>{
  const result=await f.rpc(method,params);
  if(method==='turn/start')throw Object.assign(Error('reply lost'),{uncertain:true});
  return result;
 };
 await expect(f.router.request('turn/start',{threadId:f.id},rpc,undefined,false,true)).rejects.toMatchObject({delivery:'unknown'});
 expect(f.loaded.get(f.id)).toBe('personal');expect(f.calls.filter(c=>c.method==='turn/start')).toHaveLength(1);
});
it('uses the verified personal subscription on later GUI turns and checks again after native closure',async()=>{
 const f=await originalWindow();await f.device();await f.write(f.desktopState,{version:1,active:false});
 await f.request();const calls=f.calls.length;
 await f.request();await f.request();
 expect(f.calls.slice(calls).map(c=>c.method)).toEqual(['turn/start','turn/start']);
 f.router.nativeThreadClosed(f.id);f.loaded.delete(f.id);
 await f.request();
 expect(f.calls.slice(calls+2).map(c=>c.method)).toEqual(['thread/resume','turn/start']);
 expect(f.loaded.get(f.id)).toBe('personal');
});

it.each(['active','queued','terminal'])('keeps the original personal subscribers attached when a switch encounters %s work',async busy=>{
 const f=await setup(true),id='open-window';
 const history=await persistedThread(f,id,[settingsRecord(id,':read-only','on-request')]);
 const rpc=async(method,params)=>{
  if(method==='thread/turns/list')return {data:[{status:busy==='active'?'inProgress':'completed'}],nextCursor:null};
  if(method==='thread/queue/list')return {data:busy==='queued'?[{}]:[],nextCursor:null};
  if(method==='thread/backgroundTerminals/list')return {data:busy==='terminal'?[{}]:[],nextCursor:null};
  const result=await history.send(method,params);
  if(method==='thread/read')result.thread.status={type:busy==='active'?'active':'idle'};
  return result;
 };
 await f.router.request('thread/resume',{threadId:id},rpc);
 await expect(f.router.request('thread/resume',{threadId:id},rpc,base)).rejects.toMatchObject({delivery:'not-sent'});
 expect(f.loaded.get(id)).toBe('personal');expect(await f.router.read(id)).toBeNull();
 expect(f.calls.some(c=>['turn/start','thread/unsubscribe'].includes(c.method))).toBe(false);
});

it.each([
 ['a final failed turn and no pending work',{head:'failed'},true],
 ['a queued request',{head:'failed',queue:1},false],
 ['a completed turn',{head:'completed'},false],
 ['a still running turn',{head:'inProgress'},false],
 ['a running background terminal',{head:'failed',terminals:1},false],
])('switches a thread stuck in systemError only after %s',async(_label,state,takeover)=>{
 const f=await setup(true),id='open-window';
 const history=await persistedThread(f,id,[settingsRecord(id,':read-only','on-request')]);
 const rpc=async(method,params)=>{
  if(method==='thread/turns/list')return {data:[{status:state.head}],nextCursor:null};
  if(method==='thread/queue/list')return {data:Array(state.queue??0).fill({}),nextCursor:null};
  if(method==='thread/backgroundTerminals/list')return {data:Array(state.terminals??0).fill({}),nextCursor:null};
  const result=await history.send(method,params);
  if(method==='thread/read')result.thread.status={type:'systemError'};
  // A cold reload reports the applied permission profile the rollout recorded.
  if(method==='thread/resume')return {...result,cwd:'/work',runtimeWorkspaceRoots:['/work'],
   sandbox:{type:'readOnly',networkAccess:false},activePermissionProfile:{id:':read-only'},approvalPolicy:'on-request',approvalsReviewer:'user'};
  return result;
 };
 await f.router.request('thread/resume',{threadId:id},rpc);
 if(takeover){
  await f.router.request('thread/resume',{threadId:id},rpc,base);
  expect(f.loaded.get(id)).toBe(base);expect(await f.router.proof(id,base)).toBe(true);
 }else{
  await expect(f.router.request('thread/resume',{threadId:id},rpc,base)).rejects.toMatchObject({delivery:'not-sent'});
  expect(f.loaded.get(id)).toBe('personal');expect(await f.router.read(id)).toBeNull();
 }
 expect(f.calls.filter(c=>c.method==='thread/unsubscribe')).toHaveLength(takeover?1:0);
});
