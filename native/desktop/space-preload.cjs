const {contextBridge,ipcRenderer}=require('electron');
const receiver=process.argv.includes('--cloustra-space-receiver'),origin=process.argv.find(v=>v.startsWith('--cloustra-space-social-origin='))?.slice('--cloustra-space-social-origin='.length);
if(process.isMainFrame&&((receiver&&location.protocol==='file:'&&location.pathname.endsWith('/space-receiver.html'))||(!receiver&&location.origin===origin&&location.pathname==='/social/'))){
 contextBridge.exposeInMainWorld('cloustraSpaces',{version:1,open:invitation=>ipcRenderer.invoke('spaces:open',{invitation}),...(receiver?{language:process.argv.includes('--cloustra-language=en')?'en':'zh-CN',action:request=>ipcRenderer.invoke('spaces:action',request),onInvitation:callback=>{ipcRenderer.on('spaces:invitation',(_event,value)=>callback(value));}}:{})});
 if(!receiver)contextBridge.exposeInMainWorld('cloustraFuel',{close:()=>ipcRenderer.invoke('fuel:close')});
}
if(process.isMainFrame&&!receiver&&location.origin===origin&&
 (/^\/social\/(?:conferences(?:\/[0-9]{9})?\/?|meet\/[a-f0-9-]{36}\/?)?$/i.test(location.pathname))){
 const initial=process.argv.includes('--cloustra-language=en')?'en':'zh-CN';
 let language=initial;
 const listeners=new Set();
 ipcRenderer.on('social:language',(_event,next)=>{
  if((next!=='en'&&next!=='zh-CN')||next===language)return;
  language=next;
  for(const listener of listeners)listener(language);
 });
 contextBridge.exposeInMainWorld('cloustraCommunity',{
  language:initial,
  onLanguage:listener=>{
   listeners.add(listener);
   if(language!==initial)listener(language);
   return ()=>listeners.delete(listener);
  },
 });
 let pickerResult,shareId,outlineIssue,outlineSurface;
 const surfaceListeners=new Set();
 const updateSurface=surface=>{
  outlineSurface=surface;
  for(const listener of surfaceListeners)listener(surface);
 };
 ipcRenderer.on('meeting:outline-surface',(_event,id,surface)=>{
  if(id!==shareId||!['window','monitor'].includes(surface))return;
  updateOutline(undefined);
  updateSurface(surface);
 });
 const outlineListeners=new Set();
 const updateOutline=issue=>{
  outlineIssue=issue;
  for(const listener of outlineListeners)listener(issue);
 };
 ipcRenderer.on('meeting:outline-unavailable',(_event,id,reason)=>{
  if(id===shareId&&['unidentified','unavailable'].includes(reason)){
   if(reason==='unidentified')updateSurface('unknown');
   updateOutline(reason);
  }
 });
 ipcRenderer.on('meeting:picker-result',(_event,result,id)=>{
  if(!['empty','unavailable','cancelled'].includes(result))return;
  pickerResult=result;
  if(typeof id==='string')ipcRenderer.send('meeting:picker-received',id);
 });
 contextBridge.exposeInMainWorld('cloustraMeeting',{
  cornerVersion:3,
  pickerActive:(id,active)=>{
   if(typeof id==='string'&&id.length===36&&typeof active==='boolean')ipcRenderer.send('meeting:picker-active',id,active);
  },
  onOutlineSurface:listener=>{
   surfaceListeners.add(listener);
   listener(outlineSurface);
   return ()=>surfaceListeners.delete(listener);
  },
  onOutlineIssue:listener=>{
   outlineListeners.add(listener);
   listener(outlineIssue);
   return ()=>outlineListeners.delete(listener);
  },
  pickerResult:()=>{const result=pickerResult;pickerResult=undefined;return result;},
  // Earlier senders sample edge midpoints and can leak these short corner marks.
  shareChanged:(id,surface,protectedCorners,version)=>{
   if(surface!=='stopped'&&(protectedCorners!==true||version!==3))return;
   if(typeof id==='string'&&id.length===36&&['monitor','window','browser','unknown','stopped'].includes(surface)){
    if(surface!=='stopped'||id===shareId){
     if(surface==='stopped'||shareId!==id)updateSurface(undefined);
     shareId=surface==='stopped'?undefined:id;
     updateOutline(undefined);
    }
    ipcRenderer.send('meeting:share-changed',id,surface);
   }
  },
 });
}
