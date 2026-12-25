import {ApiResponseError} from './api-response-error';
import {uiText} from './language';
import {BOARD_BYTES} from '../shared/clipboard';
import {canRetryCodexDelivery} from '../shared/codex-sync';
import {recordConnectionDiagnostic} from './connection-diagnostics';
import {tryReadSessionSocket,sessionFilesSocketReady} from './session-sync-socket';
import type {SessionInputRequest,PreparedSessionInputs} from '../shared/session-files';
import {trySubmitSessionMessage} from './session-message-socket';
import {appIsForeground} from './app-surface-visibility';
import {readPaged} from './paged-read';
import {readDeliveryPages} from './codex-display-pages';
import {DirectController} from './direct-controller';
import {NativeDirectBusinessPeer} from './direct-business-peer';
import {requestRemote,uploadRemote,warmComposerUpload,readRemoteFile,publishRemoteEvent,RemoteUncertainError,trackTransfer} from './remote-transport';
import {remoteReceiptOwner,matchRemoteCall,remoteContract} from '../shared/remote/registry';
import {isLegacyPreviewReadOperation} from '../shared/remote/documents';
import {mapDirectOperation} from './direct-request';
import {directBrowserScope,getMessageRoutes} from './message-route';
import { clearOfflineSessions } from './offline-sessions';
import { documentReadCache } from './document-read-cache';
import {uploadedImagePreviews} from './uploaded-image-previews';
import {PaintLibrary} from './paint-library';
import { computerBasePath, computerUrl, computerStorageKey, getAccountScope, isPairedRoomAccess, setPairedRoomScope } from './computer-scope';
import type { Attachment } from '../shared/types';
import type { UwDocument } from '../shared/uw-documents';
import { uploadTrace,uploadFailureDiagnostic } from './upload-diagnostics';
import { runQueuedUpload, sendUploadRequest, UploadTransportFailure, type UploadProgressListener, type UploadProgress } from './upload-transport';
import { uploadTransfer, UploadTransferUnavailable, UPLOAD_CHUNK_BYTES } from './upload-transfer';
export type { UploadProgress, UploadProgressListener } from './upload-transport';

export type AccessMode = 'local' | 'remote' | 'public';
let accessMode: AccessMode = 'local';
// Baselines, history and explicit recovery use HTTP. /events carries live changes.
const httpWorkspaceReads=new Set(['friends.view','humanBrowser.list','workspace.sessionReads','codex.stopReceipt','workspace.directory','workspace.session','workspace.history','workspace.search','workspace.sync',
  'codex.sidebar','codex.projects','codex.history','codex.sync','codex.deliveries','codex.interactions','codex.queue','core.session','core.legacySession']);
let token = '';
let accessGeneration = 0;
let uploadAccess = new AbortController();
export class ApiTransportError extends Error {
  constructor(message: string, public readonly code: 'NETWORK' | 'RESPONSE' | 'TIMEOUT' = 'NETWORK', public readonly scope: 'service' | 'upload' | 'direct' = 'service') { super(message); }
}
export class ApiUploadError extends ApiTransportError {
  constructor(message: string, code: 'NETWORK' | 'RESPONSE' | 'TIMEOUT' = 'NETWORK') { super(message, code, 'upload'); }
}
export {ApiResponseError};
export const PAIRING_REQUIRED_EVENT = 'butler-pairing-required';
export const MAC_REACHABILITY_EVENT='butler-mac-reachability';
let observation=0,lastMacObservation=0;
function reportMacReachability(path:string,reachable:boolean,order:number):void {
  if(accessMode!=='public'||!/^\/api\/(?:bootstrap(?:\?|$)|apps\/|workspace\/|uw\/|session-images\/)/.test(path)||order<lastMacObservation)return;
  lastMacObservation=order;
  if(typeof window!=='undefined')window.dispatchEvent(new CustomEvent(MAC_REACHABILITY_EVENT,{detail:{reachable}}));
}
const directControllers=new Map<string,DirectController>();
export function getDirectController():DirectController {
  const scope=directBrowserScope();
  let controller=directControllers.get(scope);
  if(!controller){
    let storage:Storage|undefined;
    try{storage=window.localStorage;}catch{/* Private browsing may deny storage. */}
    controller=new DirectController({scope,storage,createPeer:(onFailure,onAvailability)=>{
      const generation=controller!.snapshot.generation;
      return new NativeDirectBusinessPeer({accountAuthorization:!!getAccountScope(),signal:apiSignal,onFailure,onAvailability,onEvent:event=>{
        const current=controller!.snapshot;
        if(directBrowserScope()!==scope||current.generation!==generation||current.preference!=='direct'||current.state!=='ready')return;
        publishRemoteEvent(event as import('../shared/session-sync').ServerEvent);
      }});
    }});
    directControllers.set(scope,controller);
  }
  return controller;
}
export {isPairedRoomAccess} from './computer-scope';
export function directSelected(){return !isPairedRoomAccess()&&accessMode==='public'&&getDirectController().snapshot.preference==='direct';}
export function setDirectActive(active:boolean){getDirectController().setActive(active&&!isPairedRoomAccess()&&!!token&&accessMode==='public');}
export function setToken(value:string){
  token=value;
  if(value){
    getDirectController().authorize();
    if(typeof document!=='undefined')setDirectActive(appIsForeground()&&(typeof navigator==='undefined'||navigator.onLine!==false));
  }
}
/** HTTPS signaling deliberately bypasses the business router. */
export function apiSignal(path:string,method:string,body?:unknown):Promise<unknown> {
  if(!/^\/api\/direct\/(?:capabilities|peers(?:\/[a-f0-9-]{36}(?:\/(?:signal|renew))?)?)$/i.test(path))return Promise.reject(Error('Invalid signaling path'));
  return withApiDeadline(signal=>request(path,{method,headers:{'Content-Type':'application/json','X-Butler-Token':token},...(body===undefined?{}:{body:JSON.stringify(body)}),signal},'json',true),undefined,12000,'直连信令超时，请重试或切换云端。');
}
/** Browser push subscriptions belong to this HTTPS origin, independently of business direct selection. */
export function apiNotifications<T>(action:'status'|'subscribe'|'preferences'|'unsubscribe'|'test',deviceId:string,body?:Record<string,unknown>,signal?:AbortSignal):Promise<T>{
 if(!['status','subscribe','preferences','unsubscribe','test'].includes(action)||!/^[a-f0-9-]{36}$/i.test(deviceId))return Promise.reject(Error('通知请求无效。'));
 const path=action==='status'?'/api/notifications?deviceId='+encodeURIComponent(deviceId):'/api/notifications/'+action;
 return withApiDeadline(active=>request<T>(path,{method:action==='status'?'GET':'POST',headers:{'Content-Type':'application/json','X-Butler-Token':token},...(action==='status'?{}:{body:JSON.stringify({...body,deviceId})}),signal:active},'json',true),signal,15000,'通知设置连接超时，请稍后重试。');
}
/** Recheck after asynchronous admission, before any network/business dispatch. */
export function captureAccessCheck(signal?:AbortSignal):()=>void {
  const generation=accessGeneration,scope=directBrowserScope();
  return()=>{signal?.throwIfAborted();if(generation!==accessGeneration||scope!==directBrowserScope())throw Error('连接已失效，请重新配对。草稿已保留。');};
}
export function setAccessMode(value: AccessMode,scope?:'collaboration-rooms') { accessMode = value;setPairedRoomScope(value==='public'&&scope==='collaboration-rooms');if(isPairedRoomAccess())setDirectActive(false); }
export function getAccessMode(): AccessMode { return accessMode; }
export function isLoopbackPage(): boolean {
  return typeof window !== 'undefined' && ['localhost', '127.0.0.1', '[::1]'].includes(window.location?.hostname);
}
export function isLocalContentAccess(): boolean {
  return accessMode === 'local' && !computerBasePath() && !isPairedRoomAccess();
}
// Preserve the original error for retry and diagnostics while suppressing passive local alerts.
const quietLocalReads = new WeakSet<Error>();
function rememberLocalReadFailure(error: unknown, local: boolean): void {
  if (!local) return;
  if (error instanceof ApiTransportError && error.scope === 'service' ||
      error instanceof ApiResponseError && [408, 502, 503, 504].includes(error.status)) {
    quietLocalReads.add(error);
  }
}
export function getToken(){return token;}
export function getAccessSignal(){return uploadAccess.signal;}
export function cancelRemoteTransfers(){const previous=uploadAccess;uploadAccess=new AbortController();previous.abort();}
export function serviceEventsUrl(base: string, csrfToken: string): URL {
  const url = new URL(computerUrl('/events',new URL(base).pathname), base);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  if (accessMode !== 'public') url.searchParams.set('token', csrfToken);
  return url;
}
export function openServiceEventsSocket():WebSocket { if(isPairedRoomAccess()||directSelected())throw Error('当前连接使用独立会话通道。');return new WebSocket(serviceEventsUrl(window.location.href,token)); }
export function clearAccess() {
  token = '';
  for(const controller of directControllers.values())controller.resetAuthorization();
  void clearOfflineSessions();
  void documentReadCache.clear();
  void new PaintLibrary().clear().catch(()=>{});
  accessGeneration++;
  const previous = uploadAccess; uploadAccess = new AbortController(); previous.abort();
}
export function requirePairing(reason: 'pairing-required' | 'connection-rejected' = 'pairing-required') {
  clearAccess();
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(PAIRING_REQUIRED_EVENT, { detail: { reason } }));
}

