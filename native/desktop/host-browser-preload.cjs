const {contextBridge,ipcRenderer}=require('electron');
const target=process.argv.find(value=>value.startsWith('--cloustra-host-browser='))?.slice('--cloustra-host-browser='.length);
let allowed=false;try{const home=new URL(target);allowed=process.isMainFrame&&location.origin===home.origin&&location.pathname===home.pathname&&new URL(location.href).searchParams.get('hostBrowser')==='1';}catch{}
if(allowed)contextBridge.exposeInMainWorld('cloustraHostBrowser',{
 windowId:process.argv.find(value=>value.startsWith('--cloustra-host-window='))?.slice('--cloustra-host-window='.length),
 homepage:process.argv.includes('--cloustra-host-homepage'),
 ready:()=>ipcRenderer.invoke('host-browser:ready'),report:value=>ipcRenderer.invoke('host-browser:state',value),read:value=>ipcRenderer.invoke('host-browser:read',value),
 onCommand:callback=>{const listener=(_event,value)=>callback(value);ipcRenderer.on('host-browser:command',listener);return()=>ipcRenderer.removeListener('host-browser:command',listener);},
});
