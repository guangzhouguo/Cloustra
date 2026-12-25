import {stableWorkspace} from './workspace-release';
import {computerBasePath} from './computer-scope';
import type {AccountAccess} from '../shared/accounts';
export const ACCOUNT_CHANGE='cloustra:account-change';
export interface AccountDeviceState extends AccountAccess {hostId:string;accountOrigin?:string;development?:boolean;hosts:Array<{id:string;name:string;url:string;developmentUrl?:string;platform:string;online:boolean}>}
export const needsAccountCheck=()=>!!computerBasePath()||(typeof window!=='undefined'&&window.location?.protocol==='https:');
function validDevelopment(value:string,origin:string){try{const url=new URL(value),home=new URL(origin);return url.protocol==='https:'&&url.hostname===home.hostname&&url.origin!==home.origin&&url.pathname==='/'&&!url.username&&!url.password&&!url.search&&!url.hash;}catch{return false;}}
export async function readAccountDevices(signal?:AbortSignal):Promise<AccountDeviceState|null>{
 const base=computerBasePath();if(!needsAccountCheck())return null;
 const response=await fetch(base+'/api/account/session',{credentials:'same-origin',redirect:'error',cache:'no-store',signal:signal??AbortSignal.timeout(8000)});
 if(response.status===403){const body=await response.json().catch(()=>({}));if(body.code==='ACCOUNT_TARGET_DENIED')throw Error('此帐号无法访问这台电脑，请从帐号入口重新选择。');return null;}
 if(response.status===404)return null; // Old hosts keep their original pairing gate.
 if(response.status===401)throw Object.assign(Error('帐号登录已失效，请重新登录。'),{status:401});
 if(!response.ok)throw Error('帐号服务暂时无法连接，请稍后重试。');
 const value=await response.json();if(value.account===null)return null;
 const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
 if(!uuid.test(value.account?.id)||!uuid.test(value.session?.id)||!uuid.test(value.hostId)||(!!base&&value.hostId!==base.split('/')[2])||!Array.isArray(value.hosts)||value.hosts.length>256||typeof value.csrfToken!=='string')throw Error('帐号设备目录无效。');
 const origin=value.accountOrigin??location.origin;let authority:URL;try{authority=new URL(origin);}catch{throw Error('帐号入口无效。');}
 if(authority.origin!==origin||authority.hostname!==location.hostname||authority.protocol!==location.protocol||base&&origin!==location.origin)throw Error('帐号入口不匹配。');
 const devPorts=new Set<string>();
 for(const host of value.hosts){
  if(!uuid.test(host?.id)||host.url!==origin+'/computers/'+host.id+'/'||typeof host.name!=='string')throw Error('帐号设备目录不匹配。');
  if(host.developmentUrl){if(!validDevelopment(host.developmentUrl,origin)||devPorts.has(host.developmentUrl))throw Error('开发入口不匹配。');devPorts.add(host.developmentUrl);}
 }
 if(!base&&(value.development!==true||value.hosts.find((host:AccountDeviceState['hosts'][number])=>host.id===value.hostId)?.developmentUrl!==location.origin+'/'))throw Error('开发入口与设备不匹配。');
 return value;
}
export function selectedDeviceURL(state:AccountDeviceState,id:string,development=id===state.hostId&&state.development===true){
 const host=state.hosts.find(host=>host.id===id);if(!host)throw Error('此帐号无法访问这台电脑。');
 const origin=state.accountOrigin??location.origin;
 if(host.url!==origin+`/computers/${id}/`)throw Error('设备地址不匹配。');
 if(stableWorkspace)development=false;
 if(development&&(!host.developmentUrl||!validDevelopment(host.developmentUrl,origin)))throw Error('这台设备尚未提供开发入口，请更新主机后刷新设备列表。');
 const url=new URL(development?host.developmentUrl!:host.url);url.searchParams.set('app','codex');return url.href;
}
export function announceAccountChange(){try{localStorage.setItem(ACCOUNT_CHANGE,crypto.randomUUID());}catch{}}

export type RefreshAccountDevices=()=>Promise<AccountDeviceState|null>;
export function canRemoveOfflineDevice(state:AccountDeviceState,hostId:string){
 const matches=state.hosts.filter(host=>host.id===hostId);
 return state.account.activation!=='pending'&&Object.hasOwn(state.account,'brainId')&&state.account.brainId!==hostId
  &&state.hostId!==hostId&&matches.length===1&&matches[0].online===false;
}

export async function removeOfflineDevice(state:AccountDeviceState,hostId:string,refresh:RefreshAccountDevices,signal:AbortSignal){
 const sameSession=(value:AccountDeviceState)=>value.account.id===state.account.id&&value.session.id===state.session.id
  &&value.hostId===state.hostId&&value.accountOrigin===state.accountOrigin&&Number.isFinite(value.session.expiresAt)&&value.session.expiresAt>Date.now();
 const fresh=await refresh();
 if(!fresh||signal.aborted||!sameSession(fresh)||!/^[a-f0-9]{64}$/i.test(fresh.csrfToken))throw Error('未能核实设备状态，请刷新后重试。');
 if(!canRemoveOfflineDevice(state,hostId)||!canRemoveOfflineDevice(fresh,hostId))throw Error('设备状态已变化，请刷新设备列表。');
 let status=0,confirmed=false;
 try{
  const response=await fetch('/api/account/hosts/remove',{
   method:'POST',credentials:'same-origin',redirect:'error',cache:'no-store',signal:AbortSignal.any([signal,AbortSignal.timeout(12000)]),
   headers:{'Content-Type':'application/json','X-Cloustra-Account':'1','X-Cloustra-Account-CSRF':fresh.csrfToken},body:JSON.stringify({hostId}),
  });
  status=response.status;
  confirmed=response.ok&&(await response.json())?.removed===true;
 }catch{/* A lost reply is ambiguous. Only reread the directory, never replay the write. */}
 if(signal.aborted)return;
 const after=await refresh();
 if(status===409)throw Error('设备状态已变化，请刷新设备列表。');
 if(status>=400&&status<500)throw Error('未能移除设备，请刷新设备列表后重试。');
 if(!confirmed||!after||!sameSession(after)||after.hosts.some(host=>host.id===hostId))throw Error('无法确认移除结果，请先刷新设备列表。');
}
