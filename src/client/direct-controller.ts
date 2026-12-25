import type {RemoteCall,RemoteJsonResult} from '../shared/remote/contracts';
import type {BusinessCommand,BusinessCapabilities} from '../shared/direct-business-protocol';
import type {TransferBlock} from '../shared/remote/transfers';
import type {DirectOperation,DirectResult} from '../shared/direct-protocol';
export class DirectUnavailableError extends Error {}
export type DirectPreference='cloud'|'direct';
interface DirectStats {localCandidateType?:string;remoteCandidateType?:string}
export interface DirectSnapshot {
  preference:DirectPreference;
  state:'idle'|'connecting'|'ready'|'suspended'|'reconnecting'|'disconnected'|'unavailable';
  reason:string;
  generation:number;
  stats?:DirectStats;
  version?:'direct-business-v2';
  capabilities?:Readonly<BusinessCapabilities>;
}
export interface DirectPeerPort {
  stats?:DirectStats;
  start():Promise<void>;
  request(operation:DirectOperation,signal?:AbortSignal):Promise<Omit<DirectResult,'callId'>>;
  close():void;
}
export interface DirectBusinessPeerPort {
 stats?:DirectStats;capabilities?:BusinessCapabilities;start():Promise<void>;close():void;
 requestRemote(call:RemoteCall,signal?:AbortSignal):Promise<RemoteJsonResult>;
 transfer(command:Exclude<BusinessCommand,{kind:'call'}>,signal?:AbortSignal):Promise<RemoteJsonResult>;
 writeStream(id:string,index:number,bytes:Uint8Array,sha256:string,signal?:AbortSignal):Promise<RemoteJsonResult>;
 readStream(id:string,index:number,signal?:AbortSignal):Promise<TransferBlock>;
 readStreamRange?(id:string,index:number,signal?:AbortSignal):Promise<TransferBlock>;
 openVerification?(onClosed:()=>void):import('./remote-transport-types').VerificationSocket;
 openBrowser?(onClosed:()=>void):import('./remote-transport-types').BrowserDataSocket;
 refreshAccess():Promise<{mode:'public';paired:true;enabled:true}>;logout():Promise<void>;
}
type PeerPort=DirectPeerPort|DirectBusinessPeerPort;
interface Options {
  scope:string;
  storage?:Pick<Storage,'getItem'|'setItem'>;
  createPeer:(failed:(error:Error)=>void,availability?:(available:boolean)=>void)=>PeerPort;
}
export class DirectController {
  private inflight=new Map<PeerPort,number>();
  private lifetimes=new Map<PeerPort,AbortController>();
  private retired=new Set<PeerPort>();
  private drainTimers=new Map<PeerPort,ReturnType<typeof setTimeout>>();
  private listeners=new Set<()=>void>();
  private peer?:PeerPort;
  private active=false;
  private disposed=false;
  private authorized=true;
  private recoveryEligible=false;
  private recoveryAttempts=0;
  private recoveryTimer?:ReturnType<typeof setTimeout>;
  private stableTimer?:ReturnType<typeof setTimeout>;
  snapshot:DirectSnapshot;
  constructor(private readonly options:Options){
    let preference:DirectPreference='cloud';
    try{if(options.storage?.getItem(`butler:direct-v1:${options.scope}`)==='direct')preference='direct';}catch{}
    this.snapshot={preference,state:'idle',reason:'',generation:0};
  }
  subscribe=(listener:()=>void)=>{this.listeners.add(listener);return()=>{this.listeners.delete(listener);};};
  private publish(change:Partial<DirectSnapshot>){
    this.snapshot={...this.snapshot,...change};
    for(const listener of this.listeners)listener();
  }
  private closePeer(peer:PeerPort){this.lifetimes.get(peer)?.abort();this.lifetimes.delete(peer);peer.close();}
  private finishRetired(peer:PeerPort){clearTimeout(this.drainTimers.get(peer));this.drainTimers.delete(peer);if(this.retired.delete(peer))this.closePeer(peer);}
  private closeRetired(){for(const peer of this.retired)this.finishRetired(peer);}
  private stop(drain=false){
    clearTimeout(this.recoveryTimer);this.recoveryTimer=undefined;
    clearTimeout(this.stableTimer);this.stableTimer=undefined;
    const peer=this.peer;this.peer=undefined;
    this.publish({generation:this.snapshot.generation+1,stats:undefined,version:undefined,capabilities:undefined});
    if(peer){
      // Retired transfers may drain for at most two minutes; authorization/page close cancels immediately.
      if(drain&&(this.inflight.get(peer)??0)>0){this.retired.add(peer);const timer=setTimeout(()=>this.finishRetired(peer),120000);timer.unref?.();this.drainTimers.set(peer,timer);}
      else this.closePeer(peer);
    }
  }
  setPreference(preference:DirectPreference){
    if(preference===this.snapshot.preference)return;
    this.recoveryEligible=false;this.stop(preference==='cloud');
    this.publish({preference,state:'idle',reason:''});
    try{this.options.storage?.setItem(`butler:direct-v1:${this.options.scope}`,preference);}catch{}
    if(preference==='direct')this.connect();
  }
  setActive(active:boolean){
    if(active===this.active)return;
    this.active=active;
    if(!active){this.recoveryEligible=false;this.stop();this.closeRetired();this.publish({state:'idle'});}
    else this.connect();
  }
  resetAuthorization(){
    this.authorized=false;this.recoveryEligible=false;this.stop();this.closeRetired();
    this.publish({state:'idle',reason:'请重新配对。'});
  }
  authorize(){if(this.authorized)return;this.authorized=true;this.connect();}
  retry(){this.recoveryEligible=false;this.stop();this.connect();}
  private canConnect(){return !this.disposed&&this.active&&this.authorized&&this.snapshot.preference==='direct';}
  private scheduleRecovery(){
    if(!this.recoveryEligible||!this.canConnect()||this.recoveryAttempts>=2)return;
    const generation=this.snapshot.generation,delay=this.recoveryAttempts===0?1000:3000;
    this.publish({state:'reconnecting',reason:`直连已中断，${delay/1000} 秒后尝试恢复连接；未确认操作需要核对，不会自动重发。`});
    this.recoveryTimer=setTimeout(()=>{
      this.recoveryTimer=undefined;
      if(generation!==this.snapshot.generation||!this.canConnect()||this.peer)return;
      this.recoveryAttempts++;this.connect(true);
    },delay);this.recoveryTimer.unref?.();
  }
  private connect(recovering=false){
    if(!this.canConnect()||this.peer)return;
    const generation=this.snapshot.generation;
    let proved=false,available=true;
    this.publish({state:recovering?'reconnecting':'connecting',reason:recovering?'正在恢复直连；未确认操作需要核对，不会自动重发。':''});
    const current=()=>!this.disposed&&generation===this.snapshot.generation;
    const fail=(error:Error)=>{
      if(!current())return;
      this.stop();this.publish({state:error instanceof DirectUnavailableError?'unavailable':'disconnected',reason:error.message||'直连中断，请重试或切换云端。'});
      if(!(error instanceof DirectUnavailableError))this.scheduleRecovery();
    };
    const ready=(peer:PeerPort)=>{
      this.recoveryEligible=true;
      this.publish({state:'ready',reason:'',stats:peer.stats?{...peer.stats}:undefined,...('capabilities' in peer&&peer.capabilities?{version:peer.capabilities.version,capabilities:Object.freeze({...peer.capabilities})}:{})});
      clearTimeout(this.stableTimer);
      // Flapping and explicit retries never replenish the automatic budget.
      this.stableTimer=setTimeout(()=>{if(current()&&this.peer===peer&&this.snapshot.state==='ready')this.recoveryAttempts=0;},60000);this.stableTimer.unref?.();
    };
    const availability=(value:boolean)=>{
      if(!current())return;available=value;
      clearTimeout(this.stableTimer);this.stableTimer=undefined;
      if(!value)this.publish({state:'suspended',reason:'直连暂时中断，暂停新操作；未确认操作需要核对，不会自动重发。'});
      else if(proved&&this.peer)ready(this.peer);
      else this.publish({state:recovering?'reconnecting':'connecting',reason:''});
    };
    try{
      const peer=this.options.createPeer(fail,availability);
      // A factory may fail synchronously before returning its peer.
      if(!current()){peer.close();return;}
      this.peer=peer;this.lifetimes.set(peer,new AbortController());
      void peer.start().then(()=>{
        if(current()&&this.peer===peer){proved=true;if(available)ready(peer);}
      },fail);
    }catch(error){fail(error instanceof Error?error:Error('直连不可用。'));}
  }
  request(operation:DirectOperation,signal?:AbortSignal){
    if(this.snapshot.preference!=='direct'||this.snapshot.state!=='ready'||!this.peer){
      return Promise.reject(Error('直连尚未就绪，请点击重试或手动切换云端。'));
    }
    const peer=this.peer;if(!('request' in peer))return Promise.reject(new DirectUnavailableError('此连接使用业务直连接口。'));
    this.inflight.set(peer,(this.inflight.get(peer)??0)+1);
    return peer.request(operation,signal).finally(()=>{
      const count=(this.inflight.get(peer)??1)-1;
      if(count)this.inflight.set(peer,count);
      else{this.inflight.delete(peer);this.finishRetired(peer);}
    });
  }
  /** File adapters keep this lease until the whole handle completes or is cancelled. */
  captureBusiness():{peer:DirectBusinessPeerPort;signal:AbortSignal;release():void}{
    const peer=this.peer;if(this.snapshot.preference!=='direct'||this.snapshot.state!=='ready'||!peer||!('requestRemote' in peer))throw new DirectUnavailableError('业务直连尚未就绪，请重试或手动切换云端。');
    this.inflight.set(peer,(this.inflight.get(peer)??0)+1);let released=false;return {peer,signal:this.lifetimes.get(peer)!.signal,release:()=>{if(released)return;released=true;const count=(this.inflight.get(peer)??1)-1;if(count)this.inflight.set(peer,count);else{this.inflight.delete(peer);this.finishRetired(peer);}}};
  }
  private async businessCall<T>(call:(peer:DirectBusinessPeerPort)=>Promise<T>):Promise<T>{const lease=this.captureBusiness();try{return await call(lease.peer);}finally{lease.release();}}
  requestRemote(call:RemoteCall,signal?:AbortSignal){return this.businessCall(peer=>peer.requestRemote(call,signal));}
  transfer(command:Exclude<BusinessCommand,{kind:'call'}>,signal?:AbortSignal){return this.businessCall(peer=>peer.transfer(command,signal));}
  writeStream(id:string,index:number,bytes:Uint8Array,sha256:string,signal?:AbortSignal){return this.businessCall(peer=>peer.writeStream(id,index,bytes,sha256,signal));}
  readStream(id:string,index:number,signal?:AbortSignal){return this.businessCall(peer=>peer.readStream(id,index,signal));}
  refreshAccess(){return this.businessCall(peer=>peer.refreshAccess());}
  logout(){return this.businessCall(peer=>peer.logout());}
  dispose(){this.disposed=true;this.recoveryEligible=false;this.stop();this.closeRetired();this.publish({state:'idle',reason:''});this.listeners.clear();}
}
