const {contextBridge,ipcRenderer}=require('electron');
const prefix='--cloustra-keyring-url=';
const entry=process.argv.find(value=>value.startsWith(prefix))?.slice(prefix.length);
// Sandboxed preloads cannot import the shared schema. Reject unexpected
// fields before IPC. The main process validates again against modelSetupOperation.
function validModelSetup(handle,op){
 const shape=(obj,...keys)=>obj&&typeof obj==='object'&&!Array.isArray(obj)&&
  Object.keys(obj).length===keys.length&&keys.every(key=>Object.hasOwn(obj,key));
 const uuid=value=>typeof value==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value);
 if(!uuid(handle)||!shape(op,'action','input')||op.action!=='model-setup')return false;
 const input=op.input;
 if(input===null)return true;
 const initial=shape(input,'ticket','publicKey','model','box')&&['deepseek-flash','deepseek-v4-pro'].includes(input.model);
 const signed=shape(input,'ticket','publicKey','intent','box','owner')&&['edit','manage'].includes(input.intent)&&
  shape(input.owner,'publicKey','signature')&&
  typeof input.owner.publicKey==='string'&&/^[A-Za-z0-9+/]{122}==$/.test(input.owner.publicKey)&&
  typeof input.owner.signature==='string'&&/^[A-Za-z0-9+/]{86}==$/.test(input.owner.signature);
 if(!(initial||signed)||!uuid(input.ticket)||!shape(input.box,'iv','data'))return false;
 const {iv,data}=input.box;
 return typeof input.publicKey==='string'&&/^[A-Za-z0-9+/]{87}=$/.test(input.publicKey)&&
  typeof iv==='string'&&/^[A-Za-z0-9+/]{16}$/.test(iv)&&
  typeof data==='string'&&data.length>=24&&data.length<=(signed&&input.intent==='manage'?16384:6144)&&data.length%4===0&&/^[A-Za-z0-9+/]+={0,2}$/.test(data);
}
if(process.isMainFrame&&location.href===entry&&location.protocol==='http:'&&location.hostname==='127.0.0.1'&&
   location.pathname==='/'&&location.search==='?keyringOverlay=1'&&!location.hash){
 contextBridge.exposeInMainWorld('cloustraPersonalKeyring',{
  connect:()=>ipcRenderer.invoke('keyring:operation',null),
  send:async(handle,op)=>{
   if(op?.action==='model-setup'&&!validModelSetup(handle,op))throw Error('模型设置请求无效。');
   return ipcRenderer.invoke('keyring:operation',handle,op);
  },
 });
 // The loopback page has separate storage from the requesting console. Keep
 // only the shell's language here, including updates before React subscribes.
 const initial=process.argv.includes('--cloustra-language=en')?'en':'zh-CN';
 let language=initial;
 const listeners=new Set();
 ipcRenderer.on('keyring:language',(_event,next)=>{
  if((next!=='en'&&next!=='zh-CN')||next===language)return;
  language=next;
  for(const listener of listeners)listener(language);
 });
 contextBridge.exposeInMainWorld('cloustraKeyringOverlay',{
  mode:process.argv.includes('--cloustra-keyring-mode=model')?'model':'credentials',
  language:initial,
  onLanguage:listener=>{
   listeners.add(listener);
   if(language!==initial)listener(language);
   return ()=>listeners.delete(listener);
  },
  close:()=>ipcRenderer.invoke('keyring:navigate','close'),
 });
}
