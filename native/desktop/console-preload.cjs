const {contextBridge,ipcRenderer}=require('electron');
const target=process.argv.find(value=>value.startsWith('--cloustra-console-url='))?.slice('--cloustra-console-url='.length);
let allowed=false;
try{const url=new URL(target);allowed=process.isMainFrame&&location.origin===url.origin&&location.pathname===url.pathname;}catch{}
// Older hosts cache fitted conversation heights across connection/header changes.
// Keep this compatibility repair local to the exact paired top-level console;
// newer hosts own their geometry via CSS or data-fit-viewport. No chat text,
// credentials, input events or scroll positions are read or changed here.
if(allowed)window.addEventListener('DOMContentLoaded',()=>{
 const style=document.createElement('style');style.dataset.cloustraConsoleLayout='true';
 style.textContent=`@media (max-width:799px), (any-pointer:coarse) {
 :root:not([data-mobile-keyboard="true"]) :is(.workspace-shell,.office-session-page) .composer-wrap:has(.compact-composer textarea:focus) {padding-bottom:6px!important}
 :root:not([data-mobile-keyboard="true"]) :is(.workspace-shell,.office-session-page) .codex-composer-wrap:has(.compact-composer textarea:focus) {padding-bottom:calc(6px + env(safe-area-inset-bottom))!important}
 }`;
 document.head.append(style);
 const observed=new Set();let frame=0;
 const schedule=()=>{if(!frame)frame=requestAnimationFrame(measure);};
 const resize=new ResizeObserver(schedule);
 function measure(){
  frame=0;const next=new Set();
  for(const surface of document.querySelectorAll('.town-office.is-conversation .office-desktop[data-office-scale="100"]:not([data-fit-viewport])')){
   if(!surface.getClientRects().length)continue;
   const town=surface.closest('.town-workspace'),shell=town?.closest('.workspace-shell');
   if(!town||!shell)continue;
   const bottom=Math.min(town.getBoundingClientRect().bottom,shell.getBoundingClientRect().bottom);
   const height=Math.max(1,Math.floor(bottom-surface.getBoundingClientRect().top));
   const space=surface.querySelector(':scope > .office-scaled-space'),plane=space?.querySelector(':scope > .office-desktop-plane');
   const conversation=plane?.querySelector(':scope > .office-inline-session.is-fitted:not([hidden])');
   if(!conversation||!space.style.height.endsWith('px')||!plane.style.height.endsWith('px'))continue;
   for(const element of [space,plane,conversation])if(element.style.height!==`${height}px`)element.style.height=`${height}px`;
   for(let parent=surface.parentElement;parent;parent=parent.parentElement){next.add(parent);if(parent===shell)break;}
  }
  for(const element of observed)if(!next.has(element)){resize.unobserve(element);observed.delete(element);}
  for(const element of next)if(!observed.has(element)){resize.observe(element);observed.add(element);}
 }
 const changes=new MutationObserver(schedule);
 changes.observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['hidden','data-office-scale','data-fit-viewport']});
 window.addEventListener('resize',schedule);window.addEventListener('butler-mobile-viewport-change',schedule);schedule();
 window.addEventListener('pagehide',()=>{changes.disconnect();resize.disconnect();cancelAnimationFrame(frame);window.removeEventListener('resize',schedule);window.removeEventListener('butler-mobile-viewport-change',schedule);},{once:true});
},{once:true});
if(allowed&&process.platform==='darwin')contextBridge.exposeInMainWorld('cloustraClipboardFile',{begin:()=>{
  if(!navigator.userActivation.isActive)throw Error('Click required');
  const deadline=Date.now()+120000;
  let used=false;
  return (name,bytes)=>{
   if(used||Date.now()>deadline)throw Error('Clipboard action expired');
   used=true;
   return ipcRenderer.invoke('clipboard:copy-file',name,bytes);
  };
 }});
if(allowed)contextBridge.exposeInMainWorld('cloustraMailOAuth',{openGoogle:url=>ipcRenderer.invoke('mail-oauth:open-google',url)});
if(allowed)contextBridge.exposeInMainWorld('cloustraOfficialMail',{
  prepare:(provider,address)=>ipcRenderer.invoke('official-mail:open',provider,address,'prepare').then(()=>{}),
  open:(provider,address,action)=>navigator.userActivation.isActive&&['inbox','compose'].includes(action)
   ?ipcRenderer.invoke('official-mail:open',provider,address,action):Promise.resolve(false),
 });
