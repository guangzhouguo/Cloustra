import {stableWorkspace} from '../workspace-release';
import {readAccountDevices,type AccountDeviceState} from '../account-devices';
import type {CollaborationBridge,CollaborationDirectory,CollaborationDestination} from '../../shared/collaboration';
import {computerBasePath} from '../computer-scope';
export type BrowserCollaborationDirectory=Omit<CollaborationDirectory,'devices'>&{devices:Array<CollaborationDirectory['devices'][number]&{url?:string;access?:'granted'|'pairing-required'}>};
export const collaborationBridge=()=>typeof window==='undefined'?undefined:(window as Window&{cloustraCollaboration?:CollaborationBridge}).cloustraCollaboration;
export function assertCollaborationCapability(value:unknown,embedded=false){const c=(value as {capabilities?:{collaboration?:number;collaborationFrame?:number;history?:boolean}})?.capabilities;if(c?.collaboration!==1||c.history!==true||embedded&&c.collaborationFrame!==1)throw Error('目标设备需要更新协作楼组件。');}
export function collaborationURL(state:AccountDeviceState,id:string){const host=state.hosts.find(h=>h.id===id);if(!host)throw Error('此设备不属于当前帐号。');if(!host.online)throw Error('设备离线，恢复连接后才能进入。');const url=new URL(!stableWorkspace&&state.development&&host.developmentUrl?host.developmentUrl:host.url);url.searchParams.set('town','1');url.searchParams.set('collaboration',id);return url.href;}
const accountRequired=()=>Object.assign(Error('当前入口只连接了这台主机。登录云舱帐号后，即可在这里访问自己的其他设备。'),{code:'ACCOUNT_REQUIRED'});
const invalidDirectory=()=>Object.assign(Error('协作设备目录未通过核对，请刷新后重试。'),{code:'COLLABORATION_DIRECTORY_INVALID'});
export async function pairedCollaborationDevices():Promise<BrowserCollaborationDirectory|null>{
 const base=computerBasePath();
 const response=await fetch(base+'/api/collaboration/devices',{credentials:'same-origin',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(8000)});
 if(response.status===404)return null;
 if(response.status===403&&(await response.json().catch(()=>null))?.code==='PUBLIC_ROUTE_DENIED')return null;
 if(response.status===401||response.status===403)throw Object.assign(Error('当前控制室授权已失效，请重新连接控制室。'),{status:response.status});
 if(!response.ok)throw Error('协作设备目录暂时无法连接，请刷新重试。');
 const value=await response.json(),uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
 if(!uuid.test(value?.currentHostId)||base&&base.split('/')[2]!==value.currentHostId||value.brainId!==null&&!uuid.test(value.brainId)||!Array.isArray(value.devices)||!value.devices.length||value.devices.length>256)throw invalidDirectory();
 const seen=new Set<string>();
 for(const device of value.devices){
  if(!uuid.test(device?.id)||seen.has(device.id)||typeof device.name!=='string'||!device.name||typeof device.online!=='boolean'||device.platform!==undefined&&typeof device.platform!=='string'||device.access!==undefined&&!['granted','pairing-required'].includes(device.access)||typeof device.url!=='string')throw invalidDirectory();
  let url:URL;try{url=new URL(device.url);}catch{throw invalidDirectory();}
  if(url.protocol!=='https:'||url.hostname!==location.hostname||url.username||url.password||url.search||url.hash||!['/',`/computers/${device.id}/`].includes(url.pathname))throw invalidDirectory();
  seen.add(device.id);
 }
 if(!seen.has(value.currentHostId)||value.devices.find((d:{id:string})=>d.id===value.currentHostId).access==='pairing-required')throw invalidDirectory();
 return {accountId:'paired:'+value.currentHostId,currentHostId:value.currentHostId,localHostId:value.currentHostId,brainId:value.brainId,devices:value.devices};
}
export function pairedCollaborationFrameURL(directory:BrowserCollaborationDirectory,id:string,parentOrigin:string){
 const device=directory.devices.find(d=>d.id===id);if(!device?.url)throw Error('此设备未获当前控制室授权。');
 if(device.access==='pairing-required')throw Error('请先完成目标设备的控制室配对。');
 if(!device.online)throw Error('设备离线，恢复连接后才能进入。');
 const landing=new URL(device.url),url=new URL(landing.pathname==='/'?'_developer-preview/office.html':'office.html',landing);
 url.searchParams.set('collaborationFrame','1');url.searchParams.set('collaboration',id);url.searchParams.set('parentOrigin',parentOrigin);return url.href;
}
export async function collaborationDevices():Promise<CollaborationDirectory>{const bridge=collaborationBridge();if(bridge)return bridge.devices();const state=await readAccountDevices();if(!state)throw accountRequired();return {accountId:state.account.id,currentHostId:state.hostId,brainId:state.account.brainId??null,devices:state.hosts.map(({id,name,online,platform})=>({id,name,online,platform}))};}
export function collaborationFrameURL(state:AccountDeviceState,id:string,parentOrigin:string){
 const landing=new URL(collaborationURL(state,id));const development=!stableWorkspace&&state.development&&!!state.hosts.find(h=>h.id===id)?.developmentUrl;
 const url=new URL(development?'_developer-preview/office.html':'office.html',landing);url.search='';url.searchParams.set('collaborationFrame','1');url.searchParams.set('collaboration',id);url.searchParams.set('parentOrigin',parentOrigin);return url.href;
}
export async function openCollaboration(id:string,lease=crypto.randomUUID(),paired=false):Promise<CollaborationDestination>{
 const bridge=collaborationBridge();if(bridge){if(!bridge.embedded)throw Error('请更新云舱桌面组件后使用原位协作。');return bridge.open(id,lease);}
 if(paired){const directory=await pairedCollaborationDevices();if(!directory)throw Error('当前控制室尚未提供设备目录，请刷新。');return {kind:'web',hostId:id,url:pairedCollaborationFrameURL(directory,id,location.origin)};}
 const state=await readAccountDevices();if(!state)throw accountRequired();return {kind:'web',hostId:id,url:collaborationFrameURL(state,id,location.origin)};
}
