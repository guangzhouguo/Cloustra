import {documentTabCaller} from './document-tabs.mjs';

// Never select a different device or give the connected document a keyring
// handle. Only the independent loopback view belongs to this visit.
export function keyringNavigation({tabs,accounts,home,workspaces,window,createView,blocked=()=>false,language=()=>'zh-CN'}){
 let visit;
 const entry=home&&new URL('?keyringOverlay=1',home).href;
 function valid(v){
  try{
   const {source,event,accountId,sessionId,brainId,hostId}=v;
   const data=accounts.data,device=workspaces.catalog.get(source.deviceId),target=source.context.target;
   const expected=target.development?device?.developmentTarget:device?.target;
   const selected=data?.hosts.find(row=>row.id===hostId);
   if(window.isDestroyed()||blocked()||tabs.hidden||source!==tabs.current()||source!==workspaces.consoleTab||
      !source.gateway||!source.workspace||source.closing||source.loadFailed||source.readinessFailed||
      source.context.mode!=='connected'||!source.view?.getVisible()||event.sender.isDestroyed()||
      event.senderFrame.url!==v.url||source.navigation!==v.navigation||workspaces.generation!==v.selection||
      documentTabCaller(event,tabs,home)!==source||!accountId||!sessionId||!hostId||!brainId||
      accounts.generation!==v.generation||data?.account.id!==accountId||data.account.brainId!==brainId||
      data.session.id!==sessionId||!(data.session.expiresAt>Date.now())||!data.hosts.some(row=>row.id===brainId)||
      workspaces.catalog.accountId!==accountId||!device?.available||device.hostId!==hostId||
      expected?.accountId!==accountId||expected.id!==target.id||expected.url!==target.url||target.accountId!==accountId||
      selected?.url!==target.id||(target.development?selected.developmentUrl:selected.url)!==target.url)return false;
   accounts.credential(accountId);
   return true;
  }catch{return false;}
 }
 function dismiss(v,restore=false){
  if(!v||visit!==v)return;
  visit=undefined;
  clearTimeout(v.timer);
  for(const [emitter,event,listener] of v.listeners)emitter.off(event,listener);
  const wc=v.view.webContents;
  if(!window.isDestroyed()){
   window.contentView.removeChildView(v.view);
   if(v.protected)window.setContentProtection(false);
  }
  if(!wc.isDestroyed())wc.close();
  if(restore&&valid(v)&&window.isFocused())v.event.sender.focus();
 }
 function clear(){dismiss(visit);}
 function refresh(){
  const v=visit;if(!v)return;
  if(!valid(v)||v.view.webContents.isDestroyed())return dismiss(v);
  const next=language();
  if(v.ready&&v.language!==next){
   v.view.webContents.send('keyring:language',next);
   v.language=next;
  }
  const bounds=v.source.view.getBounds();
  v.view.setBounds(bounds);
  // A collaboration view may have been moved to the front during layout.
  if(window.contentView.children.at(-1)!==v.view)window.contentView.addChildView(v.view);
 }
 function owns(event){return !!visit&&visit.view.webContents===event.sender;}
 function assertOverlay(event){
  if(!owns(event)||!valid(visit)||event.sender.isDestroyed()||event.senderFrame!==event.sender.mainFrame||
     event.senderFrame!==visit.frame||event.senderFrame.url!==entry||!visit.view.getVisible())
   throw Error('请在当前工作台重新打开密码串。');
 }
 function devices(hosts){
  const {brainId,hostId}=visit;
  return {brain:hosts.find(h=>h.id===brainId)?.name,selected:hosts.find(h=>h.id===hostId)?.name,
   selectedBrain:hostId===brainId,remote:true};
 }
 async function navigate(event,action,mode){
  let v;
  try{
   if(mode!==undefined&&(action!=='open'||mode!=='model'))return false;
   if(action==='close'){
    assertOverlay(event);
    dismiss(visit,true);return true;
   }
   if(action!=='open'||visit||!workspaces.localContext||!entry||!window.isFocused()||!event.sender.isFocused())return false;
   const source=documentTabCaller(event,tabs,home),data=accounts.data;
   v={source,event:{sender:event.sender,senderFrame:event.senderFrame},listeners:[],
    url:event.senderFrame.url,navigation:source.navigation,selection:workspaces.generation,
    accountId:source.context.target.accountId,hostId:workspaces.catalog.get(source.deviceId)?.hostId,
    sessionId:data?.session.id,brainId:data?.account.brainId,generation:accounts.generation};
   if(!valid(v))return false;
   v.language=language();
   v.view=createView(entry,{language:v.language,mode:mode??'credentials'});visit=v;
   const wc=v.view.webContents;
   const on=(emitter,event,fn)=>{emitter.on(event,fn);v.listeners.push([emitter,event,fn]);};
   const stop=()=>dismiss(v);
   for(const name of ['destroyed','render-process-gone'])on(event.sender,name,stop);
   on(event.sender,'did-start-navigation',(_event,url,inPlace,main)=>{
    if(main!==false&&(!inPlace||url!==v.url))stop();
   });
   for(const name of ['hide','minimize','blur'])on(window,name,stop);
   for(const name of ['destroyed','render-process-gone'])on(wc,name,stop);
   for(const name of ['will-navigate','will-redirect','will-attach-webview'])on(wc,name,e=>e.preventDefault());
   wc.setWindowOpenHandler(()=>({action:'deny'}));
   on(wc,'did-navigate',(_event,url,status)=>{
    if(v.frame||url!==entry||status!==200)return stop();
    v.frame=wc.mainFrame;
   });
   // Catch a language change during navigation once the preload is listening.
   on(wc,'dom-ready',()=>{v.ready=true;refresh();});
   on(wc,'did-navigate-in-page',(_event,url,main)=>{if(main&&url!==entry)stop();});
   // The renderer handles ordinary transient blur (e.g. a confirm dialog).
   // Never leave a connected renderer focused behind a visible password field.
   on(event.sender,'focus',stop);
   if(window.setContentProtection&&!window.isContentProtected()){
    window.setContentProtection(true);v.protected=true;
   }
   v.view.setBackgroundColor('#00000000');
   v.view.setVisible(false);
   window.contentView.addChildView(v.view);
   refresh();
   v.view.setVisible(true);wc.focus();
   v.timer=setTimeout(()=>dismiss(v,true),15000);
   await wc.loadURL(entry);
   if(visit!==v)return false;
   if(!valid(v)||!v.frame||v.frame!==wc.mainFrame||v.frame.url!==entry){dismiss(v,true);return false;}
   clearTimeout(v.timer);
   wc.focus();return true;
  }catch{
   dismiss(v,true);return false;
  }
 }
 return {navigate,assertOverlay,owns,devices,clear,refresh,get opened(){return !!visit;}};
}
