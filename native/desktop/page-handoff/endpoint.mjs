import {hasUnsavedInput} from './input-state.mjs';
import {hasLiveOpener} from './opener.mjs';
const handoffTimeout=10*60_000;
const http=value=>{try{const u=new URL(value);return /^https?:$/.test(u.protocol)&&!u.username&&!u.password;}catch{return false;}};
const loginLink=value=>{
 const u=new URL(value);
 const secrets=/^(?:(?:access|id|auth|refresh|login|session)[_-]?)?(token|code|password|secret|ticket|signature|sessionid|assertion|samlresponse|credential|otp)$/i;
 return [u.searchParams,new URLSearchParams(u.hash.slice(1).split('?').pop())].some(params=>[...params.keys()].some(key=>secrets.test(key)));
};
const safeURL=value=>{const u=new URL(value);u.search='';u.hash='';return u.href;};

export function closeNativePage(wc,tab){
 if(wc.isDestroyed())return Promise.resolve({closed:true});
 return new Promise((resolve,reject)=>{
  const cleanup=()=>{wc.removeListener('destroyed',destroyed);wc.removeListener('will-prevent-unload',prevented);};
  const destroyed=()=>{cleanup();resolve({closed:true});};
  const prevented=()=>{cleanup();if(tab?.closeHandler&&!wc.isDestroyed())wc.on('close',tab.closeHandler);resolve({closed:false});};
  wc.once('destroyed',destroyed);wc.once('will-prevent-unload',prevented);if(tab?.closeHandler)wc.removeListener('close',tab.closeHandler);
  try{wc.close({waitForBeforeUnload:true});}catch(error){cleanup();if(tab?.closeHandler&&!wc.isDestroyed())wc.on('close',tab.closeHandler);reject(error);}
 });
}
const deadline=(promise,ms,message)=>{let timer;return Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error(message)),ms);timer.unref?.();})]).finally(()=>clearTimeout(timer));};
export class PageEndpoint {
 constructor({tabs,context,localContext=()=>undefined,background=()=>new Map(),method=()=> 'GET',onActivate=()=>{},canReceive=()=>true,canFocus=canReceive}){Object.assign(this,{tabs,context,localContext,background,method,onActivate,canReceive,canFocus});this.states=new WeakMap();this.exports=new Map();this.incoming=new Map();this.receipts=new Map();this.closed=false;}
 pages(){return [...this.tabs.items.filter(t=>t.context===this.context&&!t.home&&!t.gateway&&!t.workspace&&!t.management&&!t.hostBrowser&&!t.officialMail&&!t.handoffPrepared).map(tab=>({id:tab.id,wc:tab.view?.webContents,tab,kind:'native'})),...[...this.background()].map(([id,p])=>({id,wc:p.wc,kind:'background'}))].filter(p=>p.wc&&!p.wc.isDestroyed()&&http(p.wc.getURL()));}
 state(page){const wc=page.wc,url=wc.getURL(),index=wc.navigationHistory.getActiveIndex();let state=this.states.get(wc);if(!state){state={url,index,revision:1};this.states.set(wc,state);wc.on('did-start-navigation',(_e,_url,inPlace,main)=>{if(main&&!inPlace)state.revision++;});}else if(state.url!==url||state.index!==index){state.url=url;state.index=index;state.revision++;}return state;}
 blocked(page){return page.tab?.handoffRecovery?'接管结果待确认，请核对来源设备':page.tab?.loginPending?'正在登录交接，请在原设备完成':page.tab?.sensitive||loginLink(page.wc.getURL())?'登录或验证链接仅在原设备处理':page.tab?.popup&&page.tab.popupLinked!==false?'此窗口仍关联原页面，请在原设备完成操作':!['GET','HEAD'].includes(this.method(page.wc))?'此网页包含提交结果，请在原设备操作':undefined;}
 snapshot(){return this.pages().map(page=>({id:page.id,title:page.tab?.taskLogin?'网站登录':page.wc.getTitle().slice(0,300)||'网页',
  url:page.tab?.taskLogin?new URL(page.wc.getURL()).origin:safeURL(page.wc.getURL()),kind:page.kind,profile:'daily',revision:this.state(page).revision,...this.blocked(page)?{blocked:this.blocked(page)}:{}}));}
 assertCurrentPage(page,revision){
  if(!page||this.closed||this.context.outdated||page.wc.isDestroyed()||this.state(page).revision!==revision)throw Error('网页已变化，请刷新目录');
 }
 async guard(page,revision){
  this.assertCurrentPage(page,revision);
  if(page.tab?.popup)page.tab.popupLinked=await deadline(hasLiveOpener(page.wc),2000,'无法确认网页关联，请在原设备操作');
  const block=this.blocked(page);if(block)throw Error(block);
  this.assertCurrentPage(page,revision);
 }
 async release(entry,revision,allowRetention){
  const {page}=entry,{wc,tab}=page;
  await this.guard(page,revision);
  // The destination is already ready. Edit state only decides whether to
  // close the source. Unknown or slow frames keep their local document.
  const keep=await deadline(hasUnsavedInput(wc),180,'edit state pending').catch(()=>true);
  this.assertCurrentPage(page,revision);
  if(entry.cancelled)throw Error('网页接管超时，请刷新网页目录。');
  if(tab)tab.exported=true;
  let detached=false;
  try{
   if(!keep){
    const result=await closeNativePage(wc,tab);
    if(result.closed)return result;
   }
   // Older registries cannot give the draft its own identity.
   if(entry.cancelled||!allowRetention)return {closed:false};
   detached=true;
   if(tab){
    tab.retainedExport={id:entry.transferId,homePageId:tab.homePageId};
    delete tab.homePageId;
   }
   return {closed:false,retained:true};
  }finally{
   if(tab&&!detached&&!wc.isDestroyed())tab.exported=false;
  }
 }
 async handle(command){
  if(this.closed||this.context.outdated)throw Error('设备上下文已关闭');const {kind,transferId}=command;if(typeof transferId!=='string'||transferId.length>80)throw Error('无效接管请求');
  if(kind==='export'){
   this.prune();if(this.receipts.has(transferId))throw Error('该接管已完成，请刷新目录');
   if(this.exports.has(transferId))return this.exports.get(transferId).document;
   if(this.exports.size>=128)throw Error('接管记录待确认');
   const page=this.pages().find(p=>p.id===command.id);
   this.assertCurrentPage(page,command.revision);
   await this.context.flushWebsiteSession?.();
   await this.guard(page,command.revision);
   const all=page.wc.navigationHistory.getAllEntries(),index=page.wc.navigationHistory.getActiveIndex(),start=Math.max(0,index-49),end=Math.min(all.length,index+51),entries=all.slice(start,end).map(e=>({url:e.url,title:e.title.slice(0,300)}));
   // Preserve safe URL history, never replay serialized POST bodies or form state.
   const valid=entries.length&&entries.every(e=>http(e.url)&&!loginLink(e.url))&&entries[index-start]?.url===page.wc.getURL();
   const document={url:page.wc.getURL(),revision:command.revision,entries:valid?entries:[{url:page.wc.getURL(),title:page.wc.getTitle().slice(0,300)}],index:valid?index-start:0};
   this.exports.set(transferId,{transferId,page,document,created:Date.now()});return document;
  }
  if(kind==='release'){
   this.prune();
   const receipt=this.receipts.get(transferId);if(receipt?.kind==='release'&&receipt.id===command.id&&receipt.revision===command.revision)return receipt.result;
   const entry=this.exports.get(transferId);if(!entry||entry.page.id!==command.id||entry.document.revision!==command.revision)throw Error('接管来源已变化');
   entry.closing??=this.release(entry,command.revision,command.allowRetention===true);
   const result=await deadline(entry.closing,10000,'来源关闭尚未确认');this.remember(transferId,{kind:'release',id:command.id,revision:command.revision,result});this.exports.delete(transferId);return result;
  }
  if(kind==='prepare'||kind==='prepare-local'){
   this.prune();if(this.receipts.has(transferId))throw Error('该接管已完成，请刷新目录');
   if(this.incoming.has(transferId))return this.incoming.get(transferId).ready;
   if(!this.canReceive()||this.incoming.size>=128)throw Error('接管目标已变化');
   const local=kind==='prepare-local',context=local?this.localContext():this.context;
   if(local&&context?.mode!=='local')throw Error('目标设备的本机网页服务未就绪，原网页已保留。');
   const homePageId=!local&&context.mode==='local'?command.homePageId:undefined;
   const entry={tab:null,cancelled:false,context,local,homePageId};
   this.incoming.set(transferId,entry);
   // If the host disappears before cleanup, an unconfirmed local copy must
   // never remain blocked forever. No proof of the original means keep it.
   entry.timer=setTimeout(()=>void this.expireIncoming(transferId,false),handoffTimeout);
   entry.timer.unref?.();
   entry.ready=this.prepare(entry,command.document);return entry.ready;
  }
  const entry=this.incoming.get(transferId),tab=entry?.tab;
  if(kind==='expire'){
   if(entry&&(!command.id||command.id===tab?.id))await this.expireIncoming(transferId,command.sourcePresent===true);
   return {};
  }
  if(kind==='prepared')return{...(entry?.local?{local:true}:{}),ready:!!tab&&!!tab.view&&!tab.view.webContents.isDestroyed()&&this.tabs.items.includes(tab)&&this.receiving(entry)&&tab.view.webContents.getURL()===entry.preparedURL&&this.state({wc:tab.view.webContents}).revision===entry.preparedRevision};
  if(kind==='activate'){
   if(this.receipts.get(transferId)?.kind==='activate')return {};
   if(!tab||!this.tabs.items.includes(tab))throw Error('接管目标已关闭');
   clearTimeout(entry.timer);tab.handoffPrepared=false;tab.handoffRecovery=false;tab.handoffReceived=true;if(entry.homePageId)tab.homePageId=entry.homePageId;this.tabs.onChange();if(!command.background&&this.canFocus(tab.context)){this.tabs.select(tab.id);this.onActivate();}this.remember(transferId,{kind:'activate'});this.incoming.delete(transferId);return {};
  }
  if(kind==='cancel-export'){
   const outgoing=this.exports.get(transferId);
   if(command.expired){
    // The desktop may have kept a draft, then lost its release reply.
    // Restore the shortcut only on the exact tab that was detached by this export.
    const page=this.pages().find(p=>p.id===command.id);
    if(page?.tab?.retainedExport?.id===transferId){
     const tab=page.tab;
     tab.homePageId=tab.retainedExport.homePageId;
     tab.exported=false;delete tab.retainedExport;
     this.tabs.onChange();
    }
    if(outgoing?.page.id===command.id){
     outgoing.cancelled=true;
     this.exports.delete(transferId);
    }
    return {present:!!page&&!page.tab?.exported&&
     (outgoing?.page.wc===page.wc||this.receipts.get(transferId)?.id===page.id)};
   }
   if(outgoing&&!outgoing.closing)this.exports.delete(transferId);
   return {};
  }
  if(kind==='discard'){if(entry){clearTimeout(entry.timer);entry.cancelled=true;if(tab&&tab.handoffPrepared)this.tabs.close(tab.id,{localOnly:true});this.incoming.delete(transferId);}return {};}
  throw Error('不支持的网页操作');
 }
 async expireIncoming(id,sourcePresent){
  const entry=this.incoming.get(id);if(!entry)return;
  clearTimeout(entry.timer);entry.cancelled=true;
  this.incoming.delete(id);
  const {tab}=entry,wc=tab?.view?.webContents;
  const live=()=>!this.closed&&wc&&!wc.isDestroyed()&&this.tabs.items.includes(tab)&&tab.view?.webContents===wc;
  if(!live())return;
  const untouched=()=>live()&&this.tabs.current?.()!==tab&&wc.getURL()===entry.preparedURL&&
   this.state({wc}).revision===entry.preparedRevision;
  // An already visible page can contain a new login or a draft. Never
  // force-close it, even when the source is still open.
  if(sourcePresent&&untouched()){
   const edited=await deadline(hasUnsavedInput(wc),180,'edit state pending').catch(()=>true);
   if(!edited&&untouched()){
    const result=await deadline(closeNativePage(wc,tab),1000,'close pending').catch(()=>null);
    if(result?.closed)return;
   }
  }
  if(live()){
   tab.handoffPrepared=false;tab.handoffRecovery=false;
   this.tabs.onChange();
  }
 }
 receiving(entry){
  return this.canReceive()&&(!entry.local||entry.context===this.localContext()&&(!entry.tab||entry.tab.context===entry.context));
 }
 async prepare(entry,document){
  if(!document||!http(document.url)||!Array.isArray(document.entries)||document.entries.length>100||!document.entries.every(e=>http(e.url)&&typeof e.title==='string')||document.entries[document.index]?.url!==document.url)throw Error('无效接管页面');
  const {context}=entry;
  await context.flushWebsiteSession?.();if(entry.cancelled||this.closed||!this.receiving(entry))throw Error('接管已取消');
  const tab=this.tabs.add('about:blank',{context,lazy:true,handoffPrepared:true});entry.tab=tab;this.tabs.materialize(tab);this.tabs.layout();const wc=tab.view.webContents;
  const throttled=wc.getBackgroundThrottling();wc.setBackgroundThrottling(false);
  // Register the network observer before navigation. Its enable reply needs a
  // renderer, so restore the pristine target first instead of loading a blank
  // page (Chromium forbids history restore after any previous navigation).
  const networkReady=context.track?.(wc,{restore:true});if(entry.cancelled||this.closed)throw Error('接管已取消');
  let restoreFailed;
  const ready=new Promise((resolve,reject)=>{
   restoreFailed=()=>reject(Error('目标网页历史恢复失败，原网页已保留'));
   const cleanup=()=>{wc.removeListener('dom-ready',dom);wc.removeListener('did-navigate',committed);wc.removeListener('did-fail-load',fail);wc.removeListener('destroyed',gone);};
   const dom=()=>{if(!http(wc.getURL()))return;cleanup();resolve();};
   const committed=(_event,url,status)=>{if(http(url)&&status>=200&&status<400){cleanup();resolve();}};const fail=(_e,code,_desc,_url,main)=>{if(main&&code!==-3){cleanup();reject(Error('目标网页加载失败，原网页已保留'));}};const gone=()=>{cleanup();reject(Error('接管目标已关闭'));};
   wc.on('dom-ready',dom);wc.on('did-navigate',committed);wc.on('did-fail-load',fail);wc.once('destroyed',gone);entry.cleanup=cleanup;
  });
  // A committed successful main response is a real document, not a placeholder.
  // Let Chromium load it progressively; parser-blocking scripts and other slow
  // resources must not keep a usable target hidden until the handoff expires.
  void Promise.resolve().then(()=>wc.navigationHistory.restore({entries:document.entries,index:document.index})).catch(restoreFailed);
  try{await deadline(Promise.all([ready,networkReady]),20000,'目标网页加载超时，原网页已保留');if(entry.cancelled||this.closed||!this.receiving(entry))throw Error('接管目标已变化');entry.preparedURL=wc.getURL();entry.preparedRevision=this.state({wc}).revision;if(entry.unconfirmed)this.reveal(tab.id);return{id:tab.id,revision:entry.preparedRevision,...(entry.local?{local:true}:{})};}
  finally{entry.cleanup?.();if(!wc.isDestroyed())wc.setBackgroundThrottling(throttled);}
 }
 reveal(id){
  const tab=this.tabs.items.find(t=>t.id===id);
  // A delayed uncertain response must never re-lock an already settled tab.
  if(!tab||![...this.incoming.values()].some(entry=>entry.tab===tab))return;
  tab.handoffPrepared=false;tab.handoffRecovery=true;this.tabs.onChange();
  if(this.canFocus(tab.context)){this.tabs.select(id);this.onActivate();}
 }
 remember(id,value){this.receipts.set(id,{...value,time:Date.now()});while(this.receipts.size>1024)this.receipts.delete(this.receipts.keys().next().value);}
 prune(){
  const now=Date.now();
  for(const[id,r]of this.receipts)if(r.time<now-3600000)this.receipts.delete(id);
  for(const[id,r]of this.exports)if(now-r.created>=handoffTimeout){
   r.cancelled=true;
   this.exports.delete(id);
  }
 }
 recoverPending(){for(const entry of this.incoming.values()){entry.unconfirmed=true;if(entry.tab)this.reveal(entry.tab.id);}}
 close(){this.closed=true;for(const entry of this.incoming.values()){clearTimeout(entry.timer);entry.cancelled=true;}this.exports.clear();this.incoming.clear();}
}
