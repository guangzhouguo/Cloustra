import {applyViewLanguage,useInterfaceLanguage,type InterfaceLanguage} from './language';
import {useCallback} from 'react';
import {createRoot} from 'react-dom/client';
import {CodexQuotaCard} from './CodexQuotaCard';
import type {QuotaAccountView} from './codex-quota';
import type {CodexConsumeResetInput,CodexConsumeResetResult} from '../shared/codex-account';
import {ApiResponseError} from './api-response-error';

type Host={key:string;name:string};
type ShellState={language?:InterfaceLanguage;devicesOpen?:boolean;deviceQuotaHost:Host|null;account?:{origin:string|null;profile:{id:string}|null}};
const cachePrefix='cloustra:desktop-quota:v1:';
declare const window:Window&{butlerBrowser:{
  onState:(listener:(state:ShellState)=>void)=>void;
  consumeDeviceResetCredit:(key:string,body:CodexConsumeResetInput)=>Promise<{result:CodexConsumeResetResult}|{status:number;code?:string;notSent?:boolean}>;
  readDeviceQuota:(key:string)=>Promise<{view:QuotaAccountView}|{status:number}>;
}};

function DeviceQuota({host}:{host:Host}){
  useInterfaceLanguage();
  const read=useCallback(async()=>{
    const result=await window.butlerBrowser.readDeviceQuota(host.key);
    if('status' in result)throw Object.assign(Error('额度查询失败'),{status:result.status});
    return result.view;
  },[host.key]);
  const consume=async(body:CodexConsumeResetInput,retry:boolean)=>{
    const response=await window.butlerBrowser.consumeDeviceResetCredit(host.key,body);
    if('status' in response)throw new ApiResponseError('未能确认额度重置结果。',response.status,response.notSent&&!retry?'CODEX_RESET_NOT_SUBMITTED':response.code);
    return response.result;
  };
  return <CodexQuotaCard consumeCredit={consume} active manualRefresh={false} hostName={host.name} storageKey={cachePrefix+host.key} readAccount={read}/>;
}

const root=createRoot(document.getElementById('device-quota')!);
let owner:string|undefined;
let lastHost:Host|null=null;
window.butlerBrowser.onState(({devicesOpen,deviceQuotaHost,account,language})=>{
  void applyViewLanguage(language);
  const host=devicesOpen===false?null:deviceQuotaHost;
  const nextOwner=JSON.stringify([account?.origin??null,account?.profile?.id??null]);
  if(owner!==undefined&&owner!==nextOwner){
    lastHost=null;root.render(null);
    try{
      for(const key of Object.keys(localStorage))if(key.startsWith(cachePrefix))localStorage.removeItem(key);
    }catch{/* The shell also works without persistent storage. */}
  }
  owner=nextOwner;
  if(host?.key===lastHost?.key&&host?.name===lastHost?.name)return;
  lastHost=host;
  root.render(host?<DeviceQuota key={nextOwner+host.key} host={host}/>:null);
});