if(allowed)contextBridge.exposeInMainWorld('cloustraWebmail',{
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
if(allowed)contextBridge.exposeInMainWorld('cloustraPaintPackage',{
 read:digest=>ipcRenderer.invoke('paint:package','read',digest),save:(bytes,digest)=>ipcRenderer.invoke('paint:package','save',digest,bytes),remove:()=>ipcRenderer.invoke('paint:package','remove'),
});
if(allowed)contextBridge.exposeInMainWorld('cloustraOfficeRelay',{origin:()=>ipcRenderer.invoke('onlyoffice:relay-origin')});
if(allowed)contextBridge.exposeInMainWorld('cloustraDocumentTabs',{version:1,report:state=>ipcRenderer.invoke('document-tabs:state',state),onCommand:callback=>{const listener=(_event,value)=>callback(value);ipcRenderer.on('document-tabs:command',listener);return()=>ipcRenderer.removeListener('document-tabs:command',listener);}});
// The remote page reports only route/document labels and receives their selection.
// It never receives the local workbench/task bridge or account credentials.
if(allowed)contextBridge.exposeInMainWorld('cloustraWorkspaceView',{
 read:()=>ipcRenderer.invoke('workspace-view:action','read'),
 update:(value,seed=false)=>ipcRenderer.invoke('workspace-view:action',seed?'seed':'update',value),
 surface:value=>ipcRenderer.invoke('workspace-view:action','surface',value),
 onApply:callback=>{const listener=(_event,value)=>callback(value);ipcRenderer.on('workspace-view:apply',listener);return()=>ipcRenderer.removeListener('workspace-view:apply',listener);},
});
if(allowed)contextBridge.exposeInMainWorld('cloustraWorkspaceBar',{
 setInline:value=>ipcRenderer.invoke('workspace-bar:enabled',value,true),
 show:panel=>ipcRenderer.invoke('workspace-bar:show',panel),
 onReconnect:callback=>{const listener=()=>callback();ipcRenderer.on('workspace-bar:reconnect',listener);return()=>ipcRenderer.removeListener('workspace-bar:reconnect',listener);},
 setEnabled:(enabled,inline=false,townMessages=false)=>ipcRenderer.invoke('workspace-bar:enabled',enabled,inline,townMessages),
 setAppearance:(design,color,scenery)=>ipcRenderer.invoke('workspace-bar:appearance',design,color,scenery),
 // User-initiated navigation only. The remote document gets no vault API.
 openKeyring:mode=>{
  if(!navigator.userActivation.isActive)return Promise.resolve(false);
  return mode==='model'?ipcRenderer.invoke('keyring:navigate','open','model'):ipcRenderer.invoke('keyring:navigate','open');
 },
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
if(allowed)contextBridge.exposeInMainWorld('cloustraPages',{
 show:id=>navigator.userActivation.isActive?ipcRenderer.invoke('page:show',id):Promise.reject(Error('请点击打开网页。')),
});
if(allowed)contextBridge.exposeInMainWorld('cloustraConsoleRoute',{
 report:state=>ipcRenderer.invoke('console-route:state',state),
 onSelect:callback=>{const listener=(_event,value)=>callback(value);ipcRenderer.on('console-route:select',listener);return()=>ipcRenderer.removeListener('console-route:select',listener);},
});

if(allowed)contextBridge.exposeInMainWorld('cloustraCollaboration',{embedded:true,devices:()=>ipcRenderer.invoke('collaboration:action',{action:'devices'}),open:(id,lease)=>ipcRenderer.invoke('collaboration:action',{action:'open',id,lease}),layout:(lease,bounds)=>ipcRenderer.invoke('collaboration:action',{action:'layout',lease,bounds}),close:lease=>ipcRenderer.invoke('collaboration:action',{action:'close',lease})});
if(allowed)contextBridge.exposeInMainWorld('cloustraConsoleDownloads',{uploads:true,report:(source,rows)=>ipcRenderer.invoke('console-downloads:report',source,rows)});
