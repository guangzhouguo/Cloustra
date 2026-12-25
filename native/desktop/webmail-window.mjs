import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {createWebmailHistory} from './webmail-history.mjs';
import {webmailDOM} from './webmail-dom.mjs';
import {webmailHome,webmailLocation,webmailScope,createWebmail,webmailStore} from './webmail-sync.mjs';

const partition=id=>'persist:cloustra-webmail-'+id;
const preload=fileURLToPath(new URL('./webmail-watch.cjs',import.meta.url));
const world=1042;
const allowed=new Set(['read','compose','open','previous','next','inbox']);

export function createWebmailWindow({BrowserWindow,session,ipcMain,id,provider,visible,hideAfterLogin=false,report,onClose,valid}){
 const home=webmailHome(provider),store=session.fromPartition(partition(id));
 store.setPermissionRequestHandler((_wc,_permission,reply)=>reply(false));
 store.setPermissionCheckHandler(()=>false);
 const title=provider==='gmail'?'Gmail · mail.google.com':'QQ 邮箱 · mail.qq.com';
 const win=new BrowserWindow({title,width:1150,height:820,show:visible,autoHideMenuBar:true,
  webPreferences:{session:store,preload,sandbox:true,contextIsolation:true,nodeIntegration:false,webSecurity:true,webviewTag:false}});
 const wc=win.webContents;
 const alive=()=>valid()&&!win.isDestroyed()&&!wc.isDestroyed();
 const location=()=>webmailLocation(provider,wc.getURL());
 let epoch=0,timer,loading=false,dirty=false,last,pendingLogin=hideAfterLogin,closed=false,openedInbox=false;
 const history=createWebmailHistory();
 let scrollTimer,rewind=false,revision=0,acting=false,retries=0,reportedAt=0;
 function pause(){
  clearTimeout(scrollTimer);scrollTimer=undefined;revision++;
 }
 const show=(returnAfterLogin=false)=>{if(alive()){pause();pendingLogin=returnAfterLogin;if(win.isMinimized())win.restore();win.show();win.focus();}};
 const block=(event,url)=>{
  if(event.isMainFrame===false)return;
  if(webmailLocation(provider,url)==='blocked'){event.preventDefault();if(alive())report({state:'unknown'});}
 };
 wc.on('will-navigate',block);
 wc.on('will-redirect',block);
 wc.setWindowOpenHandler(()=>({action:'deny'}));
 wc.on('will-attach-webview',event=>event.preventDefault());
 win.on('page-title-updated',event=>event.preventDefault());
 // Never start a background download. The user can choose an attachment
 // from a visible, authenticated mailbox window.
 const download=(event,_item,source)=>{if(source!==wc||!alive()||!win.isVisible()||location()!=='mail')event.preventDefault();};
 store.on('will-download',download);

 // Recheck the current document inside the isolated world to close the
 // navigation race between the main-process check and script execution.
 async function run(action,key){
  if(!alive()||location()!=='mail'||!allowed.has(action)&&action!=='scroll-list')return;
  const generation=epoch,source=wc.getURL();
  const args=JSON.stringify([provider,action,key||'',history.limit()]);
  const code='('+webmailLocation.toString()+')('+JSON.stringify(provider)+',location.href)==="mail" ? ('+webmailDOM.toString()+')(...'+args+') : undefined';
  try{
   const value=await wc.executeJavaScriptInIsolatedWorld(world,[{code}]);
   // A successful click can itself navigate before the promise resolves.
   // Only a boolean acknowledgement can cross that boundary, never mail data.
   if(action!=='read')return alive()&&value===true;
   if(alive()&&generation===epoch&&source===wc.getURL()&&location()==='mail')return value;
  }catch{/* A navigation can dispose the execution context. */}
 }
 function schedule(ms=120){
  if(!alive()||timer)return;
  timer=setTimeout(()=>{timer=undefined;void read();},ms);
 }
 // Only scroll a verified hidden inbox. A scroll never opens a message.
 // Manual operations, navigation and showing the provider cancel pending work.
 function collect(raw){
  const {snapshot,advance}=history.accept(raw);
  const more=advance!==undefined&&!acting&&!win.isVisible();
  if(!more||!reportedAt||Date.now()-reportedAt>=(snapshot.rows?.length<50?240:900)){
   report({...snapshot,collecting:more});
   reportedAt=more?Date.now():0;
  }
  if(!more||scrollTimer)return;
  const current=revision;
  scrollTimer=setTimeout(async()=>{
   if(!alive()||current!==revision||win.isVisible())return;
   const moved=raw.scroll.top===advance||await run('scroll-list',{address:raw.address,top:advance});
   if(!alive()||current!==revision)return;
   scrollTimer=undefined;
   if(moved)schedule(raw.scroll.top===advance?500:170);
   else {history.pause();report({...snapshot,collecting:false,interrupted:true});}
  },100);
 }
 async function read(){
  if(!alive())return;
  if(loading){dirty=true;return;}
  loading=true;
  const generation=epoch,version=revision;
  try{
   const kind=location();
   const result=kind==='mail'?(await run('read')??{state:'unknown'}):{state:kind==='login'?'login':'unknown'};
   if(!alive()||generation!==epoch||version!==revision)return;
   if(result.state!=='list')pause();
   last=result;
   // Classic QQ can land on the welcome page after authentication.
   // Only follow its validated Inbox control once during initial setup.
   if(provider==='qq'&&pendingLogin&&!openedInbox&&result.state==='unknown'&&result.address&&
      /^\/cgi-bin\/(?:frame_html|today|index)$/.test(new URL(wc.getURL()).pathname)){
    openedInbox=true;
    if(await run('inbox')){schedule();return;}
    if(!alive()||generation!==epoch)return;
   }
   if(result.state==='unknown'&&retries<6){
    schedule(Math.min(250*2**retries++,2500));return;
   }
   if(result.state!=='unknown')retries=0;
   if(pendingLogin&&(result.state==='list'||result.state==='message')){
    pendingLogin=false;
    win.hide();
   }
   if(rewind&&result.state==='list'){
    rewind=false;
    if(!win.isVisible()&&result.scroll?.top>0&&result.address&&
       await run('scroll-list',{address:result.address,top:0})){
     schedule(180);return;
    }
   }
   collect(result);
  }finally{
   loading=false;
   if(dirty){dirty=false;schedule();}
  }
 }
 const change=event=>{
  if(alive()&&!scrollTimer&&event.sender===wc&&event.senderFrame===wc.mainFrame&&location()==='mail')schedule();
 };
 ipcMain.on('webmail:dirty',change);
 wc.on('did-start-navigation',event=>{
  if(event.isMainFrame===false)return;
  epoch++;last=undefined;pause();retries=0;reportedAt=0;
  clearTimeout(timer);timer=undefined;
 });
 // Gmail can switch profiles before the next account label is rendered.
 // Invalidate the previous snapshot as soon as the new slot commits.
 let slot;
 function identity(url){
  if(!alive()||provider!=='gmail'||webmailLocation(provider,url)!=='mail')return;
  const next=/^\/mail\/u\/(\d+)(?:\/|$)/.exec(new URL(url).pathname)?.[1];
  if(next===undefined)return;
  if(slot!==undefined&&next!==slot){
   epoch++;last=undefined;history.reset();report({state:'login'});
  }
  slot=next;
 }
 wc.on('did-navigate',(_e,url)=>identity(url));
 wc.on('dom-ready',()=>schedule());
 wc.on('did-finish-load',()=>schedule());
 wc.on('did-navigate-in-page',(_event,url,main)=>{if(main){identity(url);schedule();}});
 const failed=()=>{
  if(alive()){pause();last={state:'error'};report(last);}
 };
 wc.on('did-fail-load',(_event,code,_description,_url,main)=>{if(main&&code!==-3)failed();});
 wc.on('render-process-gone',failed);
 win.once('closed',()=>{
  closed=true;pause();clearTimeout(timer);ipcMain.removeListener('webmail:dirty',change);
  store.removeListener('will-download',download);onClose();
 });
 const load=()=>{void wc.loadURL(home).catch(e=>{if(e.code!=='ERR_ABORTED')failed();});};
 load();
 async function waitForList(){
  for(let i=0;i<40&&alive();i++){
   if(last?.state==='list'||last?.state==='message')return true;
   if(last?.state==='error'||last?.state==='login')return false;
   await delay(200);
  }
  return false;
 }
 return {
  show,
  close(){if(!closed&&!win.isDestroyed())win.destroy();},
  async action(action,key,fresh){
   if(!alive())return false;
   pause();reportedAt=0;acting=true;
   try{return await perform(action,key,fresh);}
   finally{acting=false;if(alive())schedule();}
  },
 };
 async function perform(action,key,fresh){
   if(action==='refresh'){
    history.reset();rewind=true;retries=0;
    if(!fresh){
     if(last?.state==='error')load();
     else if(location()==='mail'&&last?.state==='list')wc.reload();
     else {await read();return ['message','list','login'].includes(last?.state);}
    }
    return true;
   }
   if(fresh&&!await waitForList())return false;
   if(!alive()||location()!=='mail')return false;
   if(action==='older'){
    if(win.isVisible()||!last)return false;
    if(last.state==='message'){
     if(!await run('inbox'))return false;
     for(let i=0;i<25&&alive()&&last?.state!=='list';i++)await delay(200);
    }
    return last?.state==='list'&&history.requestMore();
   }
   if(!allowed.has(action)||action==='read')return false;
   if(action==='next'||action==='previous')history.reset();
   // When the provider replaces its list with a reader, restore the inbox
   // and re-identify the row. Never click a cached position or an arbitrary URL.
   if(action==='open'&&last?.state==='message'&&!last.rows?.some(row=>row.key===key)){
    if(last.message?.key===key)return true;
    if(!await run('inbox'))return false;
    for(let i=0;i<25&&alive()&&last?.state!=='list';i++)await delay(200);
    if(last?.state!=='list')return false;
   }
   if(action==='open'&&!last?.rows?.some(row=>row.key===key)){
    const top=history.position(key),address=last?.address;
    if(top===undefined||!address||!await run('scroll-list',{address,top}))return false;
    for(let i=0;i<7&&alive();i++){
     await delay(140);
     const current=await run('read');
     if(current?.address!==address||current?.state!=='list')return false;
     if(current.rows.some(row=>row.key===key))return await run('open',key)===true;
    }
    return false;
   }
   return await run(action,key)===true;
 }
}

