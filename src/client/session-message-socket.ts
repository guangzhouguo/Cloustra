import type {CodexSendRequest} from '../shared/codex-sync';
import {directSelected,isPairedRoomAccess} from './api';
import {ownWorkspaceValue,parentWorkspaceValue} from './workspace-read-runtime';
import type {RemoteJsonResult} from '../shared/remote/contracts';
import {SESSION_MESSAGE_BYTES,sessionTransportSchema,sessionResultSchema,sessionSubmitSchema} from '../shared/session-message-socket';

interface Pending {threadId:string;requestId:string;resolve:(value:RemoteJsonResult)=>void;reject:(reason:Error)=>void;clear:()=>void}
interface Connection {socket:WebSocket;ready:boolean;check:()=>void;pending:Map<string,Pending>;detach:()=>void}
let connection:Connection|undefined;
const localSender={ready:localReady,submit:localSubmit};
function sender(){
 if(connection||typeof window==='undefined'||directSelected()||isPairedRoomAccess())return localSender;
 return parentWorkspaceValue<typeof localSender>('session-submit')??localSender;
}
const uncertain=()=>Object.assign(Error('待送达'),{code:'SESSION_SEND_UNCERTAIN'});

/** The service watcher owns reconnects; this layer never opens or replays a connection. */
export function attachSessionMessageSocket(socket:WebSocket,check:()=>void):()=>void {
 if(typeof window!=='undefined'&&!directSelected()&&!isPairedRoomAccess())
  ownWorkspaceValue('session-submit',()=>localSender);
 connection?.detach();
 const current:Connection={socket,ready:false,check,pending:new Map(),detach};connection=current;
 function detach(){
  current.ready=false;if(connection===current)connection=undefined;
  socket.removeEventListener('message',receive);socket.removeEventListener('close',detach);socket.removeEventListener('error',detach);
  for(const pending of current.pending.values()){pending.clear();pending.reject(uncertain());}current.pending.clear();
 }
 function receive(event:MessageEvent){
  try{
   check();const raw:unknown=JSON.parse(String(event.data));
   if(sessionTransportSchema.safeParse(raw).success){current.ready=true;return;}
   if(!raw||typeof raw!=='object'||!('type'in raw)||raw.type!=='session.result')return;
   const parsed=sessionResultSchema.safeParse(raw);
   const id='id'in raw&&typeof raw.id==='string'?raw.id:'';const pending=current.pending.get(id);if(!pending)return;
   if(!parsed.success||parsed.data.threadId!==pending.threadId||parsed.data.requestId!==pending.requestId){socket.close(1008,'Invalid session receipt');detach();return;}
   current.pending.delete(id);pending.clear();pending.resolve({status:parsed.data.result.status,body:parsed.data.result.body});
  }catch{detach();}
 }
 socket.addEventListener('message',receive);socket.addEventListener('close',detach);socket.addEventListener('error',detach);
 return detach;
}
export function sessionMessageSocketReady():boolean {return sender().ready();}
function localReady():boolean {
 const current=connection;if(!current?.ready||current.socket.readyState!==1)return false;
 try{current.check();return true;}catch{return false;}
}
/** undefined means no frame was dispatched. Any failure after send is uncertain. */
export function trySubmitSessionMessage(...args:Parameters<typeof localSubmit>){return sender().submit(...args);}
function localSubmit(threadId:string,request:CodexSendRequest,csrfToken:string,signal?:AbortSignal):Promise<RemoteJsonResult>|undefined {
 if(!localReady())return;
 const current=connection!;signal?.throwIfAborted();current.check();
 const frame=sessionSubmitSchema.parse({type:'session.submit',id:crypto.randomUUID(),threadId,request,csrfToken}),payload=JSON.stringify(frame);
 if(new TextEncoder().encode(payload).byteLength>SESSION_MESSAGE_BYTES||current.socket.bufferedAmount>262144)return;
 return new Promise((resolve,reject)=>{
  const fail=()=>{const pending=current.pending.get(frame.id);if(!pending)return;current.pending.delete(frame.id);pending.clear();reject(uncertain());};
  const timer=setTimeout(fail,30000);
  const pending:Pending={threadId,requestId:request.requestId,resolve,reject,clear:()=>{clearTimeout(timer);signal?.removeEventListener('abort',fail);}};
  current.pending.set(frame.id,pending);signal?.addEventListener('abort',fail,{once:true});
  try{current.check();current.socket.send(payload);}catch{fail();}
 });
}
