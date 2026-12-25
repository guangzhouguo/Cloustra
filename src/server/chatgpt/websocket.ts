import {createHash} from 'node:crypto';
import WebSocket,{type ClientOptions,type RawData} from 'ws';
import type {ChatGptCompleteInput} from './provider.js';
import {CompletionAccumulator,type ChatGptCompletion} from './stream.js';
import {ChatGptError,cancelled,upstreamError} from './errors.js';

export type SocketFactory=(url:string,options:ClientOptions)=>WebSocket;
interface Credential {token:string;connectionRevision:string;model:string;reasoningEffort:string}
interface Lane {socket:WebSocket;scope:string;hashes:string[];responseId?:string;contextTokens?:number;busy:boolean;openedAt:number;timer?:ReturnType<typeof setTimeout>}
const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const interrupted=()=>new ChatGptError('stream_interrupted','ChatGPT 续聊连接已中断，未确认的回复不会自动重放。下次发送会从主机记录恢复上下文。');
const invalid=()=>new ChatGptError('invalid_stream','ChatGPT 续聊回复来源或格式不匹配。');

/** Ephemeral connection cache only; all durable conversation data belongs to the host store. */
export class ChatGptSockets {
 private lanes=new Map<string,Lane>();
 constructor(private open:SocketFactory=(url,options)=>new WebSocket(url,options)){}
 private drop(key:string,lane:Lane){clearTimeout(lane.timer);if(this.lanes.get(key)===lane)this.lanes.delete(key);lane.socket.terminate();}
 close(){for(const [key,lane] of this.lanes)this.drop(key,lane);}
 async complete(key:string,input:ChatGptCompleteInput,credential:Credential):Promise<ChatGptCompletion>{
  input.signal.throwIfAborted();
  const scope=digest([credential.connectionRevision,credential.token,credential.model,credential.reasoningEffort,input.instructions]);
  let lane=this.lanes.get(key);
  if(lane?.busy)throw new ChatGptError('conversation_busy','当前 ChatGPT 讨论仍在回复。');
  if(lane&&(lane.scope!==scope||lane.socket.readyState!==WebSocket.OPEN||Date.now()-lane.openedAt>55*60000)){this.drop(key,lane);lane=undefined;}
  if(!lane){
   if(this.lanes.size>=8){const idle=[...this.lanes].find(([,value])=>!value.busy);if(!idle)throw new ChatGptError('connections_busy','当前 ChatGPT 同时进行的讨论过多，请等待一条回复完成。');this.drop(...idle);}
   const socket=this.open('wss://api.openai.com/v1/responses',{headers:{Authorization:`Bearer ${credential.token}`},handshakeTimeout:20000,maxPayload:8*1024*1024,followRedirects:false});
   lane={socket,scope,hashes:[],busy:false,openedAt:Date.now()};this.lanes.set(key,lane);
   socket.on('error',()=>{}); // Active calls receive errors below; idle errors never escape as unhandled events.
   const created=lane;socket.on('close',()=>{clearTimeout(created.timer);if(this.lanes.get(key)===created)this.lanes.delete(key);});
  }
  clearTimeout(lane.timer);lane.busy=true;
  const active=lane,socket=active.socket,hashes=input.input.map(digest);
  // Server usage includes retained reasoning that is absent from our visible-text hashes.
  // Treat each new UTF-8 byte as one token of allowance; missing usage forces a rebase.
  const addedBytes=Buffer.byteLength(JSON.stringify(input.input.slice(active.hashes.length)),'utf8');
  let incremental=Boolean(active.responseId&&active.contextTokens!==undefined&&active.contextTokens+addedBytes<=48000&&active.hashes.length<hashes.length&&active.hashes.every((hash,i)=>hash===hashes[i]));
  try{
   const result=await new Promise<ChatGptCompletion>((resolve,reject)=>{
    let settled=false,recovered=false,started=false,responseId:string|undefined;
    const accumulator=new CompletionAccumulator(credential.model,input.onDelta);
    const finish=(error?:Error,value?:ChatGptCompletion)=>{
     if(settled)return;settled=true;
     socket.off('open',send);socket.off('message',message);socket.off('close',closed);socket.off('error',failed);socket.off('unexpected-response',unexpected);input.signal.removeEventListener('abort',abort);
     if(error)reject(error);else resolve(value!);
    };
    const send=()=>{
     if(input.signal.aborted){abort();return;}
     socket.send(JSON.stringify({type:'response.create',model:credential.model,instructions:input.instructions,reasoning:{effort:credential.reasoningEffort},store:false,
      ...(incremental?{previous_response_id:active.responseId}:{}),input:incremental?input.input.slice(active.hashes.length):input.input}),error=>{if(error)finish(interrupted());});
    };
    const message=(raw:RawData)=>{
     if(settled||input.signal.aborted)return;
     try{
      const event=JSON.parse(raw.toString());
      if(event?.type==='error'&&(event.code??event.error?.code)==='previous_response_not_found'&&incremental&&!started&&!recovered){recovered=true;incremental=false;active.responseId=undefined;active.hashes=[];send();return;}
      if(event?.type==='response.created'){
       if(typeof event.response?.id!=='string'||responseId&&responseId!==event.response.id)throw invalid();
       responseId=event.response.id;started=true;
      }
      if(event?.response_id!==undefined&&responseId&&event.response_id!==responseId)throw invalid();
      if(event?.type?.startsWith('response.')&&event.type!=='response.failed')started=true;
      if(event?.type==='response.completed'){
       const id=event.response?.id;
       if(typeof id!=='string'||!/^resp_[a-zA-Z0-9_-]{1,200}$/.test(id)||(responseId&&id!==responseId))throw invalid();
       responseId=id;
      }
      const complete=accumulator.push(event);
      if(complete){active.contextTokens=complete.inputTokens!==null&&complete.outputTokens!==null?complete.inputTokens+complete.outputTokens:undefined;active.responseId=responseId;active.hashes=[...hashes,digest({role:'assistant',content:complete.text})];finish(undefined,{...complete,contextMode:incremental?'incremental':'rebuilt'});}
     }catch(error){finish(error instanceof ChatGptError?error:invalid());}
    };
    const closed=()=>finish(interrupted()),failed=()=>finish(interrupted()),abort=()=>finish(cancelled());
    const unexpected=(_request:unknown,response:{statusCode?:number;resume:()=>void})=>{response.resume();finish(upstreamError(response.statusCode??0));};
    socket.on('message',message);socket.once('close',closed);socket.once('error',failed);socket.once('unexpected-response',unexpected);input.signal.addEventListener('abort',abort,{once:true});
    if(input.signal.aborted)abort();else if(socket.readyState===WebSocket.OPEN)send();else if(socket.readyState===WebSocket.CONNECTING)socket.once('open',send);else closed();
   });
   input.signal.throwIfAborted();return result;
  }catch(error){this.drop(key,active);throw error;}
  finally{
   active.busy=false;
   if(this.lanes.get(key)===active){active.timer=setTimeout(()=>this.drop(key,active),10*60000);active.timer.unref();}
  }
 }
}
