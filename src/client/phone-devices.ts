import type {AccountDeviceState} from './account-devices';

interface AccountPhone {id:string;name:string;defaultName?:string;online:boolean;paused:boolean;url:string}
export interface HostDevices {hostId:string;base:string;alias:string|null;csrfToken?:string;phones:AccountPhone[]}
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const label=(value:unknown):value is string=>typeof value==='string'&&value.length>0&&value.length<=80;
export async function readHostDevices(state:AccountDeviceState,previous:HostDevices[],signal:AbortSignal):Promise<HostDevices[]>{
 const hosts=state.hosts.filter(h=>!state.development||h.id===state.hostId);
 return Promise.all(hosts.map(async host=>{
  const base=state.development?new URL('/',location.href).href:host.url;
  const empty:HostDevices={hostId:host.id,base,alias:null,phones:[]};
  if(new URL(base).origin!==location.origin)return empty;
  const old=previous.find(row=>row.hostId===host.id&&row.base===base);
  const offline=()=>old?{...old,csrfToken:undefined,phones:old.phones.map(p=>({...p,online:false}))}:empty;
  if(!host.online&&!state.development)return offline();
  try{
   const response=await fetch(new URL('api/phone-devices',base),{credentials:'same-origin',redirect:'error',cache:'no-store',signal});
   if(!response.ok)return [401,403,404].includes(response.status)?empty:offline();
   const data=await response.json();
   if(!Array.isArray(data.phones)||data.phones.length>64)return empty;
   const phones=data.phones.flatMap((p:AccountPhone)=>uuid.test(p?.id)&&label(p.name)?
    [{id:p.id,name:p.name,defaultName:p.defaultName,online:p.online===true,paused:p.paused===true,url:new URL('api/phone-devices/'+p.id+'/conversation',base).href}]:[]);
   return {...empty,phones,alias:label(data.hostDisplayName)?data.hostDisplayName:null,
    csrfToken:(data.hostDisplayName===null||label(data.hostDisplayName))&&typeof data.csrfToken==='string'?data.csrfToken:undefined};
  }catch{return offline();}
 }));
}

export async function saveDeviceName(host:HostDevices,phoneId:string|undefined,name:string|null,signal:AbortSignal){
 if(!host.csrfToken||new URL(host.base).origin!==location.origin||phoneId!==undefined&&!host.phones.some(p=>p.id===phoneId&&uuid.test(p.id)))throw Error('请重新打开设备列表。');
 const path=phoneId?'api/phone-devices/'+phoneId+'/name':'api/device-name';
 const response=await fetch(new URL(path,host.base),{method:'POST',credentials:'same-origin',redirect:'error',cache:'no-store',signal,
  headers:{'Content-Type':'application/json','X-Butler-Token':host.csrfToken},body:JSON.stringify({name})});
 const data=await response.json().catch(()=>({}));
 if(!response.ok)throw Error(typeof data.error==='string'?data.error:'保存设备名称失败，请重试。');
 if(phoneId?!label(data.name)||data.id!==phoneId||name!==null&&data.name!==name:data.name!==name)throw Error('未能确认设备名称，请刷新后重试。');
 return data.name as string|null;
}