async function request<T>(path: string, init: RequestInit, format:'json'|'image'|'file'='json',bypassDirect=false,onTransport?:(transport:'websocket'|'https'|'direct')=>void): Promise<T> {
  const generation = accessGeneration;
  const checkAccess=captureAccessCheck(init.signal??undefined);
  const order=++observation;
  let body:unknown;
  if(!bypassDirect&&format==='json'&&init.method==='POST'&&/^\/api\/apps\/codex\/sessions\/[a-f0-9-]{36}\/messages$/i.test(path)){
    try{if(typeof init.body==='string')body=JSON.parse(init.body);}catch{}
  }
  const operation=!bypassDirect&&format==='json'?mapDirectOperation(path,init.method??'GET',body):null;
  if(operation?.type==='send'){
    const routes=getMessageRoutes();await routes.refresh();checkAccess();
    const owner=routes.owner(operation.sessionId,operation.request.requestId);
    if(owner==='cloud')throw new ApiTransportError('原消息由云端队列接收，请核对云端回执；不会改用直连重复发送。');
    if(owner==='host'&&!isLocalContentAccess()){
      const receipts=await readDeliveryPages(`/api/apps/codex/sessions/${operation.sessionId}/deliveries?requestIds=${operation.request.requestId}`,path=>apiGet(path,init.signal??undefined));
      const receipt=receipts.find(r=>r.requestId===operation.request.requestId&&r.threadId===operation.sessionId);
      checkAccess();if(receipt&&!canRetryCodexDelivery(receipt))return receipt as T;
      // An owner records the chosen destination, not successful host storage.
      // An explicit retry may reach that SAME host with the original ID/input.
      // The host serializes and deduplicates it even if the first write arrives
      // after this lookup. Polling/reconnects never enter this POST path.
    }
    if(directSelected()&&getDirectController().snapshot.state!=='ready')throw new ApiTransportError('直连尚未就绪，请点击重试或手动切换云端。','NETWORK','direct');
    if(!owner){
      const claimed=await routes.claim(operation.sessionId,operation.request.requestId,'host');checkAccess();
      if(!claimed)return request<T>(path,init,format,bypassDirect);
    }
  }
  checkAccess();
  if(!bypassDirect){
    if(path==='/api/mobile/access'&&directSelected()&&getDirectController().snapshot.state==='ready'){const result=await getDirectController().refreshAccess();checkAccess();return result as T;}
    if(path==='/api/mobile/logout'&&directSelected()){
      try{await getDirectController().logout();return {paired:false} as T;}finally{requirePairing();}
    }
    if(body===undefined&&typeof init.body==='string'){try{body=JSON.parse(init.body);}catch{}}
    const call=matchRemoteCall(init.method??'GET',path,body);
    if(call&&(directSelected()||!directSelected()&&format!=='json'&&sessionFilesSocketReady()&&remoteContract(call.operation)?.responseKind==='file'||!isPairedRoomAccess()&&accessMode==='public'&&(remoteReceiptOwner(call)==='ledger'||isLegacyPreviewReadOperation(call.operation)))&& (!!token||path.split('?')[0]!=='/api/bootstrap')){
      if(format!=='json'){
        const file=await readRemoteFile(call,{signal:init.signal??undefined,showTransfer:format!=='image'});
        if(format==='image'&&!/^image\/(?:png|jpeg|webp|bmp|gif|avif)(?:;|$)/i.test(file.mime)){void file.cancel();throw Error('图片格式无效。');}
        if(format==='file'&&file.size>50*1024*1024){void file.cancel();throw Error('文件过大。');}
        const blob=await new Response(file.stream).blob();checkAccess();return new Blob([blob],{type:file.mime}) as T;
      }
      onTransport?.(directSelected()?'direct':'https');
      let result;try{result=await requestRemote(call,init.signal??undefined);}catch(error){if(error instanceof RemoteUncertainError||error instanceof Error&&error.name==='AbortError')throw error;throw new ApiTransportError(error instanceof Error?error.message:'操作结果待核对。','NETWORK',directSelected()?'direct':'service');}
      return readResponse<T>(new Response(result.status===204?null:JSON.stringify(result.body),{status:result.status,headers:{'Content-Type':'application/json'}}),generation,init.signal);
    }
    if(call&&format==='json'&&!directSelected()&&!httpWorkspaceReads.has(call.operation)){
      try{
        const read=tryReadSessionSocket(call,token,init.signal??undefined);
        if(read){onTransport?.('websocket');const result=await read;checkAccess();return await readResponse<T>(new Response(result.status===204?null:JSON.stringify(result.body),{status:result.status,headers:{'Content-Type':'application/json'}}),generation,init.signal);}
      }catch(error){
        if(error instanceof ApiResponseError||error instanceof Error&&error.name==='AbortError')throw error;
        throw new ApiTransportError(error instanceof Error?error.message:'同步暂未完成，稍后自动重试。');
      }
    }
    // Initial pairing/access/bootstrap remain explicit HTTPS control. No other route can bypass direct selection.
    if(directSelected()&&!['/api/mobile/pair','/api/mobile/access'].includes(path)&&!(path.split('?')[0]==='/api/bootstrap'&&!token))throw new ApiTransportError('此操作不支持当前直连，请手动切换云端。','NETWORK','direct');
  }
  if(operation?.type==='send'&&!directSelected()){
    try{
      const submitted=trySubmitSessionMessage(operation.sessionId,operation.request,token,init.signal??undefined);
      if(submitted){const result=await submitted;checkAccess();return await readResponse<T>(new Response(JSON.stringify(result.body),{status:result.status,headers:{'Content-Type':'application/json'}}),generation,init.signal);}
    }catch(error){
      if(error instanceof ApiResponseError||error instanceof Error&&error.name==='AbortError')throw error;
      throw new ApiTransportError(error instanceof Error?error.message:'待送达');
    }
  }
  let response: Response;onTransport?.('https');
  try { response = await fetch(computerUrl(path), { ...init, credentials: 'same-origin' }); }
  catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw error;
    throw new ApiTransportError('无法连接 云舱服务，请检查服务是否仍在运行。草稿会保留。');
  }
  try{
    const value=await readResponse<T>(response,generation,init.signal,format);
    reportMacReachability(path,true,order);return value;
  }catch(error){
    if(error instanceof ApiResponseError&&error.code==='MAC_OFFLINE')reportMacReachability(path,false,order);
    throw error;
  }
}

