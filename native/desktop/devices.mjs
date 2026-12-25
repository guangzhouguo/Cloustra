import {readFile,writeFile,rename,mkdir,lstat} from 'node:fs/promises';
import {join} from 'node:path';
import {parseBrowserTarget,targetFromSetup} from './browser-target.mjs';

// The trusted shell owns local aliases. Keep them out of catalog entries and connection targets.
// A user can deliberately name a device “本机”. Only translate a generated fallback.
function deviceName(device,language){
 return language==='en'&&device.defaultName?(device.local?'This computer':'Computer'):device.name;
}
export class DeviceAliases {
 values=new Map();
 update(message,account,devices){
  if(message.origin!==account.origin||message.accountId!==account.profile?.id||!Array.isArray(message.aliases))return false;
  const ids=new Set(devices.filter(d=>d.kind!=='phone').map(d=>d.id));
  const values=new Map();
  if(account.profile?.id)for(const pair of message.aliases){
   if(!Array.isArray(pair))continue;
   const [id,name]=pair;
   if(ids.has(id)&&typeof name==='string'&&name.trim()&&name.length<=80)values.set(id,name);
  }
  this.origin=message.origin;this.accountId=message.accountId;this.values=values;
  return true;
 }
 name(device,account,language){
  const name=deviceName(device,language);
  return this.accountId&&this.accountId===account.profile?.id&&this.origin===account.origin
   ?this.values.get(device.id)??name:name;
 }
 workspaceName(tab,device,account,language){
  if(!tab.workspace||tab.context?.outdated||!device?.available||tab.deviceId!==device.id)return null;
  if(tab.home&&device.local)return this.name(device,account,language);
  const target=tab.context?.target,owner=account.profile?.id;
  if(!tab.gateway||!owner||target?.accountId!==owner||device.target?.accountId!==owner||target.id!==device.target.id)return null;
  return this.name(device,account,language);
 }
}

export function workspaceDeviceChoices({devices,brainId},phones,account,displayName,language='zh-CN'){
 const label=(zh,en)=>language==='en'?en:zh;
 devices=devices.map(device=>({...device,name:displayName?displayName(device):deviceName(device,language)}));
 const local=devices.find(device=>device.local);
 const byName=(a,b)=>a.name.localeCompare(b.name)||a.id.localeCompare(b.id);
 const online=device=>device.local?device.online!==false:device.status==='online';
 const computers=devices.filter(device=>device.available&&device.target&&(device.id===brainId||!device.local&&online(device)))
  .sort((a,b)=>Number(b.id===brainId)-Number(a.id===brainId)||byName(a,b));
 const hosts=new Set(devices.filter(device=>device.available&&(device.local?device.online!==false:device.status==='online')).map(device=>device.hostId));
 const onlinePhones=phones.filter(phone=>account&&phone.owner===account&&hosts.has(phone.hostId)&&phone.available&&phone.online&&!phone.paused).sort(byName);
 return [
  ...(local?[{label:label('本机','Local')+' · '+local.name,type:'workspace',side:'local'}]:[]),
  ...computers.map(device=>({label:(device.id===brainId?(online(device)?label('主机','Host'):label('重试连接主机','Reconnect to host')):label('连接设备','Connected device'))+' · '+device.name,type:'workspace',side:'connected',id:device.id})),
  ...onlinePhones.map(phone=>({label:label('手机','Phone')+' · '+phone.name,type:'select-phone',id:phone.id})),
 ];
}

const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const label=(value,fallback)=>typeof value==='string'&&value.trim()?value.trim().replace(/[\x00-\x1f\x7f]/g,'').slice(0,80):fallback;

