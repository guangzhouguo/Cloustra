import {requestRemote} from './remote-transport';
import {directSelected,captureAccessCheck} from './api';
import type { UploadProgress } from './upload-transport';
export const UPLOAD_CLIENT_BUILD = '2026-10-28-transport-5';
type Stage = 'read-start'|'read-complete'|'read-failed'|'upload-start'|'upload-complete'|'upload-failed';
type Code = 'FILE_READ'|'FILE_TRUNCATED'|'NETWORK'|'HTTP'|'RESPONSE'|'TIMEOUT'|'AUTH'|'UNKNOWN'|'CANCELLED';
export interface UploadDiagnostic {
  id:string;stage:Stage;bytes:number;mime?:string;elapsedMs:number;clientBuild:string;
  code?:Code;httpStatus?:number;online?:boolean;visibility?:'visible'|'hidden';
  transport?:'xhr'|'fetch'|'websocket'|'https'|'direct';phase?:UploadProgress['phase'];lastLoaded?:number;
}

// Diagnostic requests are serialized and bounded, so they cannot occupy all
// browser connections while the real upload is using a slow mobile connection.
let pending=Promise.resolve();
let queued=0;
function report(event:UploadDiagnostic,token:string,selected:boolean) {
  if(typeof document==='undefined'||typeof navigator==='undefined'||!token||queued>=40||selected!==directSelected())return;
  const check=captureAccessCheck();
  queued++;
  pending=pending.then(async()=>{
    const controller=new AbortController();
    const timeout=setTimeout(()=>controller.abort(),4000);
    try {
      check();if(selected!==directSelected())return;
      await requestRemote({operation:'core.uploadDiagnostic',params:{},query:{},body:event},controller.signal);
    } catch { /* Diagnostics must not interrupt or retry the upload. */ }
    finally {clearTimeout(timeout);queued--;}
  });
}

export function uploadFailureDiagnostic(error:unknown):{code:Code;httpStatus?:number}{
 const value=error as {name?:string;status?:number;code?:string}|undefined;
 if(value?.name==='AbortError')return {code:'CANCELLED'};
 if(Number.isInteger(value?.status)&&value!.status!>=400&&value!.status!<=599)return {code:[401,403].includes(value!.status!)?'AUTH':'HTTP',httpStatus:value!.status};
 if(['FILE_READ','FILE_TRUNCATED','NETWORK','TIMEOUT','RESPONSE','AUTH'].includes(value?.code??''))return {code:value!.code as Code};
 return {code:error instanceof TypeError?'NETWORK':'UNKNOWN'};
}
export function uploadTrace(file:Pick<File,'size'|'type'>,token:string,options:{deferTransport?:boolean}={}) {
  const id=crypto.randomUUID(),started=Date.now(),selected=directSelected();
  const legacyTransport=typeof XMLHttpRequest==='undefined'?'fetch' as const:'xhr' as const;
  let transport:UploadDiagnostic['transport']=options.deferTransport?undefined:legacyTransport;
  return {id,useTransport:(value:'websocket'|'https'|'direct')=>{transport=value;},headers:{'X-Butler-Upload-Build':UPLOAD_CLIENT_BUILD,'X-Butler-Upload-Transport':legacyTransport},
    record(stage:Stage,extra:{code?:Code;httpStatus?:number;phase?:UploadProgress['phase'];lastLoaded?:number}={}) {
    const mime=/^[\w.+-]+\/[\w.+-]+$/.test(file.type)&&file.type.length<=100?file.type:undefined;
    report({id,stage,bytes:file.size,mime,clientBuild:UPLOAD_CLIENT_BUILD,...(transport?{transport}:{}),elapsedMs:Math.min(86400000,Math.max(0,Date.now()-started)),
      ...(typeof navigator!=='undefined'?{online:navigator.onLine}:{}),
      ...(typeof document!=='undefined'?{visibility:document.hidden?'hidden' as const:'visible' as const}:{}),...extra},token,selected);
  }};
}
