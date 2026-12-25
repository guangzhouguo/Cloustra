
/** Credentials stay in the main process and the private local worker store.
 * The renderer sees device labels and the folder it explicitly selected. */
export function createNativeFileSync({catalog,getContext,home,homeSession,localJSON,dialog,window}){
 const pending=new Map();
 let generation=0;
 // A directory picker or CSRF fetch can outlive the account that opened it.
 const guard=(target,epoch=generation)=>{
  const {id,local}=target,url=target.target?.url,account=target.target?.accountId;
  return ()=>{
   const current=catalog.get(id);
   if(epoch!==generation||!current||current.available===false||current.local!==local||
      current.target?.url!==url||current.target?.accountId!==account)throw Error('主机或帐号授权已变化，请重新选择。');
  };
 };
 async function submit(record,assertCurrent){
  assertCurrent();
  if(record.result)return record.result;
  const result=await localJSON('api/files/sync/local-tasks',record.body,{assertCurrent});
  assertCurrent();
  record.result=result;
  delete record.body;
  return result;
 }
 const targets=()=>[...catalog.entries.values()].filter(entry=>entry.available!==false&&(entry.local||entry.target)).map(entry=>({id:entry.id,name:entry.name,brain:entry.id===catalog.brainId}));
 return {
  targets,
  async folders(input){
   const target=catalog.get(input?.targetId);if(!target||target.available===false)throw Error('目标主机不可用。');
   const assertCurrent=guard(target);
   const context=target.local?undefined:await getContext(target.target),url=target.local?new URL(home):new URL(target.target.url),session=target.local?homeSession:context.controlSession;
   assertCurrent();
   const query=new URLSearchParams({view:'files',offset:String(Math.max(0,Math.min(1000000,Number(input.offset)||0)))});if(input.parentId){if(!/^[a-f0-9-]{36}$/i.test(input.parentId))throw Error('文件夹编号无效。');query.set('parentId',input.parentId);}
   const response=await session.fetch(new URL('api/files?'+query,url).href,{redirect:'error',signal:AbortSignal.timeout(15000)});if(!response.ok)throw Error('无法读取目标文件夹，请先连接主机。');
   const value=await response.json();assertCurrent();return {items:value.items.filter(item=>item.kind==='folder').map(({id,name})=>({id,name})),breadcrumbs:value.breadcrumbs,nextOffset:value.nextOffset};
  },
  async configure(input){
   if(!input||!['backup','two-way'].includes(input.mode)||typeof input.targetId!=='string'||typeof input.name!=='string'||input.name.length>180||!['folder','app-backup'].includes(input.source??'folder'))throw Error('同步设置不完整。');
   const id=input.requestId;if(typeof id!=='string'||!/^[a-f0-9-]{36}$/i.test(id))throw Error('同步设置缺少请求编号。');
   const target=catalog.get(input.targetId);if(!target||target.available===false)throw Error('请选择帐号内可用的目标主机。');
   const assertCurrent=guard(target);
   const intent=JSON.stringify([input.targetId,target.target?.url,target.target?.accountId,input.mode,input.name,input.source??'folder',input.rootId,input.history]);
   const previous=pending.get(id);
   if(previous){
    if(previous.intent!==intent)throw Error('此请求编号已用于其他同步设置。');
    return submit(previous,assertCurrent);
   }
   const selection=await dialog.showOpenDialog(window,{title:'选择此电脑要备份或同步的文件夹',properties:['openDirectory']});if(selection.canceled||selection.filePaths.length!==1)return {cancelled:true};
   assertCurrent();
   const context=target.local?undefined:await getContext(target.target),url=target.local?new URL(home):new URL(target.target.url),session=target.local?homeSession:context.controlSession;
   const response=await session.fetch(new URL('api/files/sync/session',url).href,{redirect:'error',signal:AbortSignal.timeout(15000)});if(!response.ok)throw Error('目标主机尚未授权或离线，请先连接主机。');
   const {csrfToken}=await response.json();if(typeof csrfToken!=='string'||!csrfToken)throw Error('目标主机授权尚未就绪。');
   const cookies=target.local?[]:await session.cookies.get({url:url.href});const cookie=cookies.filter(cookie=>cookie.httpOnly&&cookie.secure&&/^__Host-(?:butler-(?:public|session)|cloustra-account)$/.test(cookie.name)).map(cookie=>`${cookie.name}=${cookie.value}`).join('; ');
   if(!target.local&&!cookie)throw Error('请选择已登录或配对的主机连接。');
   const body={requestId:id,name:input.name,sourcePath:selection.filePaths[0],mode:input.mode,source:input.source??'folder',remoteUrl:url.href,targetName:target.name,...(target.target?.accountId?{accountId:target.target.accountId}:{}),credentials:{cookie,csrfToken},...(input.rootId?{rootId:input.rootId}:{}),...(input.history?{history:input.history}:{})};
   assertCurrent();
   const record={intent,body};pending.set(id,record);if(pending.size>32)pending.delete(pending.keys().next().value);
   return submit(record,assertCurrent);
  },
  async reauthorize(input){
   if(!input||!/^[a-f0-9-]{36}$/i.test(input.id)||!/^[a-f0-9-]{36}$/i.test(input.requestId))throw Error('同步任务编号无效。');
   const epoch=generation;
   const tasks=await localJSON('api/files/sync/local-tasks'),task=tasks.tasks.find(task=>task.id===input.id);if(!task)throw Error('本机任务不存在。');
   const target=[...catalog.entries.values()].find(entry=>entry.local?task.remoteUrl===home.href:entry.target?.url===task.remoteUrl);if(!target||target.available===false)throw Error('请在帐号设备图中重新连接原目标主机。');
   const assertCurrent=guard(target,epoch);assertCurrent();
   const context=target.local?undefined:await getContext(target.target),url=new URL(task.remoteUrl),ses=target.local?homeSession:context.controlSession;
   const response=await ses.fetch(new URL('api/files/sync/session',url).href,{redirect:'error',signal:AbortSignal.timeout(15000)});if(!response.ok)throw Error('原主机尚未授权。');const {csrfToken}=await response.json();
   const cookies=target.local?[]:await ses.cookies.get({url:url.href}),cookie=cookies.filter(cookie=>cookie.httpOnly&&cookie.secure&&/^__Host-(?:butler-(?:public|session)|cloustra-account)$/.test(cookie.name)).map(cookie=>`${cookie.name}=${cookie.value}`).join('; ');
   if(!target.local&&!cookie)throw Error('请先登录原主机连接。');
   assertCurrent();
   return localJSON(`api/files/sync/local-tasks/${task.id}/reauthorize`,{requestId:input.requestId,credentials:{cookie,csrfToken},...(target.target?.accountId?{accountId:target.target.accountId}:{})},{assertCurrent});
  },
  async lockAccounts(){generation++;pending.clear();await localJSON('api/files/sync/lock-account',{all:true});},
 };
}