/** Descriptors are not grants: each target still needs its own authenticated session. */
export class DeviceCatalog {
 constructor({profile,allowHTTP=false,local=true,accountOnly=false,developmentAllowed=true}){
  this.file=join(profile,'devices.json');this.profile=profile;this.allowHTTP=allowHTTP;this.local=local;this.accountOnly=accountOnly;this.developmentAllowed=developmentAllowed;
  this.entries=new Map(local?[['local',{id:'local',name:'本机',defaultName:true,local:true,available:true,status:'local'}]]:[]);
  this.selectedId=local?'local':null;this.brainId=null;this.brainLabel='';this.writes=Promise.resolve();
 }
 target(value){return parseBrowserTarget(value,{allowHTTP:this.allowHTTP});}
 resolve(id){return this.local&&id===this.entries.get('local')?.identity?'local':id;}
 get(id){return this.entries.get(this.resolve(id));}
 add({url,name}){
  if(this.accountOnly)throw Error('请在目标电脑登录同一云舱帐号，并将本机加入帐号');
  const target=parseBrowserTarget(url,{name,allowHTTP:this.allowHTTP}),id=this.resolve(target.id);
  if(id==='local')return this.get(id);
  if(!this.entries.has(id)&&this.entries.size>=256)throw Error('设备数量已达上限');
  const previous=this.entries.get(id);
  const entry={id,name:label(name,target.name),local:false,target,source:previous?.source??'manual',available:previous?.available??true,status:previous?.status??'unknown'};
  this.entries.set(id,entry);if(!this.selectedId)this.selectedId=id;return entry;
 }
 refresh({setup,computers}={}){
  if(this.accountId)return;
  let own;
  try{own=targetFromSetup(this.developmentAllowed?setup:{...setup,mobileUrl:undefined},{allowHTTP:this.allowHTTP});}catch{}
  if(this.local&&setup&&typeof setup.name==='string')this.entries.set('local',{...this.get('local'),name:label(setup.displayName||setup.name,'本机'),defaultName:!label(setup.displayName||setup.name,'')});
  if(this.local&&own){
   this.entries.set('local',{...this.get('local'),identity:own.id,target:own,defaultName:false,name:label(setup.displayName,own.name)});
   if(this.entries.has(own.id))this.entries.delete(own.id);
   if(this.selectedId===own.id)this.selectedId='local';if(this.brainId===own.id)this.brainId='local';
  }
  // Administrator visibility is not ownership. Unified clients use only the account directory.
  if(this.accountOnly)return;
  // Missing/failed discovery cannot revoke entries. A complete, authorized catalog can.
  if(!own||setup?.canManage!==true||!Array.isArray(computers)||computers.length>256)return;
  const origin=new URL(own.id).origin,seen=new Set();
  for(const row of computers){
   if(!row||!uuid.test(row.id)||seen.has(row.id))continue;seen.add(row.id);
   const target=parseBrowserTarget(origin+'/computers/'+row.id+'/',{name:row.name,allowHTTP:this.allowHTTP});
   if(this.resolve(target.id)==='local')continue;
   if(row.revoked||!row.enrolled){
    const old=this.entries.get(target.id);if(old)this.entries.set(old.id,{...old,available:false,status:'removed'});continue;
   }
   this.entries.set(target.id,{id:target.id,name:label(row.name,target.name),local:false,target,source:'managed',available:true,status:row.online?'online':'offline'});
  }
  for(const entry of this.entries.values()){
   if(entry.source!=='managed'||new URL(entry.id).origin!==origin)continue;
   const id=new URL(entry.id).pathname.split('/')[2];
   if(!seen.has(id))this.entries.set(entry.id,{...entry,available:false,status:'removed'});
  }
 }
 useAccount(state,setup){
  const sameAccount=this.accountId===state.account.id,previous=sameAccount?this.selectedId:null,previousDevice=sameAccount?this.get(previous):null;
  if(!this.accountId)this.legacy=this.snapshot();this.accountId=state.account.id;
  const previousLocal=this.get('local'),localName=label(setup?.displayName||setup?.name,'');
  const local=this.local?{id:'local',name:localName||previousLocal?.name||'本机',defaultName:!localName&&(previousLocal?.defaultName??true),local:true,available:true,status:'local'}:null;
  let own;if(this.local&&setup?.configured&&uuid.test(setup.hostId)&&setup.url===state.origin+'/computers/'+setup.hostId+'/')own=setup.hostId;
  this.entries=new Map(local?[['local',local]]:[]);
  for(const row of state.hosts){
   if(!uuid.test(row.id)||row.url!==state.origin+'/computers/'+row.id+'/')throw Error('帐号设备目录不匹配');
   const target={...this.target(row.url),name:label(row.name,'电脑'),accountId:state.account.id};
   let developmentTarget;
   if(this.developmentAllowed&&row.developmentUrl){const url=new URL(row.developmentUrl),base=new URL(state.origin);
    if(url.protocol!=='https:'||url.hostname!==base.hostname||url.origin===base.origin||url.pathname!=='/'||url.search||url.hash||url.username||url.password)throw Error('帐号开发入口不匹配');
    developmentTarget={...this.target(url.href),id:target.id,name:target.name,accountId:state.account.id,development:true};
   }
   if(row.id===own){Object.assign(local,{hostId:row.id,identity:target.id,target,developmentTarget,name:target.name,defaultName:!label(row.name,''),online:row.online===true});continue;}
   this.entries.set(target.id,{id:target.id,hostId:row.id,name:target.name,defaultName:!label(row.name,''),target,developmentTarget,local:false,source:'account',available:true,status:row.online?'online':'offline'});
  }
  const brain=state.hosts.find(row=>row.id===state.account.brainId);this.brainId=brain?this.resolve(brain.url):null;this.brainLabel=brain?.name??'';
  if(previousDevice&&!this.entries.has(previousDevice.id))this.entries.set(previousDevice.id,{...previousDevice,available:false,status:'removed'});
  const selected=this.resolve(previous??state.selectedId);this.selectedId=this.entries.has(selected)?selected:this.local?'local':this.brainId??this.entries.keys().next().value??null;
 }
 clearAccount(){if(!this.accountId)return;const saved=this.legacy;this.accountId=null;this.legacy=null;this.entries=new Map(saved.devices.map(row=>[row.id,row]));this.selectedId=saved.selectedId;this.brainId=saved.brainId;this.brainLabel=saved.brainLabel;}
 select(id){id=this.resolve(id);if(!this.entries.has(id))throw Error('设备不存在，请刷新设备列表');this.selectedId=id;return this.get(id);}
 setBrain(id,name){id=this.resolve(id);const device=this.get(id);if(!device||!device.available)throw Error('请选择已接入的主机');this.brainId=id;this.brainLabel=label(name,device.name);}
 snapshot(){return structuredClone({devices:[...this.entries.values()],selectedId:this.selectedId,brainId:this.brainId,brainLabel:this.brainLabel});}
 async load(){
  try{
   const stat=await lstat(this.file);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>262144)throw Error('Invalid device profile');
   const saved=JSON.parse(await readFile(this.file,'utf8'));if(saved.version!==1||!Array.isArray(saved.devices)||saved.devices.length>256)return;
   for(const row of saved.devices){
    try{
     if(row.id==='local'){
      if(!this.local)continue;
      let target;if(row.target)target={...parseBrowserTarget(this.developmentAllowed?row.target.url:row.target.id,{name:row.name,allowHTTP:this.allowHTTP}),id:this.target(row.target.id).id};
      this.entries.set('local',{id:'local',name:label(row.name,'本机'),defaultName:!label(row.name,''),local:true,available:true,status:'local',...(target?{target,identity:target.id}:{})});continue;
     }
     if(this.accountOnly)continue;
     const target={...parseBrowserTarget(row.target.url,{name:row.name,allowHTTP:this.allowHTTP}),id:this.target(row.target.id).id};
     if(row.id!==target.id)continue;
     this.entries.set(target.id,{id:target.id,name:label(row.name,target.name),local:false,target,source:row.source==='managed'?'managed':'manual',available:row.available!==false,status:row.available===false?'removed':'unknown'});
    }catch{}
   }
   const selected=this.resolve(saved.selectedId);if(this.entries.has(selected))this.selectedId=selected;
   const brain=this.resolve(saved.brainId);if(this.entries.has(brain)){this.brainId=brain;this.brainLabel=label(saved.brainLabel,this.get(brain).name);}
  }catch(error){if(error.code!=='ENOENT')this.loadWarning='已保存的设备信息无法读取，请重新选择设备';}
 }
 save(){
  if(this.accountId)return this.onAccountSelect?.(this.selectedId)??Promise.resolve();
  const snapshot=this.snapshot(),devices=snapshot.devices.map(({id,name,defaultName,target,source,available})=>({id,name:defaultName?undefined:name,target,source,available}));
  const bytes=JSON.stringify({version:1,devices,selectedId:snapshot.selectedId,brainId:snapshot.brainId,brainLabel:snapshot.brainLabel});
  this.writes=this.writes.catch(()=>{}).then(async()=>{await mkdir(this.profile,{recursive:true,mode:0o700});await writeFile(this.file+'.tmp',bytes,{mode:0o600});await rename(this.file+'.tmp',this.file);});return this.writes;
 }
}