async function readResponse<T>(response: Response, generation: number, signal?: AbortSignal | null,format:'json'|'image'|'file'='json'): Promise<T> {
  if (signal?.aborted) throw new DOMException('Request aborted', 'AbortError');
  if (generation !== accessGeneration) throw new Error('连接已失效，请重新配对。');
  if (!response.ok) {
    let parsed: unknown;
    try { parsed = await response.json(); }
    catch { /* A proxy may return a non-JSON error page. */ }
    if (signal?.aborted) throw new DOMException('Request aborted', 'AbortError');
    if (generation !== accessGeneration) throw new Error('连接已失效，请重新配对。');
    const body = parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : {};
    const detail = typeof body.error === 'string' ? body.error : typeof body.message === 'string' ? body.message : '';
    // A host-wide endpoint cannot invalidate a room grant. Its owning access probe verifies revocation.
    if (response.status === 401 && body.code === 'PAIRING_REQUIRED' && !isPairedRoomAccess()) requirePairing();
    if (response.status === 403 && body.code === 'CONNECTION_REJECTED') requirePairing('connection-rejected');
    throw new ApiResponseError(detail || `请求失败（${response.status}），请稍后手动重试。`, response.status,typeof body.code==='string'?body.code:undefined);
  }
  let result: T;
  try {
    if(format==='image'){
      if(!/^image\/(?:png|jpeg|webp|bmp|gif|avif)(?:;|$)/i.test(response.headers.get('Content-Type')??''))throw Error('Invalid image response');
      result=await response.blob() as T;
    }else if(format==='file'){
      if(Number(response.headers.get('Content-Length'))>50*1024*1024)throw Error('File too large');
      const reader=response.body?.getReader();if(!reader)throw Error('Missing file body');
      const chunks:Uint8Array<ArrayBuffer>[]=[],limit=50*1024*1024;let size=0;
      try{while(true){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>limit)throw Error('File too large');chunks.push(new Uint8Array(part.value));}}catch(error){await reader.cancel().catch(()=>{});throw error;}finally{reader.releaseLock();}
      result=new Blob(chunks,{type:response.headers.get('Content-Type')??'application/octet-stream'}) as T;
    }else result = response.status === 204 ? undefined as T : await response.json() as T;
  }
  catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw error;
    throw new ApiTransportError('响应未完整收到，请稍后重新核对。', 'RESPONSE');
  }
  if (generation !== accessGeneration) throw new Error('连接已失效，请重新配对。');
  if (signal?.aborted) throw new DOMException('Request aborted', 'AbortError');
  return result;
}

