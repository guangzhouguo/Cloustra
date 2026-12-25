const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('cloustraWebPassword',{
  context:()=>ipcRenderer.invoke('website-password:panel','context'),
  request:(handle,action,value)=>ipcRenderer.invoke('website-password:panel',action,handle,value),
  onHighlight:callback=>{ipcRenderer.on('website-password:highlight',(_event,index)=>callback(index));},
  onDisplay:callback=>{ipcRenderer.on('website-password:display',(_event,handle)=>callback(handle));},
});
