import type {CodexNotification} from './codex-bridge.js';

type VoiceRpc = {
  request(method:string, params:Record<string,unknown>):Promise<unknown>;
  onEvent(listener:(event:CodexNotification)=>void):()=>void;
};
export type VoiceBinding = {threadId:string; rpc:VoiceRpc};
type Offer = {callId:string; sdp:string};
const problem=(message:string,status=409)=>Object.assign(new Error(message),{status});
const ended=()=>problem('这次语音聊天已结束。');
const unavailable=()=>problem('Codex 实时语音连接失败，请检查主机的 Codex 登录和网络后重试。',503);

// Only signaling crosses the workspace API. Audio is negotiated directly with Codex.
// A call holds the thread until its native stop settles, including cancellation during startup.
export class CodexVoiceCalls {
  private readonly calls=new Map<string,Call>();
  get inFlight(){return this.calls.size;}
  constructor(private readonly bind:(sessionId:string)=>Promise<VoiceBinding>){}

  async start(id:string, owner:string, offer:Offer, authorize:()=>void){
    if(this.calls.has(id))throw problem('此会话已有语音聊天，请先在原设备结束。');
    const call=new Call(offer.callId,owner,()=>this.calls.delete(id));
    this.calls.set(id,call);
    try {
      const binding=await this.bind(id);
      authorize();
      const sdp=await call.connect(binding,offer.sdp);
      authorize();
      return {callId:call.id,sdp};
    } catch(error) {
      await call.close();
      throw error;
    }
  }

  touch(id:string,owner:string,callId:string){
    const call=this.calls.get(id);
    if(!call||call.owner!==owner||call.id!==callId||!call.active)throw ended();
    call.renew();
    return {callId};
  }

  async stop(id:string,owner:string,callId:string){
    const call=this.calls.get(id);
    if(call?.id===callId&&call.owner===owner)await call.close();
    return {callId};
  }

  async close(){await Promise.all([...this.calls.values()].map(call=>call.close()));}
}

class Call {
  private timer:ReturnType<typeof setTimeout>;
  private unsubscribe?:()=>void;
  private stopNative?:()=>Promise<void>;
  private rejectAnswer?:(error:Error)=>void;
  private closing?:Promise<void>;
  private closed=false;
  private native:'starting'|'owned'|'released'='starting';
  active=false;

  constructor(readonly id:string,readonly owner:string,private readonly release:()=>void){
    this.timer=setTimeout(()=>void this.close(),30_000);
    this.timer.unref();
  }

  renew(){
    clearTimeout(this.timer);
    this.timer=setTimeout(()=>void this.close(),45_000);
    this.timer.unref();
  }

  async connect({rpc,threadId}:VoiceBinding,offer:string){
    if(this.closed)throw ended();
    const answer=new Promise<string>((resolve,reject)=>{
      this.rejectAnswer=reject;
      this.unsubscribe=rpc.onEvent(event=>{
        const p=(event.params??{}) as Record<string,unknown>;
        if(event.method==='butler/connectionClosed'||event.method==='$disconnected'){
          this.native='released';void this.close();return;
        }
        if(p.threadId!==threadId)return;
        switch(event.method){
          case 'thread/realtime/started':
            this.native=p.realtimeSessionId===this.id?'owned':'released';
            if(this.native==='released')void this.close();
            break;
          case 'thread/realtime/sdp':
            if(this.native==='owned'&&typeof p.sdp==='string'&&p.sdp.startsWith('v=0')&&p.sdp.length<=65536)resolve(p.sdp);
            break;
          case 'thread/realtime/error':
            reject(unavailable());void this.close();break;
          case 'thread/realtime/closed':
            this.native='released';void this.close();break;
        }
      });
    });
    const start=rpc.request('thread/realtime/start',{
      threadId,voiceSessionId:this.id,realtimeSessionId:this.id,version:'v3',outputModality:'audio',transport:{type:'webrtc',sdp:offer},
    });
    this.stopNative=async()=>{
      await start;
      // Startup acknowledgements can precede the 'started' notification. A stop after
      // our accepted start is ordered on the same connection, unless another call owns it.
      if(this.native!=='released')await rpc.request('thread/realtime/stop',{threadId});
    };
    const [,sdp]=await Promise.all([start.catch(()=>{throw unavailable();}),answer]);
    if(this.closed)throw ended();
    this.active=true;
    this.renew();
    return sdp;
  }

  close(){
    if(this.closing)return this.closing;
    this.closed=true;this.active=false;clearTimeout(this.timer);
    this.rejectAnswer?.(ended());
    this.closing=Promise.resolve().then(()=>this.stopNative?.()).catch(()=>{}).finally(()=>{
      this.unsubscribe?.();this.release();
    });
    return this.closing;
  }
}
