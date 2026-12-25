import {createHash,randomUUID} from 'node:crypto';
import {readFileSync,mkdirSync,writeFileSync,renameSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {webmailPageSize} from './webmail-history.mjs';
import {documentTabCaller} from './document-tabs.mjs';

const localPage=/^\/(?:_developer-preview\/(?:r\/[A-Za-z0-9][A-Za-z0-9._-]{0,95}\/)?)?(?:index\.html)?$/;
const err=()=>Error('请在当前设备的邮局重新打开邮箱。');
const clip=(value,n)=>typeof value==='string'?value.slice(0,n):'';
const keyOK=value=>typeof value==='string'&&/^[\w.:-]{1,128}$/.test(value);
const providerOK=p=>p==='gmail'||p==='qq';
export const webmailHome=p=>p==='gmail'?'https://mail.google.com/mail/u/0/#inbox':'https://mail.qq.com/';

// The remote console cannot reuse a local profile. Only a paired, live, top-level
// desktop console can request a snapshot. Website windows have no such API.
export function webmailScope(event,{tabs,home,accounts}){
 const tab=documentTabCaller(event,tabs,home);
 if(tab!==tabs.current()||tabs.hidden||tab.taskId||tab.hostBrowser||tab.popup||tab.loadFailed)throw err();
 const page=new URL(event.senderFrame.url),target=tab.context?.target;
 if(page.username||page.password||page.searchParams.has('butlerToolWindow'))throw err();
 const owner=accounts.data?.account.id;
 const local=tab.home&&tab.context?.mode==='local';
 if(local){
  if(page.protocol!=='http:'||page.hostname!=='127.0.0.1'||!localPage.test(page.pathname))throw err();
 }else{
  if(!tab.gateway||!owner||target?.accountId!==owner||page.protocol!=='https:'||page.origin+page.pathname!==target.url)throw err();
  accounts.credential(owner);
 }
 return createHash('sha256').update(JSON.stringify([owner||null,local?'local':'paired',local?home:target.id,local?null:target.url])).digest('hex');
}

export function webmailLocation(provider,value){
 try{
  const u=new URL(value);
  if(u.protocol!=='https:'||u.port||u.username||u.password)return 'blocked';
  const host=u.hostname;
  if(provider==='gmail'){
   if(host==='accounts.google.com'||host==='accounts.google.cn')return 'login';
   if(host==='mail.google.com'&&/^\/mail(?:\/|$)/.test(u.pathname))return 'mail';
  }else if(provider==='qq'){
   if(['mail.qq.com','wx.mail.qq.com','w.mail.qq.com'].includes(host)){
    if(/^\/(?:cgi-bin\/)?(?:login|logout|loginpage|loginframe|loginproxy)(?:\/|$)/i.test(u.pathname))return 'login';
    return 'mail';
   }
   if(['xui.ptlogin2.qq.com','ui.ptlogin2.qq.com','ssl.ptlogin2.qq.com','graph.qq.com','open.weixin.qq.com','login.weixin.qq.com','passport.qq.com','accounts.qq.com'].includes(host))return 'login';
  }
 }catch{}
 return 'blocked';
}

// Only summaries persist, sealed with OS storage. Messages are transient. There
// are no browser URLs, auth fields or raw HTML in the IPC/cache format.
export function webmailStore(dir,storage){
 const path=key=>{
  if(!/^[a-f0-9]{64}$/.test(key)||!storage.isEncryptionAvailable()||storage.getSelectedStorageBackend?.()==='basic_text')throw err();
  return join(dir,key+'.bin');
 };
 return {
  load(key){
   try{
    const payload=JSON.parse(storage.decryptString(readFileSync(path(key))));
    if(payload.version!==1||key!==payload.scope||!Array.isArray(payload.accounts))throw err();
    return payload.accounts;
   }catch(e){if(e?.code==='ENOENT')return [];throw Error('无法打开本机网页邮箱缓存，请检查系统安全存储。');}
  },
  save(key,accounts){
   const file=path(key),temp=file+'.'+randomUUID();
   if(!accounts.length){rmSync(file,{force:true});return;}
   mkdirSync(dir,{recursive:true,mode:0o700});
   const sealed=storage.encryptString(JSON.stringify({scope:key,version:1,accounts}));
   try{writeFileSync(temp,sealed,{flag:'wx',mode:0o600});renameSync(temp,file);}
   finally{rmSync(temp,{force:true});}
  },
 };
}

function cleanRows(rows){
 const result=[],seen=new Set();
 for(const row of Array.isArray(rows)?rows.slice(0,3000):[]){
  if(!keyOK(row?.key)||seen.has(row.key))continue;
  seen.add(row.key);
  result.push({key:row.key,subject:clip(row.subject,512),date:clip(row.date,128),from:clip(row.from,320),preview:clip(row.preview,800),
   unread:row.unread===true,hasAttachments:row.hasAttachments===true});
 }
 return result;
}
function cleanBody(data){
 if(!data||typeof data.text!=='string')return;
 return {key:keyOK(data.key)?data.key:'',subject:clip(data.subject,512),from:clip(data.from,320),date:clip(data.date,128),text:clip(data.text,100000),
  attachments:Array.isArray(data.attachments)?data.attachments.slice(0,64).map(a=>clip(a,256)).filter(Boolean):[]};
}
const account=(id,provider)=>({id,provider,address:'',state:'login',note:'请在官方网页完成登录。',updatedAt:0,total:undefined,collecting:false,hasMore:false,rows:[],next:false,previous:false,folder:''});
const snapshot=a=>({id:a.id,provider:a.provider,address:a.address,updatedAt:a.updatedAt,folder:a.folder,rows:a.rows.slice(0,webmailPageSize),total:a.total});
const isAccount=a=>providerOK(a?.provider)&&typeof a.id==='string'&&/^[a-f0-9-]{36}$/.test(a.id);
const fallback='请在官方网页继续操作。';
const count=value=>Number.isSafeInteger(value)&&value>=0?value:undefined;
function apply(a,raw){
 a.collecting=false;
 const address=clip(raw.address,320).trim().toLowerCase();
 if(raw.state==='login'){
  Object.assign(a,account(a.id,a.provider));delete a.message;return;
 }
 if(raw.state==='offline'||raw.state==='error'||raw.state==='unknown'){
  if(address&&address!==a.address){Object.assign(a,account(a.id,a.provider));}
  a.state=raw.state;
  if(raw.state!=='unknown')a.hasMore=false;
  a.note=raw.state==='offline'?(a.updatedAt?'当前显示上次同步的邮件。':'正在恢复网页登录…'):raw.state==='error'?'邮箱网页加载失败，请检查网络后刷新。':a.rows.length?'暂时无法更新，已保留上次同步的邮件。':'暂时无法识别当前页面，请打开网页版收件箱。';
  delete a.message;a.next=a.previous=false;return;
 }
 if(raw.state!=='list'&&raw.state!=='message')return;
 if(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)){
  if(a.address&&a.address!==address){Object.assign(a,account(a.id,a.provider));delete a.message;}
  a.address=address;
 }
 a.note='';a.state=raw.state;
 a.next=raw.state==='list'&&raw.next===true;
 a.previous=raw.state==='list'&&raw.previous===true;
 if(raw.state==='list'||raw.rows?.length){
  a.rows=cleanRows(raw.rows);a.folder=clip(raw.folder,100)||'收件箱';
 }
 if(raw.state==='list'){
  delete a.message;
  a.total=count(raw.total);
  a.collecting=raw.collecting===true;
  a.hasMore=raw.hasMore===true;
  if(raw.interrupted)a.note='暂时无法加载旧邮件，请重试。';
 }
 else{
  a.message=cleanBody(raw.message);
  if(!a.message){a.state='unknown';a.note=fallback;}
  else if(raw.message.truncated||raw.message.text.length>100000)a.note='正文较长，请在网页版查看全文。';
 }
}