/** Same authentication/revocation checks as JSON reads, including body timeout. */
export function apiImage(path:string,signal?:AbortSignal,timeoutMs=30000):Promise<Blob> {
  const deadline=AbortSignal.timeout(Math.max(1000,Math.min(120000,timeoutMs)));
  return request<Blob>(path,{method:'GET',signal:signal?AbortSignal.any([signal,deadline]):deadline},'image');
}
/** Versioned preview sources may be an original PDF or an image from an older host. */
export async function apiDocumentSource(path:string,signal?:AbortSignal):Promise<Blob>{
  if(!/^\/api\/uw\/codex\/sessions\/[a-f0-9-]{36}\/documents\/(?:previews\/)?[a-f0-9-]{36}\/(?:background\/)?pages\/\d+\/image\?(?=.*(?:^|[?&])?quality=original)[a-z0-9=&]+$/i.test(path))throw Error('原文件地址无效。');
  const blob=await request<Blob>(path,{method:'GET',signal:signal?AbortSignal.any([signal,AbortSignal.timeout(60000)]):AbortSignal.timeout(60000)},'file');
  if(!/^(?:application\/pdf|image\/(?:png|jpeg|webp|bmp|gif|avif))(?:;|$)/i.test(blob.type))throw Error('原文件格式无效。');return blob;
}
/** Private document reads retain normal pairing, cancellation and size limits. */
export function apiOfficeCopy(path:string,body:unknown):Promise<Blob>{if(!/^\/api\/uw\/codex\/sessions\/[a-f0-9-]{36}\/documents\/[a-f0-9-]{36}\/native-copy$/i.test(path))return Promise.reject(Error('副本地址无效。'));return withApiDeadline(signal=>request<Blob>(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal},'file'),undefined,60000,'副本导出尚未完成，请重试。');}
export function apiFile(path:string,signal?:AbortSignal):Promise<Blob> {
  const document=/^\/api\/uw\/codex\/sessions\/[a-f0-9-]{36}\/documents\/[a-f0-9-]{36}\/(?:original\/download|(?:native\/)?download\?revision=\d+)$/i.test(path);
  const paint=/^\/api\/paint\/library\/[a-f0-9-]{36}\/file\?revision=[a-f0-9]{64}$/i.test(path);
  const region=/^\/api\/paint\/layered\/regions\/[a-f0-9-]{36}\/image$/i.test(path);
  const center=/^\/api\/files\/(?:[a-f0-9-]{36}\/download\?revision=\d+|session-download\?id=[a-zA-Z0-9%_.-]{1,160}&version=[a-f0-9]{64})$/.test(path);
  if(!center&&!document&&!paint&&!region&&path!=='/api/experiments/word-projection/source'&&path!=='/api/browser-plugin/certificate')return Promise.reject(Error('文件地址无效。'));
  return request<Blob>(path,{method:'GET',headers:{'X-Butler-Token':token},signal:signal?AbortSignal.any([signal,AbortSignal.timeout(60000)]):AbortSignal.timeout(60000)},'file');
}

/** Only an explicit selection downloads bytes from the current computer. */
export function apiPaintFile(path:string,signal?:AbortSignal):Promise<Blob> {
  if(!path.startsWith('/')||path.length>4096||/[\u0000-\u001f]/u.test(path))return Promise.reject(Error('文件地址无效。'));
  return request<Blob>('/api/paint/file?path='+encodeURIComponent(path),{method:'GET',headers:{'X-Butler-Token':token},signal:signal?AbortSignal.any([signal,AbortSignal.timeout(120000)]):AbortSignal.timeout(120000)},'file');
}

/** Explicit host-file selection, using the same pairing/revocation and body
 * limits as other private file reads. Never accept a caller-supplied URL. */
export function apiHostFile(path:string,revision:string,signal?:AbortSignal):Promise<Blob> {
  if(!path.startsWith('/')||path.startsWith('//')||path.length>4096||/[\u0000-\u001f]/u.test(path)||!/^[a-f0-9]{64}$/.test(revision))return Promise.reject(Error('文件地址无效。'));
  const url='/api/host/files/download?path='+encodeURIComponent(path)+'&revision='+revision,access=getAccessSignal(),checkShared=captureAccessCheck(access);
  return withApiDeadline(async active=>{
    const check=captureAccessCheck(active);check();checkShared();
    // A view closing cancels its reader, not another view's shared download.
    const blob=await documentReadCache.read(url,()=>{checkShared();return request<Blob>(url,{method:'GET',headers:{'X-Butler-Token':token},signal:AbortSignal.any([access,AbortSignal.timeout(60000)])},'file');},{quality:'original'});
    check();checkShared();return blob;
  },signal?AbortSignal.any([signal,access]):access,60000,'读取文件超时，请重试。');
}

async function withApiDeadline<T>(run:(signal:AbortSignal)=>Promise<T>,signal:AbortSignal|undefined,timeoutMs:number,message:string):Promise<T> {
  const controller=new AbortController();
  let timer:ReturnType<typeof setTimeout>|undefined;
  let cancel!:()=>void;
  const deadline=new Promise<never>((_resolve,reject)=>{
    cancel=()=>{controller.abort(signal?.reason);reject(new DOMException('Request aborted','AbortError'));};
    if(signal?.aborted){cancel();return;}
    signal?.addEventListener('abort',cancel,{once:true});
    // Bound headers and body even if the transport ignores abort. Never replay.
    timer=setTimeout(()=>{
      reject(new ApiTransportError(message, 'TIMEOUT'));
      controller.abort();
    },Math.max(1000,Math.min(120000,timeoutMs)));
  });
  try {
    if(signal?.aborted)return await deadline;
    return await Promise.race([run(controller.signal),deadline]);
  } finally {clearTimeout(timer);signal?.removeEventListener('abort',cancel);}
}

/** Global state follows the selected business connection after initial pairing. */
export function apiServiceBootstrap(signal?:AbortSignal,timeoutMs=15000):Promise<import('../shared/types').Bootstrap> {
  const local=isLocalContentAccess();
  let transport:import('../shared/connection-diagnostic').ConnectionDiagnostic['transport'];
  return withApiDeadline<import('../shared/types').Bootstrap>(active=>readPaged('/api/bootstrap',path=>request(path,{method:'GET',signal:active},'json',false,value=>{transport=value;})),signal,timeoutMs,'云舱状态同步超时，请稍后重试。').catch(error=>{
    rememberLocalReadFailure(error,local);
    if(error instanceof ApiTransportError&&error.code==='TIMEOUT')recordConnectionDiagnostic({event:'read-timeout',operation:'core.bootstrap',elapsedMs:timeoutMs,transport});
    throw error;
  });
}
/** Independent browser entry points do not mount the workbench bootstrap loop. */
export async function ensureServiceAccess(signal?:AbortSignal):Promise<void>{
 if(token)return;const check=captureAccessCheck(signal),result=await apiServiceBootstrap(signal,12000);check();
 if(typeof result.csrfToken!=='string'||!result.csrfToken)throw Error('主机浏览器授权尚未就绪，请重新连接');
 setToken(result.csrfToken);
}
export function apiGet<T>(path:string,signal?:AbortSignal,timeoutMs=15000):Promise<T> {
  // Access discovery runs before the server identifies local or remote mode.
  const local = isLocalContentAccess() && (path !== '/api/mobile/access' || isLoopbackPage());
  let transport:import('../shared/connection-diagnostic').ConnectionDiagnostic['transport'];
  const accountProbe = path === '/api/mobile/access' && !!getAccountScope() && !isPairedRoomAccess() && !directSelected();
  return withApiDeadline(async active => {
    const read = () => request<T>(path, {method:'GET',signal:active,
      ...(accountProbe ? {headers:{'X-Cloustra-Require-Host-Session':'1'}} : {}),
    }, 'json', false, value => { transport=value; });
    if (!accountProbe) return read();
    const check = captureAccessCheck(active);
    try { return await read(); }
    catch (error) {
      // The gateway discards an expired host grant before it returns MAC_OFFLINE.
      if (!(error instanceof ApiResponseError && error.status===503 && error.code==='MAC_OFFLINE')) throw error;
      check();
      return read();
    }
  },signal,timeoutMs,'读取超时，请稍后重试。').catch(error=>{
    rememberLocalReadFailure(error,local);
    if(error instanceof ApiTransportError&&error.code==='TIMEOUT'){
      const operation=matchRemoteCall('GET',path)?.operation;
      recordConnectionDiagnostic({event:'read-timeout',operation:operation as import('../shared/connection-diagnostic').ConnectionDiagnostic['operation'],elapsedMs:timeoutMs,transport});
    }
    throw error;
  });
}

