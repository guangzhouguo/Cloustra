import {setTimeout as delay} from 'node:timers/promises';
import {webmailScope,webmailHome,webmailLocation} from './webmail-sync.mjs';
import {webmailDOM} from './webmail-dom.mjs';
import {targetPartition} from './browser-target.mjs';

const validAddress=value=>typeof value==='string'&&value.length<=254&&/^[\w.+%'-]+@[\w.-]+\.[a-z]{2,}$/i.test(value);
const safe=check=>{try{return !!check();}catch{return false;}};
async function bounded(work,ms){
 let timer;
 try{return await Promise.race([work,new Promise(resolve=>{timer=setTimeout(()=>resolve(false),ms);timer.unref();})]);}
 finally{clearTimeout(timer);}
}
const ready=context=>context.mode==='local'||context.mailReady&&context.carrierReady;

// Do not return the identity, message data, or a provider URL to the caller.
// Recheck the URL in the executing document, not only before the IPC hop.
async function probe(wc,provider,address,action='verify'){
 const url=wc.getURL();
 if(webmailLocation(provider,url)!=='mail')return false;
 const args=JSON.stringify([provider,action,address]);
 const code='window===window.top && ('+webmailLocation.toString()+')('+JSON.stringify(provider)+',location.href)==="mail" && ('+webmailDOM.toString()+')(...'+args+')';
 const result=await wc.executeJavaScriptInIsolatedWorld(1042,[{code}]);
 return !wc.isDestroyed()&&wc.getURL()===url?result:false;
}

// One speculative view, never visible or listed as an ordinary tab until it
// has a matching owner. Once promoted, its lifetime belongs to BrowserTabs.
export function createOfficialMail({tabs,home,accounts,workspace,createView}){
 const prepared=new WeakSet(),owners=new WeakMap();
 let pending,opening,generation=0;
 function discard(entry=pending){
  if(!entry||entry!==pending)return;
  pending=undefined;entry.detach();
  if(!entry.wc.isDestroyed())entry.wc.close({waitForBeforeUnload:false});
 }
 function stage(key,context,provider,valid){
  if(pending?.key===key&&pending.context===context&&pending.valid()&&!pending.wc.isDestroyed())return pending;
  discard();
  const view=createView(context.mode==='connected'?context.mailSession:context.session),wc=view.webContents;
  prepared.add(wc);view.setVisible(false);
  const [width,height]=tabs.window.getContentSize();
  view.setBounds({x:0,y:0,width,height:Math.max(1,height-104)});
  wc.setWindowOpenHandler(()=>({action:'deny'}));
  const check=(event,url)=>{if(event.isMainFrame!==false&&webmailLocation(provider,url)!=='mail'){event.preventDefault();discard(entry);}};
  const expired=()=>discard(entry);
  const timer=setTimeout(expired,120_000);timer.unref();
  const entry=pending={key,context,valid,view,wc,detach(){
   clearTimeout(timer);prepared.delete(wc);
   wc.removeListener('will-redirect',check);wc.removeListener('will-navigate',check);
   wc.removeListener('destroyed',expired);wc.removeListener('render-process-gone',expired);
  }};
  wc.on('will-redirect',check);wc.on('will-navigate',check);
  wc.once('destroyed',expired);wc.once('render-process-gone',expired);
  void Promise.resolve(context.track?.(wc,{restore:true})).then(()=>{
   if(pending!==entry||!valid()||context.mode==='connected'&&!context.mailReady)return discard(entry);
   return wc.loadURL(webmailHome(provider));
  }).catch(error=>{if(error?.code!=='ERR_ABORTED')discard(entry);});
  return entry;
 }
 async function request(event,provider,address,action){
  if(!['qq','gmail'].includes(provider)||!validAddress(address)||!['prepare','inbox','compose'].includes(action))return false;
  const ws=workspace(),caller=tabs.current(),context=ws?.context;
  if(!ws||!context?.session||!caller?.workspace||caller!==ws.consoleTab)return false;
  // A remote archive visit reads host data only. Launch the provider in
  // an isolated browser session only after an explicit desktop action.
  if(action==='prepare'&&context.mode!=='local')return false;
  const host=caller.deviceId,scope=webmailScope(event,{tabs,home,accounts}),version=generation;
  const stamp=ws.generation,nav=caller.navigation,account=accounts.generation,owner=accounts.data?.account.id;
  const liveOwner=()=>safe(()=>webmailScope(event,{tabs,home,accounts})===scope);
  const valid=()=>safe(()=>generation===version&&accounts.generation===account&&ws.generation===stamp&&['ready','unknown'].includes(ws.status)&&
   ws.selected?.available&&ws.selected.id===host&&ws.context===context&&!context.outdated&&!context.switching&&
   accounts.data?.account.id===owner&&!ws.activePhone&&!caller.loadFailed&&!caller.context.outdated&&
   caller===ws.consoleTab&&caller.navigation===nav&&tabs.current()===caller&&!tabs.hidden&&
   (context.mode==='local'?ws.localWorkspace&&caller.home&&context===caller.context:
    context.mode==='connected'&&caller.gateway&&context.id===caller.context.id&&context.id===targetPartition(ws.targetFor(ws.selected))));
  if(!valid())return false;
  address=address.toLowerCase();
  const key=JSON.stringify([scope,provider,address]);
  const reusable=tab=>owners.get(tab)===key&&tab.deviceId===host&&tab.context===context&&
   ws.permitsWebTabAction(tab,'select-tab')&&!tab.taskId&&!tab.hostBrowser&&!tab.nativeSourceId&&!tab.loadFailed&&
   tab.view&&!tab.view.webContents.isDestroyed()&&webmailLocation(provider,tab.view.webContents.getURL())==='mail';
  const prior=tabs.items.find(reusable);
  if(action==='prepare'&&prior)return true;
  // Share the previous 4s + 8s allowance. Start the selected host's carrier
  // alongside session sync, but never load a page before mailReady.
  const end=Date.now()+(context.mode==='connected'?12_000:8_000);
  context.activate?.();
  if(context.mode==='connected'){
   // The normal browser can degrade to a fresh profile. Mail must fail closed.
   if(!context.mailReady){
    const sync=context.prepareMailWebsite();
    if(!await bounded(sync.then(()=>true),end-Date.now())||Date.now()>=end||!context.mailReady||!valid()||!liveOwner())return false;
   }
   if(!context.mailSession||context.mailSession===context.session||prior&&prior.view.webContents.session!==context.mailSession)return false;
  }
  const staged=prior?undefined:stage(key,context,provider,valid);
  if(action==='prepare')return true;
  const wc=(prior??staged).view.webContents;
  const current=()=>valid()&&!wc.isDestroyed()&&(prior?tabs.items.includes(prior)&&reusable(prior):pending===staged);
  let matched=false;
  while(current()&&Date.now()<end){
   if(ready(context)){
    const result=await bounded(probe(wc,provider,address).catch(()=>false),end-Date.now());
    if(result==='mismatch')break;
    if(result===true){matched=true;break;}
   }
   // A returning tab may still be navigating. Only retry the read-only
   // identity probe. A conflicting account above is always terminal.
   const remaining=end-Date.now();
   if(remaining<=0)break;
   await delay(Math.min(150,remaining));
  }
  if(!matched||Date.now()>=end||!current()||!ready(context)||!liveOwner()){if(staged)discard(staged);return false;}
  let tab=prior;
  if(staged){
   try{tab=tabs.add(wc.getURL(),{context,deviceId:host,preparedWebsite:staged.view});}
   catch{discard(staged);return false;}
   staged.detach();pending=undefined;
   owners.set(tab,key);
  }
  tab.returnWorkspaceId=caller.id;
  tabs.select(tab.id);
  if(action==='compose'&&tabs.current()===tab&&ready(context)){
   // One attempt at the verified provider's compose control. Never send, retry,
   // or replace a draft if the provider changed its markup.
   void probe(wc,provider,address,'verifiedCompose').catch(()=>{});
  }
  return true;
 }
 return {
  isPreparing:wc=>prepared.has(wc),
  onChange(){if(pending&&!pending.valid())discard();},
  reset(){++generation;discard();},
  async open(event,provider,address,action){
   if(opening)return false;
   const op=action!=='prepare'?Symbol():null;
   if(op)opening=op;
   try{return await request(event,provider,address,action);}
   catch{return false;}
   finally{if(op===opening)opening=undefined;}
  },
 };
}