// Room lifecycle is independent of a mounted React view. An old window, a
// removed room or an out-of-order navigation cannot repopulate a revoked scope.
export function createWebmail({store,createWindow,notify,clearPartition}){
 const scopes=new Map();
 let stopped=false;
 function openScope(key){
  if(stopped)throw err();
  if(scopes.has(key))return scopes.get(key);
  const rooms=new Map();
  for(const a of store.load(key).filter(isAccount).slice(0,10)){
   const data={...account(a.id,a.provider),address:clip(a.address,320),folder:clip(a.folder,100),rows:cleanRows(Array.isArray(a.rows)?a.rows.slice(0,webmailPageSize):[]),total:count(a.total),updatedAt:Number(a.updatedAt)||0};
   apply(data,{state:'offline'});
   rooms.set(a.id,{data});
  }
  scopes.set(key,rooms);return rooms;
 }
 function ensure(key,rooms,room){
  if(stopped||scopes.get(key)!==rooms||(room&&rooms.get(room.data.id)!==room))throw err();
 }
 function persist(key,rooms){
  store.save(key,[...rooms.values()].map(r=>snapshot(r.data)));
 }
 function attach(key,rooms,room,visible,hideAfterLogin=false){
  if(room.win){if(visible)room.win.show(hideAfterLogin);return room.win;}
  const data=room.data,lease=Symbol();room.lease=lease;
  const valid=()=>!stopped&&scopes.get(key)===rooms&&rooms.get(data.id)===room&&room.lease===lease;
  const report=raw=>{
   if(!valid()||!raw)return;
   const before=JSON.stringify(data),previous=JSON.stringify(snapshot(data));
   apply(data,raw);
   if(before===JSON.stringify(data))return;
   if(previous!==JSON.stringify(snapshot(data))||(!data.updatedAt&&raw.state==='list')){
    if(data.state==='list'||data.state==='message')data.updatedAt=Date.now();
    try{persist(key,rooms);}catch{data.note='邮箱缓存写入失败，本次同步仅在当前窗口有效。';}
   }
   notify(key);
  };
  const onClose=()=>{
   if(!valid())return;
   delete room.lease;delete room.win;
   if(data.state==='login')return;
   apply(data,{state:'offline'});notify(key);
  };
  room.win=createWindow({id:data.id,provider:data.provider,visible,hideAfterLogin,report,onClose,valid});
  return room.win;
 }
 function reset(){
  const old=[...scopes.values()];scopes.clear();
  for(const rooms of old)for(const r of rooms.values())r.win?.close();
 }
 return {
  async request(key,req){
   if(!req||typeof req!=='object'||typeof req.action!=='string')throw err();
   const rooms=openScope(key),{action,id,provider}=req;
   const result=()=>{ensure(key,rooms);return {accounts:[...rooms.values()].map(r=>structuredClone(r.data))};};
   if(action==='list')return result();
   if(action==='connect'){
    if(!providerOK(provider))throw err();
    let r=[...rooms.values()].find(r=>!r.removing&&r.data.provider===provider&&r.data.state==='login');
    if(!r){
     if(rooms.size>=10)throw Error('最多可连接 10 个网页邮箱，请先移除不用的邮箱。');
     r={data:account(randomUUID(),provider)};rooms.set(r.data.id,r);
     try{persist(key,rooms);}catch{rooms.delete(r.data.id);throw err();}
    }
    attach(key,rooms,r,true,true);notify(key);return result();
   }
   const r=rooms.get(id);if(!r||r.removing)throw err();
   const a=r.data;
   if(action==='remove'){
    r.removing=true;
    try{
     r.win?.close();
     await clearPartition(id);
     ensure(key,rooms,r);
     store.save(key,[...rooms.values()].filter(room=>room!==r).map(room=>snapshot(room.data)));
     rooms.delete(id);notify(key);return result();
    }finally{r.removing=false;}
   }
   if(action==='resume'){
    if(a.state==='offline'&&!r.win)attach(key,rooms,r,false,true);
    return result();
   }
   if(action==='older'&&(!a.hasMore||a.collecting||!r.win))return result();
   if(!['refresh','older','open','show','next','previous','compose','inbox'].includes(action))throw err();
   if(action==='open'&&!a.rows.some(row=>row.key===req.key))throw err();
   const fresh=!r.win;
   const win=attach(key,rooms,r,action==='show'||action==='compose',action!=='compose'&&(a.state==='login'||!a.updatedAt));
   if(action==='show')return result();
   if(r.busy)return result();
   r.busy=true;
   try{
    const ok=await win.action(action,action==='open'?req.key:undefined,fresh);
    ensure(key,rooms,r);
    if(r.win!==win)return result();
    if(action==='older'&&!ok)throw err();
    if(!ok){
     a.note=action==='open'?'未能定位这封邮件，请刷新收件箱后再试。':fallback;
     notify(key);
    }
   }finally{r.busy=false;}
   return result();
  },
  reset,dispose(){stopped=true;reset();},
 };
}
