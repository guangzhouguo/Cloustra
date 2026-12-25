import {validAgentTaskTarget} from '../shared/agent-task-center';
import {computerBasePath,computerStorageKey} from './computer-scope';import {apiNotifications,captureAccessCheck,getAccessSignal} from './api';import type {NotificationEvent,NotificationSettings} from '../shared/notifications';
const memoryIds=new Map<string,string>();
export function notificationDeviceId(){const key=computerStorageKey('butler:push-device-v1');let id=memoryIds.get(key);try{id=window.localStorage.getItem(key)??id;}catch{}if(!id||!/^[a-f0-9-]{36}$/i.test(id)){id=crypto.randomUUID();try{window.localStorage.setItem(key,id);}catch{}}memoryIds.set(key,id);return id;}
export function notificationSupport(){
 const ios=/iPhone|iPad|iPod/i.test(navigator.userAgent)||/Macintosh/i.test(navigator.userAgent)&&navigator.maxTouchPoints>1;
 const standalone=window.matchMedia?.('(display-mode: standalone)').matches||(navigator as Navigator&{standalone?:boolean}).standalone===true;
 return {needsHomeScreen:ios&&!standalone,supported:typeof isSecureContext!=='undefined'&&isSecureContext&&'serviceWorker' in navigator&&typeof Notification!=='undefined'&&typeof PushManager!=='undefined',permission:typeof Notification==='undefined'?'unsupported':Notification.permission};
}
function publicKeyBytes(value:string){const decoded=atob(value.replace(/-/g,'+').replace(/_/g,'/'));return Uint8Array.from(decoded,c=>c.charCodeAt(0)).buffer;}
function activeWorker(registration:ServiceWorkerRegistration){if(registration.active?.state==='activated'||registration.active&&registration.active.state===undefined)return Promise.resolve();return new Promise<void>((resolve,reject)=>{const worker=registration.installing??registration.waiting??registration.active;if(!worker)return reject(Error('通知组件尚未就绪。'));const done=()=>{clearTimeout(timer);worker.removeEventListener('statechange',changed);},changed=()=>{if(worker.state==='activated'){done();resolve();}else if(worker.state==='redundant'){done();reject(Error('通知组件未能启动。'));}},timer=setTimeout(()=>{done();reject(Error('通知组件启动超时，请重试。'));},15000);worker.addEventListener('statechange',changed);changed();});}
export async function enablePhoneNotifications(publicKey:string):Promise<NotificationSettings>{
 const support=notificationSupport();if(support.needsHomeScreen)throw Error('请先添加到主屏幕，再从云舱图标打开。');if(!support.supported)throw Error('当前浏览器暂不支持系统通知，请使用受支持的 HTTPS 主屏幕入口。');
 const check=captureAccessCheck(getAccessSignal());
 // Called synchronously from the user's enable click, before any network await.
 const permission=Notification.permission==='default'?Notification.requestPermission():Promise.resolve(Notification.permission);
 if(await permission!=='granted')throw Error('通知权限未开启，请在系统通知设置中允许 云舱。');check();
 const base=computerBasePath(),script=new URL(base+'/notification-worker.js',window.location.origin).href;
 const registration=await navigator.serviceWorker.register(script,{scope:base+'/',updateViaCache:'none'});await activeWorker(registration);check();
 let subscription=await registration.pushManager.getSubscription();
 if(!subscription)subscription=await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:publicKeyBytes(publicKey)});check();
 return apiNotifications('subscribe',notificationDeviceId(),{subscription:subscription.toJSON(),basePath:base});
}
export async function disablePhoneNotifications(){const result=await apiNotifications<NotificationSettings>('unsubscribe',notificationDeviceId());try{const registration=await navigator.serviceWorker.getRegistration(computerBasePath()+'/');if(registration?.active?.scriptURL===new URL(computerBasePath()+'/notification-worker.js',window.location.origin).href)await (await registration.pushManager.getSubscription())?.unsubscribe();}catch{}return result;}
const notificationSources:NotificationEvent['source'][]=['codex','zcode','zcode-room','antigravity','butler','uw','discussion','orchestration','personal','test'];
export function notificationTarget(href=window.location.href):Pick<NotificationEvent,'sessionId'|'source'>|null{
 try{
  const url=new URL(href,window.location.origin),base=computerBasePath();
  if(url.origin!==window.location.origin||url.pathname!==base+'/'||url.searchParams.getAll('notificationSession').length!==1||url.searchParams.getAll('notificationSource').length!==1)return null;
  const sessionId=url.searchParams.get('notificationSession')!,name=url.searchParams.get('notificationSource');
  const source=notificationSources.find(value=>value===name);
  return source&&/^[a-z0-9_:-]{1,200}$/i.test(sessionId)?{sessionId,source}:null;
 }catch{return null;}
}
export function notificationDestination(target:NonNullable<ReturnType<typeof notificationTarget>>){
 if(target.source==='orchestration'){const split=target.sessionId.indexOf(':');const task=validAgentTaskTarget(target.sessionId.slice(0,split),target.sessionId.slice(split+1));if(!task)throw Error('协作通知目标无效。');return {app:'multi-agent' as const,task};}
 if(target.source==='personal')return {app:'applications' as const,page:'reminders' as const};
 if(target.source==='test')return {app:'butler' as const,view:'settings' as const};
 if(target.source==='butler')return {app:'butler' as const,view:'tasks' as const,taskId:target.sessionId};
 if(target.source==='zcode')return {app:'zcode' as const,threadId:target.sessionId};
 return {app:'office' as const,sessionId:target.sessionId};
}

export function listenToPhoneNotifications(open:(target:NonNullable<ReturnType<typeof notificationTarget>>)=>void,warm:(id:string)=>void){
 const workers=navigator.serviceWorker;
 if(!workers)return ()=>{};
 const script=new URL(computerBasePath()+'/notification-worker.js',location.origin).href;
 const receive=(event:MessageEvent)=>{
  if(!event.source||!('scriptURL' in event.source)||event.source.scriptURL!==script||typeof event.data?.url!=='string')return;
  const target=notificationTarget(event.data.url);
  if(!target)return;
  if(event.data.type==='cloustra-notification-ready'&&target.source==='codex')warm(target.sessionId);
  if(event.data.type==='cloustra-notification-open'){open(target);event.ports[0]?.postMessage('opened');}
 };
 workers.addEventListener('message',receive);
 return ()=>workers.removeEventListener('message',receive);
}
