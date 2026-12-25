const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('butlerDirect',{
 signal:(path,method,body)=>ipcRenderer.invoke('direct:signal',{path,method,body}),
 result:(id,error)=>ipcRenderer.send('direct:result',{id,error}),
 packet:bytes=>ipcRenderer.send('direct:packet',bytes),
 state:value=>ipcRenderer.send('direct:state',value),
 commands:callback=>ipcRenderer.on('direct:command',(_event,request)=>callback(request)),
});
