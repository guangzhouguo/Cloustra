// Test-only native editing input. Never included in the packaged application.
const {ipcRenderer,webFrame}=require('electron');
ipcRenderer.on('fixture:edit',(_event,requestId,text)=>{
 ipcRenderer.send('fixture:editing',requestId,'received');
 try{const input=document.querySelector('input');input.focus();input.select();ipcRenderer.send('fixture:editing',requestId,'focused',{active:document.activeElement===input,visibility:document.visibilityState});webFrame.insertText(text);ipcRenderer.send('fixture:edited',requestId,input.value===text);}catch(e){ipcRenderer.send('fixture:edited',requestId,false,e.message);}
});
