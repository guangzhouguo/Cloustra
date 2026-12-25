import {VERIFICATION_IMAGE_LIMIT} from '../../shared/direct-verification.js';
import {createHash} from 'node:crypto';
import {z} from 'zod';
import type {BrowserVerificationFrame} from '../../shared/browser.js';
import {BrowserService,browserVerificationInputSchema,browserVerificationRestartSchema} from './service.js';
const uuid=z.string().uuid();
const messageSchema=z.discriminatedUnion('type',[
  z.object({type:z.literal('verification.open'),jobId:uuid,verificationId:uuid}).strict(),
  z.object({type:z.literal('verification.presented'),frameId:uuid}).strict(),
  z.object({type:z.literal('verification.input'),body:browserVerificationInputSchema}).strict(),
  z.object({type:z.literal('verification.refresh')}).strict(),
  z.object({type:z.literal('verification.restart'),body:browserVerificationRestartSchema}).strict(),
]);
export interface VerificationWire {
 send(value:unknown):void|Promise<void>;
 onMessage(listener:(value:unknown)=>void):()=>void;
 onClose(listener:()=>void):()=>void;
 close(code?:number,reason?:string):void;
 bufferedBytes():number;
 reserve?(bytes:number):void;
 release?(bytes:number):void;
}
/** Transport adapters supply the authenticated owner; frames never use broadcast. */
export function bindVerificationSession(wire:VerificationWire,service:BrowserService,isAuthorized:()=>boolean){
  const acknowledged=new Map<string,string>();
  let pendingCharge=0;
  const releasePending=()=>{wire.release?.(pendingCharge);pendingCharge=0;};
  let detachMessage=()=>{},detachClose=()=>{};
  let jobId='',verificationId='',closed=false,busy=false,opening=false,checking=false,refreshing=false,lastCheck=0,lastPing=0;
  let pageKind:BrowserVerificationFrame['pageKind'];
  let live:Awaited<ReturnType<BrowserService['openVerificationStream']>>|undefined;
  let pending:BrowserVerificationFrame|undefined,presented='',lastImage='';
  const inFlight:Array<{id:string;sentAt:number}>=[];
  let roundTrip=160,lastSent:number|undefined,flushTimer:ReturnType<typeof setTimeout>|undefined;
  const resetFrames=()=>{inFlight.length=0;pending=undefined;releasePending();lastImage='';lastSent=undefined;clearTimeout(flushTimer);flushTimer=undefined;};
  const authorized=()=>{try{return isAuthorized();}catch{return false;}};
  const current=()=>{try{const job=service.get(jobId);return job.status==='waiting'&&job.verification?.id===verificationId;}catch{return false;}};
  const close=()=>{if(closed)return;closed=true;clearInterval(timer);detachMessage();detachClose();resetFrames();void live?.close();};
  const send=(value:unknown)=>{if(closed)return; if(!authorized()){wire.close(4001,'Access expired');close();return;}try{void Promise.resolve(wire.send(value)).catch(()=>{wire.close(1013,'Stream unavailable');close();});}catch{wire.close(1013,'Stream unavailable');close();}};
  const error=(status:number,requestId?:string,recovery: 'wait'|'refresh'|'reload'|'reconnect'=status===409?'refresh':status===403||status===410?'reload':'reconnect')=>send({type:'verification.error',status,recovery,...(requestId?{requestId}:{}),message:status===501?'主机正在更新，使用兼容连接。':status===409?'网页已更新，请在新画面上继续。':status===403||status===410?'网页连接需要恢复。':'连接暂时中断，操作不会自动重发。'});
  const openFailed=(cause:unknown,requestId?:string)=>{
    const status=(cause as {status?:number}).status??502;
    error(status,requestId,[403,410].includes(status)?'reload':'reconnect');
    if(![403,410,501].includes(status)){wire.close(1013,'Stream unavailable');close();}
  };
  const jobChanged=()=>{
    try{const job=service.get(jobId);if(job.status!=='waiting'||job.verification?.id!==verificationId){
      send({type:'verification.job',job});wire.close(1000,'Task updated');close();return true;
    }}catch{wire.close(4009,'Task changed');close();return true;}
    return false;
  };
  const checkComplete=()=>{
    if(closed||opening||busy||checking||!live||pageKind!=='results'||Date.now()-lastCheck<500)return;
    checking=true;lastCheck=Date.now();
    void service.verificationCompleted(jobId,verificationId).then(job=>{
      if(job&&!closed){send({type:'verification.job',job});wire.close(1000,'Verified');close();}
    }).catch(()=>{if(!closed&&!current())jobChanged();}).finally(()=>{checking=false;});
  };
  const scheduleFlush=(delay:number)=>{
    if(!flushTimer)flushTimer=setTimeout(()=>{flushTimer=undefined;flush();},delay);
  };
  const flush=()=>{
    if(closed||!pending)return;
    // Two frames may cross the network; unsent frames collapse to the latest.
    if(inFlight.some(frame=>frame.id===pending!.id)||(pending.id===presented&&createHash('sha256').update(pending.image).digest('hex')===lastImage)){pending=undefined;releasePending();return;}
    if(inFlight.length>=2)return;
    if(wire.bufferedBytes()>256*1024){scheduleFlush(80);return;}
    const interval=Math.max(80,Math.min(500,roundTrip/2));
    const remaining=lastSent===undefined?0:interval-(Date.now()-lastSent);
    if(remaining>0){scheduleFlush(Math.ceil(remaining));return;}
    if(!current()){jobChanged();return;}
    const frame=pending;pending=undefined;releasePending();lastSent=Date.now();
    inFlight.push({id:frame.id,sentAt:lastSent});lastImage=createHash('sha256').update(frame.image).digest('hex');send({type:'verification.frame',frame});
  };
  const frame=(value:BrowserVerificationFrame)=>{if(closed)return;releasePending();pending=undefined;if(value.image.length>VERIFICATION_IMAGE_LIMIT){wire.close(1013,'Frame limit');close();return;}try{wire.reserve?.(value.image.length+65536);pendingCharge=value.image.length+65536;pending=value;pageKind=value.pageKind;}catch{return;}flush();checkComplete();};
  const open=async()=>{
    opening=true;
    try{const next=await service.openVerificationStream(jobId,verificationId,frame,cause=>{
      if((cause as {code?:string}).code==='verification_replaced'){wire.close(4009,'Window replaced');close();return;}
      const status=(cause as {status?:number}).status??502;
      // A live channel without a host page cannot recover by pinging. Reopen
      // the stream so the service can restore a lost page once, if necessary.
      if(status===410){error(status,undefined,'reconnect');wire.close(1013,'Host page closed');close();return;}
      error(status);
    });
      if(closed){await next.close();return;}live=next;send({type:'verification.ready'});
    }finally{opening=false;checkComplete();}
  };
  const timer=setInterval(()=>{
    if(!jobId||closed)return;
    if(!authorized()){wire.close(4001,'Session changed');close();return;}
    if(jobChanged())return;
    if(Date.now()-lastPing>=5000){send({type:'verification.ping'});lastPing=Date.now();}flush();checkComplete();
  },1000);timer.unref();
  detachClose=wire.onClose(close);
  detachMessage=wire.onMessage(value=>{
    if(closed)return;
    if(!authorized()){wire.close(4001,'Access expired');close();return;}
    const typed=value as {type?:unknown}|null;
    // Existing event subscribers send no verification messages.
    if(typeof typed?.type!=='string'||!typed.type.startsWith('verification.'))return;
    const parsed=messageSchema.safeParse(value);if(!parsed.success){error(400);return;}
    const message=parsed.data;
    if(message.type==='verification.open'){
      if(jobId){error(409);return;}jobId=message.jobId;verificationId=message.verificationId;
      if(jobChanged())return;
      void open().catch(cause=>openFailed(cause));return;
    }
    if(!jobId||!current()){error(409);return;}
    if(message.type==='verification.presented'){
      const index=inFlight.findIndex(frame=>frame.id===message.frameId);
      if(index>=0){
        const receipt=inFlight[index];roundTrip=.8*roundTrip+.2*Math.max(1,Date.now()-receipt.sentAt);
        presented=receipt.id;inFlight.splice(0,index+1);flush();
      }return;
    }
    const requestId=message.type==='verification.input'||message.type==='verification.restart'?message.body.requestId:undefined;
    const fingerprint=requestId?createHash('sha256').update(JSON.stringify(message)).digest('hex'):'';
    if(requestId&&acknowledged.has(requestId)){if(acknowledged.get(requestId)===fingerprint)send({type:'verification.ack',requestId});else error(409,requestId);return;}
    if(requestId&&acknowledged.size>=512){error(429,requestId);return;}
    if(busy||opening){error(409,requestId,'wait');return;}
    if(!live&&message.type!=='verification.restart'){openFailed({status:503},requestId);return;}
    // A screenshot is read-only and must never consume the human input lock.
    if(message.type==='verification.refresh'){
      if(refreshing)return;refreshing=true;resetFrames();
      void live!.refresh().catch(cause=>error((cause as {status?:number}).status??502)).finally(()=>{refreshing=false;});return;
    }
    if(message.type==='verification.input'&&(message.body.frameId!==presented||message.body.verificationId!==verificationId)){error(409,requestId);return;}
    if(message.type==='verification.restart'&&message.body.verificationId!==verificationId){error(409,requestId);return;}
    busy=true;
    void (async()=>{
      if(message.type==='verification.input')await live!.input(message.body);
      else if(message.type==='verification.restart'){
        await live?.close();live=undefined;resetFrames();presented='';roundTrip=160;
        await service.restartVerification(jobId,message.body);await open();
      }
      if(requestId){acknowledged.set(requestId,fingerprint);send({type:'verification.ack',requestId});}
    })().catch(cause=>{if(!live)openFailed(cause,requestId);else error((cause as {status?:number}).status??502,requestId);}).finally(()=>{busy=false;});
  });
  return close;
}
