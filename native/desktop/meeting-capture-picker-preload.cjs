const {contextBridge,ipcRenderer}=require('electron');

// Only this local view sees the preview images. The meeting page never receives
// a list of titles, thumbnails or capture identifiers.
contextBridge.exposeInMainWorld('meetingPicker',{
 ready:callback=>{ipcRenderer.once('meeting-picker:show',(_event,state)=>callback(state));},
 choose:index=>{if(Number.isSafeInteger(index)&&index>=0)ipcRenderer.send('meeting-picker:finish',index);},
 cancel:()=>ipcRenderer.send('meeting-picker:finish',null),
});
