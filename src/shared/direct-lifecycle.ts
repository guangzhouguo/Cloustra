/** Setup ceilings only. Grant, lease, heartbeat and business request deadlines stay independent. */
export const DIRECT_SETUP_LIMITS={capabilities:8000,signaling:12000,channels:20000,proof:12000,overall:45000,host:40000} as const;

/** A duplicate or intermediate state never restarts this deadline. */
export const DIRECT_DISCONNECT_GRACE_MS=3000;
export class DirectDisconnectGrace {
 private timer?:ReturnType<typeof setTimeout>;
 private deadline?:number;
 constructor(private expired:()=>void,private availability?:(available:boolean)=>void,private now:()=>number=Date.now){}
 get suspended(){return this.deadline!==undefined;}
 update(state:string){
  if(this.deadline!==undefined&&this.now()>=this.deadline){this.expired();return;}
  if(state==='disconnected'&&this.deadline===undefined){
   this.deadline=this.now()+DIRECT_DISCONNECT_GRACE_MS;
   this.timer=setTimeout(()=>this.expired(),DIRECT_DISCONNECT_GRACE_MS);this.timer.unref?.();this.availability?.(false);
  }else if(state==='connected'&&this.deadline!==undefined){this.close();this.availability?.(true);}
 }
 close(){clearTimeout(this.timer);this.timer=undefined;this.deadline=undefined;}
}
