// Signal that the visible mailbox may have changed. No bridge, form values,
// page URLs, cookies, or message data are sent by this preload.
const {ipcRenderer}=require('electron');
const mail=location.origin==='https://mail.google.com'&&/^\/mail(?:\/|$)/.test(location.pathname)||
 ['https://mail.qq.com','https://wx.mail.qq.com','https://w.mail.qq.com'].includes(location.origin);
if(process.isMainFrame&&mail){
 let timer,frameDoc;
 const changed=()=>{
  if(!timer)timer=setTimeout(()=>{timer=undefined;ipcRenderer.send('webmail:dirty');},600);
 };
 const options={childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:['aria-hidden','hidden','aria-current','aria-disabled','class']};
 const main=new MutationObserver(changed),child=new MutationObserver(changed);
 const frames='iframe#canvas_frame,iframe#mainFrame,iframe[name="mainFrame"]';
 const attach=()=>{
  const doc=document.querySelector(frames)?.contentDocument;
  if(frameDoc!==doc){child.disconnect();frameDoc=doc;if(doc)child.observe(doc,options);}
  changed();
 };
 main.observe(document,options);
 window.addEventListener('load',e=>{if(e.target===document||e.target?.matches?.(frames))attach();},true);
 window.addEventListener('pageshow',()=>{main.observe(document,options);attach();});
 window.addEventListener('pagehide',()=>{clearTimeout(timer);timer=undefined;main.disconnect();child.disconnect();frameDoc=null;});
}