export function registerWebmail({BrowserWindow,session,ipcMain,profile,safeStorage,tabs,accounts,getHome}){
 const scope=event=>webmailScope(event,{tabs,home:getHome(),accounts});
 let owner=accounts.data?.account.id,disposed=false;
 const wake=key=>{
  const sender=tabs.current()?.view?.webContents;
  if(!sender||sender.isDestroyed())return;
  try{if(scope({sender,senderFrame:sender.mainFrame})===key)sender.send('webmail:changed');}catch{}
 };
 const manager=createWebmail({
  store:webmailStore(join(profile,'webmail'),safeStorage),
  createWindow:opts=>createWebmailWindow({...opts,BrowserWindow,session,ipcMain}),
  notify:wake,
  async clearPartition(id){
   const store=session.fromPartition(partition(id));
   await store.clearData();
   await store.clearCache();
  },
 });
 ipcMain.handle('webmail:request',async(event,request)=>{
  try{
   const key=scope(event),result=await manager.request(key,request);
   if(scope(event)===key)return result;
  }catch{}
  throw Error('无法访问当前网页邮箱，请回到邮局后重试。');
 });
 function reset(){
  manager.reset();
  for(const tab of tabs.items){
   if(!tab.home&&!tab.gateway)continue;
   const wc=tab.view?.webContents;
   if(wc&&!wc.isDestroyed())wc.send('webmail:reset');
  }
 }
 return {
  reset,
  onOwnerChange(){const next=accounts.data?.account.id;if(next!==owner){owner=next;reset();}},
  dispose(){if(!disposed){disposed=true;ipcMain.removeHandler('webmail:request');manager.dispose();}},
 };
}