function pairDevice(body: { deviceName: string; code?: string; invite?: string; password?: string }): Promise<{ paired: boolean }> {
  return withApiDeadline(signal => request('/api/mobile/pair', {
    method: 'POST', signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }), undefined, 15000, '连接确认超时，输入已保留，请重试。');
}
export function apiPair(code: string, deviceName: string) { return pairDevice({ code, deviceName }); }
export function apiPairInvite(invite: string, deviceName: string) { return pairDevice({ invite, deviceName }); }
export function apiPairPassword(password: string, deviceName: string) { return pairDevice({ password, deviceName }); }

export async function apiPost<T>(path: string, body: unknown, observationTimeoutMs?:number, signal?:AbortSignal): Promise<T> {
  if (!token) throw new Error('尚未建立安全连接，请刷新后重试。');
  signal?.throwIfAborted();
  const init:RequestInit={method:'POST',headers:{'Content-Type':'application/json','X-Butler-Token':token},body:JSON.stringify(body),...(signal?{signal}:{})};
  // Only short control operations opt in. A timeout means unknown, not failed.
  return observationTimeoutMs===undefined?request<T>(path,init):withApiDeadline(active=>request<T>(path,{...init,signal:active}),signal,observationTimeoutMs,'操作结果待核对，不会重复发送。');
}
/** Use the same paired authority, transport and unknown-result semantics as POST. */
export async function apiDelete<T>(path:string,body:unknown={},observationTimeoutMs=30000,signal?:AbortSignal):Promise<T>{
 if(!token)throw new Error('尚未建立安全连接，请刷新后重试。');
 signal?.throwIfAborted();
 return withApiDeadline(active=>request<T>(path,{method:'DELETE',headers:{'Content-Type':'application/json','X-Butler-Token':token},body:JSON.stringify(body),signal:active}),signal,observationTimeoutMs,'操作结果待核对，不会重复提交。');
}

/** A retry must reuse both bytes and requestId: a lost reply may already have committed. */
export function apiSaveDocx(path:string,bytes:ArrayBuffer):Promise<UwDocument> {
  return apiSaveNativeDocument(path,bytes,'document.docx','application/vnd.openxmlformats-officedocument.wordprocessingml.document');
}

export async function apiSaveNativeDocument(path:string,bytes:ArrayBuffer,name:string,type:string,signal?:AbortSignal):Promise<UwDocument> {
  if(!token)throw Error('尚未建立安全连接，请刷新后重试。');
  signal?.throwIfAborted();
  const call=matchRemoteCall('POST',path);
  if(call?.operation!=='documents.postCodexSessionsByThreadIdDocumentsByDocIdNative')throw Error('文件保存地址无效。');
  if(!isPairedRoomAccess()&&(accessMode==='public'||!directSelected()&&sessionFilesSocketReady())){
    const generation=accessGeneration;
    const result=await uploadRemote(call,new File([bytes],name,{type}),{signal});
    return readResponse<UwDocument>(Response.json(result.body,{status:result.status}),generation);
  }
  return request(path,{method:'POST',headers:{'Content-Type':'application/octet-stream','X-Butler-Token':token},body:bytes,signal});
}

export function readUploadBytes(file:File,signal?:AbortSignal):Promise<ArrayBuffer> {
  if(signal?.aborted)return Promise.reject(new DOMException('Upload cancelled','AbortError'));
  return new Promise((resolve,reject)=>{
    const abort=()=>reject(new DOMException('Upload cancelled','AbortError'));
    signal?.addEventListener('abort',abort,{once:true});
    file.arrayBuffer().then(resolve,reject).finally(()=>signal?.removeEventListener('abort',abort));
  });
}

function receiptAttachment(value:unknown):Attachment|null {
  if(!value||typeof value!=='object'||!('status' in value)||value.status!=='complete'||!('attachment' in value))return null;
  const attachment=value.attachment;
  if(!attachment||typeof attachment!=='object')return null;
  const item=attachment as Record<string,unknown>;
  if(typeof item.id!=='string'||!/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(item.id)
    ||typeof item.name!=='string'||!item.name||typeof item.mimeType!=='string'||!/^[\w.+-]+\/[\w.+-]+$/.test(item.mimeType)
    ||typeof item.size!=='number'||!Number.isSafeInteger(item.size)||item.size<1||item.url!==`/api/attachments/${item.id}`)return null;
  return {id:item.id,name:item.name,mimeType:item.mimeType,size:item.size,url:item.url};
}

function waitForUploadReceipt(signal?:AbortSignal):Promise<void> {
  if(signal?.aborted)return Promise.reject(new DOMException('Upload cancelled','AbortError'));
  return new Promise((resolve,reject)=>{
    const abort=()=>{clearTimeout(timer);signal?.removeEventListener('abort',abort);reject(new DOMException('Upload cancelled','AbortError'));};
    const timer=setTimeout(()=>{signal?.removeEventListener('abort',abort);resolve();},1000);
    signal?.addEventListener('abort',abort,{once:true});
  });
}

