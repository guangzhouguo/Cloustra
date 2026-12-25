/** Local development updates only. The read-only control socket returns a per-process
 * proof, never a URL, document ID, draft, or operation which could close a window. */
import {createHash,createHmac,randomBytes,randomUUID} from 'node:crypto';
import {closeSync,fsyncSync,openSync,readFileSync,writeFileSync,linkSync,lstatSync,unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {isNewTabURL} from './new-tab-url.mjs';
import {hasUnsavedInput} from './page-handoff/input-state.mjs';

const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
class UpdateBlocked extends Error {
 constructor(reason){super('Workspace changed');this.reason=reason;}
}
function requireState(value,reason='window'){if(!value)throw new UpdateBlocked(reason);}
function privateFile(path,limit){
 const stat=lstatSync(path);
 requireState(stat.isFile()&&stat.uid===process.getuid()&&!(stat.mode&0o077)&&stat.size<=limit);
 return JSON.parse(readFileSync(path,'utf8'));
}
function saveOnce(path,value){
 const temp=path+'.'+randomUUID();
 const fd=openSync(temp,'wx',0o600);
 try{
  try{writeFileSync(fd,JSON.stringify(value));fsyncSync(fd);}finally{closeSync(fd);}
  linkSync(temp,path);
 }finally{unlinkSync(temp);}
}
function secure(storage){
 return storage.isEncryptionAvailable()&&storage.getSelectedStorageBackend()!=='basic_text';
}
export function sealWork(work,storage){
 if(!work.texts.length&&!work.documents.length)return null;
 const value=JSON.stringify(work);
 requireState(Buffer.byteLength(value)<=2*1024*1024&&secure(storage));
 const encrypted=storage.encryptString(value);
 requireState(storage.decryptString(encrypted)===value);
 return encrypted.toString('base64');
}
function openWork(data,storage){
 if(data===null)return null;
 requireState(secure(storage)&&typeof data==='string');
 return JSON.parse(storage.decryptString(Buffer.from(data,'base64')));
}
export function localRoute(url,home){
 const page=new URL(url),base=new URL(home);
 return page.origin===base.origin&&page.pathname===base.pathname&&!page.hash&&
  /^(?:\?app=[a-z][a-z0-9-]{0,39}(?:&workspaceSession=[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})?)?$/.test(page.search);
}
export function localPages(rows){
 requireState(rows.length>0&&rows.length<=49&&rows.filter(r=>r.active).length===1&&rows.filter(r=>r.home&&r.workspace).length===1);
 requireState(new Set(rows.map(r=>r.id)).size===rows.length);
 for(const row of rows){
  requireState(row.deviceId==='local'&&row.context?.mode==='local'&&!row.context.outdated&&
   !['gateway','management','hostBrowser','sensitive','taskId','handoff','handoffPrepared','handoffRecovery','closing','loginPending','loading'].some(k=>row[k]));
  if(row.home||row.workspace){requireState(row.home&&row.workspace);continue;}
  const url=new URL(row.url);
  requireState((['https:','http:'].includes(url.protocol)&&!url.username&&!url.password)||isNewTabURL(row.url));
 }
 return rows.filter(r=>!r.workspace).map(r=>[r.id,r.url]);
}

// Runs in an isolated world. Only coordinates or a fixed reason can leave it.
export function readingPosition(){
 if(document.readyState!=='complete'||document.designMode==='on'||document.querySelector(
  '[contenteditable]:not([contenteditable="false"]),[role=textbox]:not(input):not(textarea),[role=combobox]:not(input):not(select):not(textarea),iframe,frame,object,embed,canvas,dialog[open],[aria-modal=true],audio,video'
 ))return null;
 // The preload also checks real edits. Do not rely on input events alone:
 // autofill, restored fields and scripts can populate controls silently.
 for(const form of document.forms)if(form.method!=='get')return null;
 const params=new URLSearchParams(location.search);
 function isSearch(field){
  const hint=field.getAttribute('autocomplete');
  if(hint&&!/^(on|off)$/i.test(hint))return false;
  const form=field.form;
  if(form){
   const action=new URL(form.action,document.baseURI);
   if(action.origin!==location.origin||action.username||action.password)return false;
   if(Array.from(form.elements).some(el=>el.hasAttribute('formmethod')||el.hasAttribute('formaction')))return false;
  }
  const searchName=/^(q|query|search|search_query|keyword|keywords)$/i.test(field.name);
  const searchRole=field.matches('[role=searchbox]')||!!field.closest('search')||form?.matches('[role=search]');
  // Some search engines render their query as a multiline combobox.
  // A general-purpose textarea, even beside a search box, remains protected.
  if(field.localName==='textarea')return !!form&&searchName&&searchRole;
  return field.type==='search'||field.matches('[role=searchbox]')||!!form&&searchName;
 }
 function knownSearch(field){
  // No value is saved. The original page supplies the default, or its own
  // GET URL already contains this exact query. A real edit still vetoes both.
  if(!field.value||field.defaultValue&&field.value!==field.defaultValue)return false;
  const values=field.name?params.getAll(field.name):[];
  return values.length?values.length===1&&values[0]===field.value:field.value===field.defaultValue;
 }
 for(const field of document.querySelectorAll('input,select,textarea')){
  if(field.localName==='select'){
   const options=Array.from(field.options);
   if(options.some(o=>o.selected!==o.defaultSelected)){
    // Chromium skips disabled placeholders and disabled option groups.
    const implicitFirst=!field.multiple&&field.size<=1&&!options.some(o=>o.defaultSelected)&&
     field.selectedIndex===options.findIndex(o=>!o.matches(':disabled'));
    if(!implicitFirst)return 'web-input';
   }
   continue;
  }
  if(['hidden','button','submit','reset','image'].includes(field.type))continue;
  if(['checkbox','radio'].includes(field.type)){
   if(field.checked!==field.defaultChecked||field.indeterminate)return 'web-input';
   continue;
  }
  if(!['text','search','textarea'].includes(field.type)||
   /(?:^|\s)(?:username|one-time-code|current-password|new-password|webauthn)(?:\s|$)/i.test(field.autocomplete))return null;
  const populated=!!(field.value||field.defaultValue);
  if(!populated&&field.localName!=='textarea')continue;
  const search=isSearch(field);
  if(field.localName==='textarea'&&!search)return null;
  if(populated&&(!search||!knownSearch(field)))return 'web-input';
 }
 if(navigator.userActivation.hasBeenActive&&document.querySelector('[draggable=true]'))return null;
 for(const item of document.querySelectorAll('*'))if(item.shadowRoot)return null;
 return [scrollX,scrollY];
}

export function createUpdateWork({profile,tabs,homeTab,home,window,ipcMain,storage,owner,persist,blocked,requestMethod=()=>'GET'}){
 const legacyFile=join(profile,'update-route.json');
 const requestFile=join(profile,'update-request.json'),file=join(profile,'update-work.json');
 const proofKey=randomBytes(32);
 const requestId='update-work-v1';
 const calls=new Map();
 let closing=false,restoring=false,pending,restored,ready=false;
 const trusted=event=>{
  const wc=homeTab.view?.webContents;
  return wc&&event.sender===wc&&event.senderFrame===wc.mainFrame&&localRoute(event.senderFrame.url,home);
 };
 function send(request,timeout){
  const wc=homeTab.view?.webContents;
  requireState(ready&&wc&&!wc.isDestroyed()&&localRoute(wc.getURL(),home));
  return new Promise((resolve,reject)=>{
   const id=randomUUID(),timer=setTimeout(()=>{calls.delete(id);reject(Error('Workspace not ready'));},timeout);
   calls.set(id,result=>{clearTimeout(timer);calls.delete(id);resolve(result);});
   wc.send('update-work:request',id,request);
  });
 }
 const result=(event,id,value)=>{if(trusted(event))calls.get(id)?.(value);};
 ipcMain.on('update-work:result',result);
 async function pagePosition([id,url]){
  const tab=tabs.items.find(t=>t.id===id);
  requireState(tab&&!tab.loadFailed&&!tab.popup,'web-page');
  if(!tab.view){
   // The last restart may still be waiting for this background tab's first load.
   const saved=tab.updatePosition;
   if(!saved||saved.url!==url)return null;
   requireState(Array.isArray(saved.position)&&saved.position.length===2&&saved.position.every(Number.isFinite),'web-check');
   return [...saved.position];
  }
  const wc=tab.view.webContents;
  const current=()=>!wc.isDestroyed()&&wc.getURL()===url&&!wc.isLoading()&&!wc.isCurrentlyAudible()&&requestMethod(wc)==='GET';
  requireState(current(),'web-page');
  const frame=wc.mainFrame,token=frame.frameToken;
  const newTab=isNewTabURL(url);
  const code=newTab
   ? "document.querySelector('dialog[open]')||Array.from(document.querySelectorAll('input')).some(input=>input.value)?null:[0,0]"
   :'('+readingPosition.toString()+')()';
  const [position,dirty]=await Promise.all([
   wc.executeJavaScriptInIsolatedWorld(4321,[{code}]),
   newTab?false:hasUnsavedInput(wc)
  ]).catch(()=>{throw new UpdateBlocked('web-check');});
  requireState(current()&&tab.view?.webContents===wc&&frame===wc.mainFrame&&frame.frameToken===token,'web-check');
  requireState(!dirty&&position!=='web-input','web-input');
  requireState(Array.isArray(position)&&position.length===2&&position.every(Number.isFinite),'web-page');
  return position;
 }
 const inspect=async()=>{
  requireState(!pending&&!restoring,'restore');
  requireState(!blocked()&&!tabs.hidden&&!homeTab.loadFailed);
  const rows=tabs.snapshot(),pages=localPages(rows),route=rows.find(r=>r.home).url;
  requireState(localRoute(route,home));
  const account=digest(owner());
  const [work,positions]=await Promise.all([
   send({action:'capture'},4000).catch(()=>null),Promise.all(pages.map(async page=>{
    try{return await pagePosition(page);}
    catch(error){
     const index=rows.findIndex(row=>row.id===page[0]);
     if(error instanceof UpdateBlocked&&tabs.items[index]?.id===page[0])error.tabIndex=index+1;
     throw error;
    }
   }))
  ]);
  requireState(work&&Array.isArray(work.texts)&&Array.isArray(work.documents),'workspace');
  requireState(!blocked()&&digest(owner())===account);
  const active=rows.find(r=>r.active);
  const snapshot={account,layout:digest([route,pages]),active:active.home?null:active.id,positions,work};
  requireState(digest(rows)===digest(tabs.snapshot()));
  const stamp=createHmac('sha256',proofKey).update(JSON.stringify(snapshot)).digest('hex');
  return {snapshot,stamp};
 };
 async function status(id){
  const response={version:1,restored};
  if(id!==requestId)return response;
  try{
   const {snapshot,stamp}=await inspect();
   if(snapshot.work.texts.length||snapshot.work.documents.length)requireState(secure(storage),'storage');
   return {...response,stamp};
  }catch(error){
   if(!(error instanceof UpdateBlocked))return {...response,reason:'window'};
   return {...response,reason:error.reason,...(error.tabIndex?{tabIndex:error.tabIndex}:{})};
  }
 }
 function savedLayout(){
  const data=privateFile(join(profile,'tabs.json'),4*1024*1024);
  requireState(data.version===2&&data.tabs.length<=49&&data.tabs.filter(row=>row.home).length===1);
  const route=data.tabs.find(row=>row.home).url;
  requireState(localRoute(route,home));
  const pages=data.tabs.filter(row=>!row.home).map(row=>[row.id,row.url]);
  return {route,pages,layout:digest([route,pages])};
 }
 async function checkpoint(stamp){
  window.setEnabled(false);
  try{
   const first=await inspect();
   requireState(first.stamp===stamp);
   await persist();
   const {snapshot,stamp:latest}=await inspect();
   requireState(stamp===latest&&savedLayout().layout===snapshot.layout);
   const value={...snapshot,version:1,stamp,work:sealWork(snapshot.work,storage)};
   saveOnce(file,value);
   const check=privateFile(file,4*1024*1024);
   requireState(digest(check)===digest(value));
   if(check.work!==null)requireState(digest(openWork(check.work,storage))===digest(snapshot.work));
   closing=true;
   window.close();
  }catch{
   if(!window.isDestroyed())window.setEnabled(true);
  }
 }
 function beforeClose(event){
  if(closing)return true;
  let request;
  try{request=privateFile(requestFile,2048);}catch(error){
   if(error.code==='ENOENT')return true;
   event.preventDefault();return false;
  }
  if(request.pid!==process.pid)return true;
  event.preventDefault();
  if(Math.abs(request.time-Date.now())<30000&&/^[a-f0-9]{64}$/.test(request.stamp))void checkpoint(request.stamp);
  return false;
 }
 // Only read the existing local profile. No checkpoint can provide a navigation target.
 function prepare(){
  try{
   let legacy=false;
   try{pending=privateFile(file,4*1024*1024);}
   catch(error){
    if(error.code!=='ENOENT')throw error;
    // The previous shell stored the route and tabs, but always selected its homepage.
    // The installer provides only a hash of that existing, verified profile.
    const marker=privateFile(legacyFile,1024);
    requireState(marker.version===1&&Math.abs(Date.now()-marker.time)<3600000);
    legacy=true;
    pending={version:1,layout:marker.layout,stamp:'legacy-'+marker.layout,work:null,active:null,positions:[],account:digest(owner())};
   }
   const saved=savedLayout();
   requireState(pending.version===1&&pending.account===digest(owner())&&pending.layout===saved.layout);
   requireState(digest(saved.pages)===digest(tabs.items.filter(t=>!t.workspace).map(t=>[t.id,t.url])));
   pending={...pending,legacy,route:saved.route,pages:saved.pages,work:openWork(pending.work,storage),verified:true};
   homeTab.url=saved.route;
  }catch(error){if(error.code!=='ENOENT')pending={verified:false};}
 }
 async function restore(){
  if(restoring||!pending?.verified)return;
  restoring=true;
  try{
   const {pages,positions,active,work,stamp,account}=pending;
   requireState(account===digest(owner()));
   for(let i=0;i<100&&homeTab.view?.webContents.isLoading();i++)await new Promise(resolve=>setTimeout(resolve,100));
   requireState(homeTab.view?.webContents.getURL()===pending.route);
   if(work)requireState(await send({action:'restore',work},25000)===true);
   requireState(account===digest(owner())&&digest(localPages(tabs.snapshot()))===digest(pages));
   for(const [index,[id,url]] of pages.entries()){
    const position=positions[index];
    if(!position?.some(Boolean))continue;
    const tab=tabs.items.find(t=>t.id===id);
    // Keep background pages lazy. Their first native load restores the reading position.
    tab.updatePosition={url,position};
   }
   if(active!==null)tabs.select(active);
   requireState((active??homeTab.id)===tabs.active);
   unlinkSync(pending.legacy?legacyFile:file);
   restored=stamp;pending=undefined;
  }catch{/* Keep the private checkpoint until recovery can be verified. */}
  finally{restoring=false;}
 }
 const onReady=event=>{if(trusted(event)){ready=true;void restore();}};
 ipcMain.on('update-work:ready',onReady);
 return {prepare,status,beforeClose,dispose(){
  ipcMain.removeListener('update-work:ready',onReady);
  ipcMain.removeListener('update-work:result',result);
  for(const finish of calls.values())finish(null);
 }};
}
