const {contextBridge,ipcRenderer}=require('electron');
if(process.isMainFrame&&location.protocol==='file:')contextBridge.exposeInMainWorld('cloustraSync',{
 invoke:(action,input)=>ipcRenderer.invoke('sync:action',{action,input}),
 onState:callback=>{const listener=(_event,value)=>callback(value);ipcRenderer.on('sync:state',listener);return()=>ipcRenderer.removeListener('sync:state',listener);},
});
