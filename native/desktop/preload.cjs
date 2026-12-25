const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('butlerBrowser',{
 removeOfflineDevice:request=>ipcRenderer.invoke('devices:remove-offline',request),
 readDeviceQuota:key=>ipcRenderer.invoke('device-quota:read',key),
 consumeDeviceResetCredit:(key,body)=>ipcRenderer.invoke('device-quota:consume-reset-credit',key,body),
 action:request=>ipcRenderer.invoke('browser:action',request),
 openWebsitePasswords:()=>ipcRenderer.invoke('website-password:open'),
 onState:callback=>ipcRenderer.on('browser:state',(_event,state)=>callback(state)),
 onAddress:callback=>ipcRenderer.on('browser:focus-address',()=>callback()),
 onDownloadProgress:callback=>ipcRenderer.on('console-downloads:progress',(_event,rows)=>callback(rows)),
});