async function recoverUploadReceipt(path:string,id:string,generation:number,signal?:AbortSignal):Promise<Attachment|null> {
  const kind=path.split('?')[0]==='/api/codex-images'?'codex-images':path.split('?')[0]==='/api/attachments'?'attachments':null;
  if(!kind)return null;
  for(let attempt=0;attempt<3;attempt++) {
    if(signal?.aborted)throw new DOMException('Upload cancelled','AbortError');
    if(generation!==accessGeneration)return null;
    if(attempt)await waitForUploadReceipt(signal);
    if(generation!==accessGeneration)return null;
    try {
      // A lost response does not prove that the upload failed. Read its saved
      // receipt; never repeat a POST or resend the file's bytes automatically.
      const value=await withApiDeadline(active=>request<unknown>(`/api/upload-receipts/${id}?kind=${kind}${new URL(path,'http://local').searchParams.get('threadId')?'&threadId='+encodeURIComponent(new URL(path,'http://local').searchParams.get('threadId')!):''}`,{method:'GET',signal:active},'json',true),signal,15000,'上传回执查询超时。');
      if(generation!==accessGeneration)return null;
      return receiptAttachment(value);
    } catch(error) {
      if(signal?.aborted)throw new DOMException('Upload cancelled','AbortError');
      if(generation!==accessGeneration)return null;
      if(error instanceof ApiResponseError) {
        if(error.status!==404&&error.status<500)return null;
      } else if(!(error instanceof ApiTransportError))return null;
    }
  }
  return null;
}

async function uploadFile<T>(path: string, file: File, mime: string, maxBytes: number, sizeError: string, signal?:AbortSignal, onProgress?:UploadProgressListener, allowEmpty=false,displayThreadId?:string): Promise<T> {
  if (!token) throw new Error('尚未建立安全连接，请刷新后重试。');
  if ((!file.size && !allowEmpty) || file.size > maxBytes) throw new Error(sizeError);
  if(signal?.aborted)throw new DOMException('Upload cancelled','AbortError');
  if(!isPairedRoomAccess()&&(accessMode==='public'||!directSelected()&&sessionFilesSocketReady())){
    const call=matchRemoteCall('POST',path);if(!call)throw Error('此上传不支持当前连接。');
    const trace=uploadTrace(file,token,{deferTransport:true});trace.record('read-start');
    let progress:import('./upload-transport').UploadProgress|undefined;
    try{
      const result=await uploadRemote(call,file.type===mime?file:new File([file],file.name,{type:mime}),{signal,displayThreadId,onTransport:trace.useTransport,onUploadProgress:value=>{progress=value;onProgress?.(value);}});
      const value=await readResponse<T>(new Response(result.status===204?null:JSON.stringify(result.body),{status:result.status}),accessGeneration,signal);trace.record('upload-complete');return value;
    }catch(error){trace.record('upload-failed',{...uploadFailureDiagnostic(error),...(progress?{phase:progress.phase,lastLoaded:progress.loaded}:{})});if(error instanceof UploadTransferUnavailable)throw new ApiResponseError('当前公网连接暂时无法上传文件，请稍后核对。',503,'TRANSFER_UNAVAILABLE');throw error;}
  }
  const generation = accessGeneration, uploadToken = token;
  const transferKind=path.split('?')[0]==='/api/codex-images'?'codex-images':path.split('?')[0]==='/api/attachments'?'attachments':null;
  const trace=uploadTrace(file,uploadToken);
  const lifetime=new AbortController(), accessSignal=uploadAccess.signal;
  const activity=trackTransfer('cloud','upload',file.name,file.size,displayThreadId??matchRemoteCall('POST',path)?.params.threadId);
  const cancel=()=>{lifetime.abort();activity.finish();};
  signal?.addEventListener('abort',cancel,{once:true});
  accessSignal.addEventListener('abort',cancel,{once:true});
  let postStarted=false, lastLoaded=0, phase:UploadProgress['phase']='queued';
  const report:UploadProgressListener=progress=>{
    if(lifetime.signal.aborted||generation!==accessGeneration)return;
    lastLoaded=progress.loaded;phase=progress.phase;activity.update(progress);onProgress?.(progress);
  };
  report({phase:'queued',loaded:0,total:file.size});
  try {
    const result=await runQueuedUpload(async activeSignal=>{
      if(generation!==accessGeneration)throw new Error('连接已失效，请重新配对。');
      if(activeSignal.aborted)throw new DOMException('Upload cancelled','AbortError');
      report({phase:'reading',loaded:0,total:file.size});trace.record('read-start');
      let bytes:ArrayBuffer;
      try {bytes=await readUploadBytes(file,activeSignal);}
      catch(error) {
        const cancelled=error instanceof Error&&error.name==='AbortError';
        trace.record('read-failed',{code:cancelled?'CANCELLED':'FILE_READ'});
        if(cancelled)throw error;
        throw new Error('无法读取所选文件，请在照片或文件下载完成后重新选择。');
      }
      if(bytes.byteLength!==file.size){trace.record('read-failed',{code:'FILE_TRUNCATED'});throw new Error('所选文件未读取完整，请在照片或文件下载完成后重新选择。');}
      trace.record('read-complete');
      if(generation!==accessGeneration)throw new Error('连接已失效，请重新配对。');
      if(activeSignal.aborted)throw new DOMException('Upload cancelled','AbortError');
      // WebKit may lose access to a disk-backed File. Preserve its exact bytes
      // in a memory-backed Blob, including HEIC and other original image types.
      // https://bugs.webkit.org/show_bug.cgi?id=319985
      trace.record('upload-start');report({phase:'uploading',loaded:0,total:file.size});
      if(transferKind&&!isPairedRoomAccess()){
        try{return await uploadTransfer({id:trace.id,kind:transferKind,...(new URL(path,'http://local').searchParams.get('threadId')?{threadId:new URL(path,'http://local').searchParams.get('threadId')!}:{}),name:file.name,mime,bytes,signal:activeSignal,onProgress:report,request:async value=>{
          if(generation!==accessGeneration)throw new DOMException('Connection changed','AbortError');
          const headers={'X-Butler-Token':uploadToken,'X-Butler-Upload-Id':trace.id,...trace.headers,...value.headers};
          if(value.method==='PUT'){
            const response=await sendUploadRequest(value.path,{'Content-Type':'application/octet-stream',...headers},value.body as Blob,value.signal,value.onProgress,'PUT');
            return readResponse(response,generation,value.signal);
          }
          return request(value.path,{method:value.method,headers:{'Content-Type':'application/json',...headers},...(value.body!==undefined?{body:JSON.stringify(value.body)}:{}),signal:value.signal},'json',true);
        }}) as T;}
        catch(error){
          if(!(error instanceof UploadTransferUnavailable))throw error;
          if(accessMode==='public')throw new ApiResponseError('当前公网连接暂时无法上传文件，请稍后重试。',503,'TRANSFER_UNAVAILABLE');
        }
      }
      postStarted=true;
      let response:Response;
      try {response=await sendUploadRequest(path,{'X-Butler-Token':uploadToken,'X-File-Name':encodeURIComponent(file.name),'Content-Type':mime,'X-Butler-Upload-Id':trace.id,...trace.headers},new Blob([bytes],{type:mime}),activeSignal,report);}
      catch(error) {
        if(error instanceof Error&&error.name==='AbortError')throw error;
        throw new ApiUploadError('文件上传连接中断，正在核对上传结果。',error instanceof UploadTransportFailure?error.code:'NETWORK');
      }
      if(activeSignal.aborted)throw new DOMException('Upload cancelled','AbortError');
      report({phase:'processing',loaded:file.size,total:file.size});
      return readResponse<T>(response,generation,activeSignal);
    },lifetime.signal,transferKind?Math.max(120000,Math.ceil(file.size/UPLOAD_CHUNK_BYTES)*2000):120000);
    trace.record('upload-complete',{phase,lastLoaded});return result;
  } catch(cause) {
    const error=cause instanceof UploadTransportFailure?new ApiUploadError('文件上传超时，正在核对上传结果。',cause.code):cause;
    if(generation!==accessGeneration){trace.record('upload-failed',{code:'AUTH',phase,lastLoaded});throw new Error('连接已失效，请重新配对。');}
    trace.record('upload-failed',{phase,lastLoaded,code:error instanceof Error&&error.name==='AbortError'?'CANCELLED':error instanceof ApiResponseError?'HTTP':error instanceof ApiTransportError?error.code:'UNKNOWN',...(error instanceof ApiResponseError?{httpStatus:error.status}:{})});
    if(error instanceof ApiTransportError) {
      if(postStarted){
        report({phase:'processing',loaded:lastLoaded,total:file.size});
        // Recovery shares the upload budget too: several lost POST responses
        // must not fan out into enough slow receipt reads to starve live sync.
        // The completed POST slot has already been released, so this cannot
        // deadlock; receipt reads remain bounded and never resend file bytes.
        const attachment=await runQueuedUpload(recoverySignal=>recoverUploadReceipt(path,trace.id,generation,recoverySignal),lifetime.signal);
        if(generation!==accessGeneration)throw new Error('连接已失效，请重新配对。');
        if(lifetime.signal.aborted)throw new DOMException('Upload cancelled','AbortError');
        if(attachment){trace.record('upload-complete',{phase,lastLoaded});return attachment as T;}
      }
      throw new ApiUploadError(uiText('未收到文件上传结果，请重试。（记录 {0}）',trace.id.slice(0,8)),error.code);
    }
    throw error;
  } finally {
    activity.finish();
    signal?.removeEventListener('abort',cancel);accessSignal.removeEventListener('abort',cancel);
  }
}

