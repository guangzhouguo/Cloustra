const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('cloustraScreenshot',{
 language:process.argv.includes('--cloustra-language=en')?'en':'zh-CN',
 action:action=>ipcRenderer.invoke('screenshot:action',action),
});