// The name is only a label. Scope consent to the exact account, host and
// registration the user saw, then recheck presence before the one write.
export function createOfflineRemoval({accounts,catalog,isOpen,localSetup,refresh}){
 let busy=false;
 const changed={ok:false,reason:'changed'};
 return async request=>{
  if(busy||!request||typeof request!=='object')return changed;
  const {id,hostId,accountId}=request;
  if(typeof id!=='string'||typeof hostId!=='string'||!uuid.test(hostId)||typeof accountId!=='string'||!uuid.test(accountId))return changed;
  const generation=accounts.generation,sessionId=accounts.data?.session.id;
  const sameOwner=()=>accounts.generation===generation&&accounts.data?.account.id===accountId&&
   accounts.data.session.id===sessionId&&accounts.data.session.expiresAt>Date.now();
  function eligible(){
   const device=catalog.get(id),local=localSetup();
   return sameOwner()&&accounts.status==='online'&&accounts.data.account.activation==='active'&&isOpen()&&
    (!catalog.local||local?.configured&&uuid.test(local.hostId)&&local.hostId!==hostId)&&
    accounts.data.account.brainId!==hostId&&catalog.brainId!==id&&catalog.selectedId!==id&&accounts.selectedId!==id&&
    device?.source==='account'&&!device.local&&device.status==='offline'&&device.available&&
    device.hostId===hostId&&device.id===id&&device.target?.accountId===accountId&&id===accounts.origin+'/computers/'+hostId+'/';
  }
  if(!eligible())return changed;
  busy=true;
  try{
   let directory;
   try{directory=(await accounts.request('hosts')).value;}
   catch{return {ok:false,reason:'offline'};}
   const rows=Array.isArray(directory?.hosts)?directory.hosts.filter(h=>h?.id===hostId):[];
   if(!eligible())return changed;
   if(rows.length!==1||rows[0].url!==id||rows[0].online!==false||!Object.hasOwn(directory,'brainId')||directory.brainId===hostId){
    await refresh().catch(()=>{});
    return changed;
   }
   let result;
   try{result=await accounts.mutate('hosts/remove',{hostId});}
   catch(error){
    if(sameOwner())await refresh().catch(()=>{});
    return {ok:false,reason:error?.status===409?'changed':error?.status>=400&&error.status<500?'failed':'unknown'};
   }
   if(!sameOwner())return changed;
   // A poll started before the POST can still hold the previous directory.
   await accounts.refreshing?.promise.catch(()=>{});
   if(!sameOwner())return changed;
   const synced=await refresh().catch(()=>false);
   if(!sameOwner())return changed;
   if(!synced||result?.removed!==true||accounts.data.hosts.some(h=>h.id===hostId))return {ok:false,reason:'unknown'};
   return {ok:true};
  }finally{busy=false;}
 };
}