export async function uploadAttachment(file: File): Promise<Attachment> {
  const image = file.type.startsWith('image/');
  return uploadFile('/api/attachments', file, file.type || 'application/octet-stream', (image ? 20 : 100) * 1024 * 1024,
    image ? '请选择不超过 20 MiB 的图片。' : '请选择不超过 100 MiB 的文件。');
}

// Speculative reads share the foreground capability check. A failed probe
// is evicted by sessionFilesAvailable and never sends a file or a message.
export function prepareComposerUpload(threadId:string){
 if(!threadId||!token||isPairedRoomAccess()||directSelected()||!sessionFilesSocketReady())return;
 warmComposerUpload();
 void sessionFilesAvailable(threadId).catch(()=>{});
}
const sessionFileCapabilities=new Map<string,Promise<boolean>>();
export async function sessionFilesAvailable(threadId:string):Promise<boolean>{
 const key=accessGeneration+':'+computerStorageKey('session-files')+':'+threadId;let pending=sessionFileCapabilities.get(key);
 if(!pending){pending=apiGet<{sessionFiles:boolean;preparedInputs:boolean}>(`/api/uw/codex/sessions/${encodeURIComponent(threadId)}/documents/inputs/capabilities`).then(v=>v.sessionFiles===true&&v.preparedInputs===true,error=>{sessionFileCapabilities.delete(key);if(error instanceof ApiResponseError&&error.status===404)return false;throw error;});sessionFileCapabilities.set(key,pending);while(sessionFileCapabilities.size>64)sessionFileCapabilities.delete(sessionFileCapabilities.keys().next().value!);}
 return pending;
}
export async function prepareCodexInputs(threadId:string,body:SessionInputRequest,lookupOnly:boolean):Promise<PreparedSessionInputs|undefined>{
 const scope=computerStorageKey('image'),access=getAccessSignal();
 if(!lookupOnly&&!await sessionFilesAvailable(threadId))return;
 const base=`/api/uw/codex/sessions/${encodeURIComponent(threadId)}/documents/inputs`;
 const result=await (lookupOnly?apiGet<PreparedSessionInputs>(base+'/'+body.requestId):apiPost<PreparedSessionInputs>(base,body));
 if(!access.aborted&&scope===computerStorageKey('image')&&result.requestId===body.requestId&&result.messageRequestId===body.messageRequestId&&Array.isArray(result.attachmentIds)&&result.attachmentIds.length===body.imageIds.length&&new Set(result.attachmentIds).size===result.attachmentIds.length){
  for(const [index,id] of result.attachmentIds.entries())uploadedImagePreviews.link(scope,access,`/api/attachments/${body.imageIds[index]}`,`/api/attachments/${id}`);
 }
 return result;
}
export async function uploadCodexImage(file: File,signal?:AbortSignal,onProgress?:UploadProgressListener,threadId?:string): Promise<Attachment> {
  const scope=computerStorageKey('image'),access=getAccessSignal();
  const scoped=threadId&&await sessionFilesAvailable(threadId);
  const attachment=await uploadFile<Attachment>('/api/codex-images'+(scoped?'?threadId='+encodeURIComponent(threadId!):''), file, file.type || 'application/octet-stream', 20 * 1024 * 1024, '请选择不超过 20 MiB 的图片。',signal,onProgress,false,threadId);
  if(!access.aborted&&scope===computerStorageKey('image')&&attachment.url===`/api/attachments/${attachment.id}`)uploadedImagePreviews.remember(scope,access,attachment.url,file);
  return attachment;
}

