import {timingSafeEqual} from 'node:crypto';
import {WebSocket,type RawData} from 'ws';
import {SESSION_MESSAGE_BYTES,sessionSubmitSchema} from '../shared/session-message-socket.js';
import type {ExecuteRemote,RemoteContext} from './remote/types.js';
interface Authorization {accessMode:RemoteContext['accessMode'];csrfToken:string;publicSessionId?:string}
const matches=(a:string,b:string)=>{const left=Buffer.from(a),right=Buffer.from(b);return left.length===right.length&&timingSafeEqual(left,right);};

/** Attached only after /events Origin, Cookie, local token and preview authorization. */
export function bindSessionMessageSocket(socket:WebSocket,options:{authorize:()=>Authorization|null;execute:ExecuteRemote}){
 const lifetime=new AbortController(),pending=new Set<string>();
 const authorize=()=>{try{return options.authorize();}catch{return null;}};
 const send=(value:unknown)=>{if(socket.readyState!==WebSocket.OPEN)return;if(socket.bufferedAmount>524288){socket.close(1013,'Session connection busy');return;}socket.send(JSON.stringify(value));};
 const stop=()=>{lifetime.abort();socket.off('message',receive);socket.off('close',stop);socket.off('error',stop);};
 const receive=(data:RawData,binary:boolean)=>{
  if(binary)return;
  const bytes=Array.isArray(data)?Buffer.concat(data):Buffer.from(data as ArrayBuffer);
  if(bytes.length>SESSION_MESSAGE_BYTES){socket.close(1008,'Session message too large');return;}
  let raw:unknown;try{raw=JSON.parse(bytes.toString());}catch{return;}
  if(!raw||typeof raw!=='object'||!('type'in raw)||raw.type!=='session.submit')return;
  const parsed=sessionSubmitSchema.safeParse(raw);
  if(!parsed.success||pending.has(parsed.data.id)){socket.close(1008,'Invalid session submission');return;}
  const frame=parsed.data,auth=authorize();
  const reply=(result:{status:number;body?:unknown})=>send({type:'session.result',id:frame.id,threadId:frame.threadId,requestId:frame.request.requestId,result});
  if(!auth||!matches(frame.csrfToken,auth.csrfToken)){reply({status:403,body:{error:'手机授权已失效，请刷新界面。'}});return;}
  const context:RemoteContext={...auth,signal:lifetime.signal,assertAuthorized(){
   const fresh=authorize();if(!fresh||fresh.accessMode!==auth.accessMode||fresh.publicSessionId!==auth.publicSessionId||!matches(frame.csrfToken,fresh.csrfToken))throw Object.assign(Error('手机授权已失效，请刷新界面。'),{status:403});
  }};
  pending.add(frame.id);
  void options.execute({operation:'codex.send',params:{id:frame.threadId},query:{},body:frame.request},context).then(result=>{
   if(!authorize())return;reply(result.kind==='json'?{status:result.status,body:result.body}:{status:500,body:{error:'接收结果待核对。'}});
  },()=>reply({status:503,body:{error:'接收结果待核对，请查看原消息。'}})).finally(()=>pending.delete(frame.id));
 };
 socket.on('message',receive);socket.on('close',stop);socket.on('error',stop);
 send({type:'session.transport',version:1,maxBytes:SESSION_MESSAGE_BYTES});
 return stop;
}
