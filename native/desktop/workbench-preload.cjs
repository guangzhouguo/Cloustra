const {contextBridge,ipcRenderer}=require('electron');
const origin=process.argv.find(value=>value.startsWith('--cloustra-workbench-origin='))?.slice('--cloustra-workbench-origin='.length);
// Sandboxed preloads cannot import the shared schema. Reject unexpected
// fields before IPC. The main process validates again against modelSetupOperation.
function validModelSetup(handle,op){
 const shape=(obj,...keys)=>obj&&typeof obj==='object'&&!Array.isArray(obj)&&
  Object.keys(obj).length===keys.length&&keys.every(key=>Object.hasOwn(obj,key));
 const uuid=value=>typeof value==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value);
 if(!uuid(handle)||!shape(op,'action','input')||op.action!=='model-setup')return false;
 const input=op.input;
 if(input===null)return true;
 const initial=shape(input,'ticket','publicKey','model','box')&&['deepseek-flash','deepseek-v4-pro'].includes(input.model);
 const signed=shape(input,'ticket','publicKey','intent','box','owner')&&['edit','manage'].includes(input.intent)&&
  shape(input.owner,'publicKey','signature')&&
  typeof input.owner.publicKey==='string'&&/^[A-Za-z0-9+/]{122}==$/.test(input.owner.publicKey)&&
  typeof input.owner.signature==='string'&&/^[A-Za-z0-9+/]{86}==$/.test(input.owner.signature);
 if(!(initial||signed)||!uuid(input.ticket)||!shape(input.box,'iv','data'))return false;
 const {iv,data}=input.box;
 return typeof input.publicKey==='string'&&/^[A-Za-z0-9+/]{87}=$/.test(input.publicKey)&&
  typeof iv==='string'&&/^[A-Za-z0-9+/]{16}$/.test(iv)&&
  typeof data==='string'&&data.length>=24&&data.length<=(signed&&input.intent==='manage'?16384:6144)&&data.length%4===0&&/^[A-Za-z0-9+/]+={0,2}$/.test(data);
}
if(process.isMainFrame&&location.origin===origin){
 if(location.protocol==='http:'&&['127.0.0.1','[::1]'].includes(location.hostname)&&location.pathname==='/'){
  // Transient activation can outlive an unrelated click. Require this button's
  // trusted click (including keyboard activation), once, during its dispatch.
  let click;
  window.addEventListener('click',event=>{
   const button=event.isTrusted&&event.target?.closest?.('dialog.about-cloustra[open] button[data-cloustra-action]:enabled');
   click=button?{event,action:button.dataset.cloustraAction}:null;
  },true);
  function invokeClicked(action){
   if(!click?.event.eventPhase||click.action!==action||!navigator.userActivation.isActive)return Promise.resolve(false);
   click=null;
   return ipcRenderer.invoke('workbench:about',action).catch(()=>false);
  }
  contextBridge.exposeInMainWorld('cloustraAbout',{
   info:()=>ipcRenderer.invoke('workbench:about','info').catch(()=>null),
   check:()=>navigator.userActivation.isActive?ipcRenderer.invoke('workbench:about','check').catch(()=>false):Promise.resolve(false),
   openFullDiskAccess:()=>invokeClicked('openFullDiskAccess'),
   quitAndStop:()=>invokeClicked('quitAndStop'),
  });
 }
 if(process.platform==='linux'&&location.pathname==='/'&&location.hostname==='127.0.0.1'){
  contextBridge.exposeInMainWorld('cloustraUpdateWork',{listen:handle=>{
   const listener=async(_event,id,request)=>{
    let result=null;
    try{result=await handle(request);}catch{}
    ipcRenderer.send('update-work:result',id,result);
   };
   ipcRenderer.on('update-work:request',listener);
   ipcRenderer.send('update-work:ready');
   return ()=>ipcRenderer.removeListener('update-work:request',listener);
  }});
 }
 ipcRenderer.on('keyring:lock',()=>window.dispatchEvent(new Event('cloustra:keyring-lock')));
 contextBridge.exposeInMainWorld('cloustraPersonalKeyring',{
  connect:()=>ipcRenderer.invoke('keyring:operation',null),
  send:async(handle,op)=>{
   if(op?.action==='model-setup'&&!validModelSetup(handle,op))throw Error('模型设置请求无效。');
   return ipcRenderer.invoke('keyring:operation',handle,op);
  },
  websiteTrusted:handle=>ipcRenderer.invoke('keyring:operation',handle,{action:'website-trusted'}),
  trustWebsite:(handle,status,token)=>ipcRenderer.invoke('keyring:operation',handle,{action:'website-trust',status,token}),
 });
 const mailPage=/^\/(?:_developer-preview\/(?:r\/[A-Za-z0-9][A-Za-z0-9._-]{0,95}\/)?)?(?:index\.html)?$/.test(location.pathname)||
  /^\/computers\/[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}\/$/i.test(location.pathname);
 if(mailPage&&process.platform==='darwin')contextBridge.exposeInMainWorld('cloustraClipboardFile',{begin:()=>{
  if(!navigator.userActivation.isActive)throw Error('Click required');
  const deadline=Date.now()+120000;
  let used=false;
  return (name,bytes)=>{
   if(used||Date.now()>deadline)throw Error('Clipboard action expired');
   used=true;
   return ipcRenderer.invoke('clipboard:copy-file',name,bytes);
  };
 }});
 if(mailPage)contextBridge.exposeInMainWorld('cloustraMailOAuth',{openGoogle:url=>ipcRenderer.invoke('mail-oauth:open-google',url)});
 if(mailPage)contextBridge.exposeInMainWorld('cloustraOfficialMail',{
  prepare:(provider,address)=>ipcRenderer.invoke('official-mail:open',provider,address,'prepare').then(()=>{}),
  open:(provider,address,action)=>navigator.userActivation.isActive&&['inbox','compose'].includes(action)
   ?ipcRenderer.invoke('official-mail:open',provider,address,action):Promise.resolve(false),
 });
 if(mailPage)contextBridge.exposeInMainWorld('cloustraWebmail',{
  request:input=>ipcRenderer.invoke('webmail:request',input),
  subscribe:callback=>{
   const listener=()=>callback();
   const reset=()=>callback(true);
   ipcRenderer.on('webmail:changed',listener);
   ipcRenderer.on('webmail:reset',reset);
   return ()=>{
    ipcRenderer.removeListener('webmail:changed',listener);
    ipcRenderer.removeListener('webmail:reset',reset);
   };
  },
 });
 contextBridge.exposeInMainWorld('cloustraPaintPackage',{
  read:digest=>ipcRenderer.invoke('paint:package','read',digest),save:(bytes,digest)=>ipcRenderer.invoke('paint:package','save',digest,bytes),remove:()=>ipcRenderer.invoke('paint:package','remove'),
 });
 contextBridge.exposeInMainWorld('cloustraWorkspaceView',{
  read:()=>ipcRenderer.invoke('workspace-view:action','read'),
  update:(value,seed=false)=>ipcRenderer.invoke('workspace-view:action',seed?'seed':'update',value),
  surface:value=>ipcRenderer.invoke('workspace-view:action','surface',value),
  onApply:callback=>{const listener=(_event,value)=>callback(value);ipcRenderer.on('workspace-view:apply',listener);return()=>ipcRenderer.removeListener('workspace-view:apply',listener);},
 });
 contextBridge.exposeInMainWorld('cloustraWorkspaceBar',{
 setInline:value=>ipcRenderer.invoke('workspace-bar:enabled',value,true),
 show:panel=>ipcRenderer.invoke('workspace-bar:show',panel),
 onReconnect:callback=>{const listener=()=>callback();ipcRenderer.on('workspace-bar:reconnect',listener);return()=>ipcRenderer.removeListener('workspace-bar:reconnect',listener);},
 setEnabled:(enabled,inline=false,townMessages=false)=>ipcRenderer.invoke('workspace-bar:enabled',enabled,inline,townMessages),
 setAppearance:(design,color,scenery)=>ipcRenderer.invoke('workspace-bar:appearance',design,color,scenery),
 openWebTab:()=>navigator.userActivation.isActive?ipcRenderer.invoke('workspace-bar:menu','new-tab'):Promise.resolve(false),
 openMessages:()=>navigator.userActivation.isActive?ipcRenderer.invoke('workspace-bar:menu','messages'):Promise.resolve(false),
 onDeviceName:callback=>{
  const listener=(_event,name)=>callback(name);ipcRenderer.on('workspace-bar:device-name',listener);
  void ipcRenderer.invoke('workspace-bar:menu','device-name').catch(()=>{});
  return ()=>ipcRenderer.removeListener('workspace-bar:device-name',listener);
 },
 onWebTabs:callback=>{
  const listener=(_event,tabs)=>callback(tabs);ipcRenderer.on('workspace-bar:web-tabs',listener);
  void ipcRenderer.invoke('workspace-bar:menu','list-tabs').catch(()=>{});
  return ()=>ipcRenderer.removeListener('workspace-bar:web-tabs',listener);
 },
 webTabAction:(action,id)=>navigator.userActivation.isActive&&['select','close'].includes(action)?ipcRenderer.invoke('workspace-bar:menu',action+'-tab',id):Promise.resolve(false),
 openMenu:menu=>navigator.userActivation.isActive?ipcRenderer.invoke('workspace-bar:menu',menu):Promise.resolve(false),
 onCommand:callback=>{const listener=(_event,command)=>callback(command);ipcRenderer.on('workspace-bar:command',listener);return()=>ipcRenderer.removeListener('workspace-bar:command',listener);},
});
 contextBridge.exposeInMainWorld('cloustraDocumentTabs',{version:1,report:state=>ipcRenderer.invoke('document-tabs:state',state),onCommand:callback=>{const listener=(_event,value)=>callback(value);ipcRenderer.on('document-tabs:command',listener);return()=>ipcRenderer.removeListener('document-tabs:command',listener);}});
 contextBridge.exposeInMainWorld('cloustraBrowserExtensions',{version:1,capabilities:{storeInstall:true,updates:true,rollback:true},request:value=>ipcRenderer.invoke('browser-extensions:action',value)});
 contextBridge.exposeInMainWorld('cloustraFileSync',{targets:()=>ipcRenderer.invoke('file-sync:action',{action:'targets'}),reauthorize:input=>ipcRenderer.invoke('file-sync:action',{action:'reauthorize',input}),folders:input=>ipcRenderer.invoke('file-sync:action',{action:'folders',input}),configure:input=>ipcRenderer.invoke('file-sync:action',{action:'configure',input})});
 contextBridge.exposeInMainWorld('cloustraConsoleDownloads',{uploads:true,report:(source,rows)=>ipcRenderer.invoke('console-downloads:report',source,rows)});
 contextBridge.exposeInMainWorld('cloustraCollaboration',{embedded:true,devices:()=>ipcRenderer.invoke('collaboration:action',{action:'devices'}),open:(id,lease)=>ipcRenderer.invoke('collaboration:action',{action:'open',id,lease}),layout:(lease,bounds)=>ipcRenderer.invoke('collaboration:action',{action:'layout',lease,bounds}),close:lease=>ipcRenderer.invoke('collaboration:action',{action:'close',lease})});
 contextBridge.exposeInMainWorld('cloustraSpaces',{version:1,open:invitation=>ipcRenderer.invoke('spaces:open',{invitation}),share:card=>ipcRenderer.invoke('spaces:share',{card})});
 contextBridge.exposeInMainWorld('cloustraPages',{
  show:id=>navigator.userActivation.isActive?ipcRenderer.invoke('page:show',id):Promise.reject(Error('请点击打开网页。')),
 });
 const task=message=>ipcRenderer.invoke('task-browser:action',message);
 contextBridge.exposeInMainWorld('cloustraTaskBrowser',{version:1,onWake(callback){
  const listener=()=>callback();ipcRenderer.on('task-browser:wake',listener);
  return ()=>ipcRenderer.removeListener('task-browser:wake',listener);
 },begin:()=>task({action:'begin'}),end:lease=>task({action:'end',lease}),state:()=>task({action:'state'}),execute:(job,lease)=>task({action:'execute',job,lease}),ack:id=>task({action:'ack',id})});
 const send=message=>ipcRenderer.invoke('workbench:action',message).catch(()=>false);
 contextBridge.exposeInMainWorld('webkit',{messageHandlers:{butlerApps:{postMessage:send}}});
 contextBridge.exposeInMainWorld('cloustraDesktop',{openBrowser:()=>send({action:'browser'}),openFuel:()=>send({action:'fuel'}),openConference:()=>send({action:'conference'})});
 ipcRenderer.on('workbench:connections',()=>window.dispatchEvent(new Event('cloustra-open-connections')));
 ipcRenderer.on('workbench:select',(_event,id)=>{if(['butler','codex','chatgpt','zcode','paint'].includes(id))window.dispatchEvent(new CustomEvent('butler-select-app',{detail:{id}}));});
}