/** Match only confirmed message image identities; preview bytes remain separate
 * from the versioned host read and are replaced when that read completes. */
export function linkUploadedImagePreview(from:string,to:string):void {
 const scope=computerStorageKey('image'),access=getAccessSignal();
 // On reload only the receipt thumbnail may have been read. Keep it visible
 // across the switch to the native message while its own image downloads.
 const blob=documentReadCache.peek<Blob>(from)??documentReadCache.peek<Blob>(from+'?quality=thumbnail')??uploadedImagePreviews.get(scope,access,from);
 if(blob instanceof Blob)uploadedImagePreviews.remember(scope,access,to,blob);
}

export async function uploadUwDocument(threadId:string,file:File,signal?:AbortSignal,onProgress?:UploadProgressListener,membership?:'deferred'):Promise<UwDocument> {
  if(!token)throw new Error('尚未建立安全连接，请刷新后重试。');
  if(file.size>50*1024*1024||file.size<1&&!/\.(md|txt)$/i.test(file.name))throw new Error('请选择不超过 50 MB 的文件。');
  const allowed=new Set(['application/pdf','image/png','image/jpeg','image/webp','image/bmp','application/vnd.openxmlformats-officedocument.wordprocessingml.document','application/vnd.openxmlformats-officedocument.presentationml.presentation','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet']);
  const extension=file.name.split('.').pop()?.toLowerCase()??'';
  const inferred:Record<string,string>={pdf:'application/pdf',png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp',bmp:'image/bmp',docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',pptx:'application/vnd.openxmlformats-officedocument.presentationml.presentation',xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'};
  const mime=allowed.has(file.type)?file.type:inferred[extension]||'application/octet-stream';
  return uploadFile(`/api/uw/codex/sessions/${encodeURIComponent(threadId)}/documents/upload${membership==='deferred'?'?membership=deferred':''}`, file, mime, 50 * 1024 * 1024, '请选择不超过 50 MB 的文件。',signal,onProgress,/\.(md|txt)$/i.test(file.name));
}

export function errorText(error: unknown): string { return error instanceof Error ? (quietLocalReads.has(error)?'':error.message) : '操作未完成，请重试。'; }

/** Stable identity belongs to the upload, including a retry after a lost reply. */
export function uploadLibraryFile(file:File,requestId:string,options:{parentId?:string;replaceId?:string;revision?:number;category?:'file'|'backup';signal?:AbortSignal;onProgress?:UploadProgressListener}={}){
 const query=new URLSearchParams({requestId,...(options.parentId?{parentId:options.parentId}:{}),...(options.replaceId?{replaceId:options.replaceId,revision:String(options.revision)}:{}),...(options.category?{category:options.category}:{})});
 return uploadFile<import('../shared/host-library').LibraryActionResult>(`/api/files/upload?${query}`,file,'application/octet-stream',100*1024*1024,'单个上传文件目前最大 100 MiB；更大的文件可从主机目录收录。',options.signal,options.onProgress,true);
}

export async function composePaintRegion(id:string,file:File,signal?:AbortSignal,expectedRevision?:string):Promise<import('../shared/paint').PaintComposite>{
  if(!/^[a-f0-9-]{36}$/.test(id))throw Error('局部画布标识无效。');
  if(expectedRevision&&!/^[a-f0-9]{64}$/.test(expectedRevision))throw Error('原图版本无效，请重新打开选区。');
  return uploadFile(`/api/paint/regions/${id}/compose`+(expectedRevision?'?expectedRevision='+expectedRevision:''),file,'application/octet-stream',50*1024*1024,'局部作品超过 50 MB，请缩小选区或降低选区精度。',signal);
}
export async function savePaintCanvasSource(file:File,signal?:AbortSignal,threadId?:string,destination?:{paintId:string;revision:string}|{library:true;membership?:'deferred'}):Promise<import('../shared/paint').PaintComposite>{
  const query=destination?('paintId'in destination?new URLSearchParams(destination):new URLSearchParams({library:'1',...(destination.membership?{membership:destination.membership}:{})})):new URLSearchParams(threadId?{threadId}:{});
  return uploadFile('/api/paint/canvas'+(query.size?'?'+query:''),file,'application/octet-stream',50*1024*1024,'当前画布超过 50 MB，请先保存作品并缩小画布。',signal);
}
export function uploadPaintWork(file:File,existing?:{id:string;revision:string},signal?:AbortSignal,membership?:'deferred'):Promise<import('../shared/paint').PaintLibraryEntry>{
  const query=new URLSearchParams({...existing,...(membership?{membership}:{})});
  return uploadFile('/api/paint/library/upload'+(query.size?'?'+query:''),file,'application/octet-stream',50*1024*1024,'作品超过 50 MB，请使用局部绘画。',signal);
}
export function removePaintWork(id:string):Promise<unknown>{
  return withApiDeadline(signal=>request('/api/paint/library/'+encodeURIComponent(id),{method:'DELETE',headers:{'X-Butler-Token':token},signal}),undefined,15000,'暂未确认移出结果，请刷新查看。');
}

export function uploadClipboardBatch(file:File,requestId:string,signal:AbortSignal,scope?:string){
 return uploadFile<{saved:true}>('/api/clipboard/board/upload?requestId='+encodeURIComponent(requestId)+(scope?'&scope='+encodeURIComponent(scope):''),file,'application/octet-stream',BOARD_BYTES,'每次最多发送 50 MiB（含附件信息）。',signal);
}
export function readClipboardFile(id:string,signal:AbortSignal,scope?:string,onProgress?:(loaded:number,total:number)=>void){
 if(!/^[a-f0-9-]{36}$/.test(id)||!token)throw Error('剪贴板连接已失效。');
 return withApiDeadline(async active=>{
  const file=await readRemoteFile({operation:'clipboard.boardFile',params:{id},query:{},body:scope?{scope}:{}},
    {signal:active,onProgress,showTransfer:false});
  if(file.size>BOARD_BYTES){await file.cancel();throw Error('文件过大。');}
  const blob=await new Response(file.stream).blob();active.throwIfAborted();
  return new Blob([blob],{type:file.mime});
 },signal,120000,'获取剪贴板内容超时。');
}
