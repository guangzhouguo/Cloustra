import type {RoomCheckpoint,RoomMessage} from '../../shared/room-coordinator.js';
import type {RoomRouter} from './router.js';
/** Split by Unicode code points; every source byte is read before advancing throughSeq. */
export async function summarizeRoomMessage(router:RoomRouter,message:RoomMessage,previous:RoomCheckpoint|undefined,signal:AbortSignal,assertCurrent:()=>void):Promise<RoomCheckpoint>{
 if(!router.summarize)throw Error('主会话历史需要整理后才能派发。');
 const chunks:string[]=[];let chunk='',bytes=0;
 for(const point of message.text){const size=Buffer.byteLength(point);if(bytes+size>12000){chunks.push(chunk);chunk='';bytes=0;}chunk+=point;bytes+=size;}chunks.push(chunk);
 let text=previous?.text??'';
 for(let index=0;index<chunks.length;index++){assertCurrent();text=await router.summarize(JSON.stringify({previous:text,source:{id:message.id,role:message.role,part:index+1,parts:chunks.length,text:chunks[index]}}),signal);assertCurrent();}
 return {throughSeq:message.seq,text,sources:[...(previous?[`checkpoint:${message.sessionId}:${previous.throughSeq}`]:[]),message.id],createdAt:new Date().toISOString()};
}

/** Batch ordinary messages to avoid a model request for each line of old history. */
export async function summarizeRoomMessages(router:RoomRouter,messages:RoomMessage[],previous:RoomCheckpoint|undefined,signal:AbortSignal,assertCurrent:()=>void):Promise<RoomCheckpoint|undefined>{
 let checkpoint=previous,batch:RoomMessage[]=[];
 const flush=async()=>{if(!batch.length)return;assertCurrent();const text=await router.summarize!(JSON.stringify({previous:checkpoint??null,messages:batch}),signal);assertCurrent();checkpoint={throughSeq:batch.at(-1)!.seq,text,sources:[...(checkpoint?[`checkpoint:${batch[0].sessionId}:${checkpoint.throughSeq}`]:[]),...batch.map(m=>m.id)],createdAt:new Date().toISOString()};batch=[];};
 for(const message of messages){
  if(Buffer.byteLength(JSON.stringify(message))>24000){await flush();checkpoint=await summarizeRoomMessage(router,message,checkpoint,signal,assertCurrent);}
  else{if(Buffer.byteLength(JSON.stringify([...batch,message]))>24000)await flush();batch.push(message);}
 }
 await flush();return checkpoint;
}
