// One in-memory resource per access scope and host capability. A view can go
// away mid-request without losing either the last sample or the pending read.
type Snapshot<T>={value?:T;error?:unknown;pending:boolean};
export class ReadinessSource<T>{
 private empty:Snapshot<T>={pending:false};
 private snapshot=this.empty;
 private listeners=new Set<()=>void>();
 private received=-Infinity;
 private flight?:Promise<T|undefined>;
 constructor(private valid:()=>boolean,private read:()=>Promise<T>,private unavailable?:T){}
 getSnapshot=()=>this.valid()?this.snapshot:this.empty;
 subscribe=(listener:()=>void)=>{this.listeners.add(listener);return()=>{this.listeners.delete(listener);};};
 private publish(next:Snapshot<T>){
  this.snapshot=next;
  for(const listener of this.listeners)listener();
 }
 // A probe started before a network loss can no longer verify the host.
 disconnect(){
  this.flight=undefined;
  this.received=-Infinity;
  this.publish({value:this.unavailable,pending:false});
 }
 // Fresh results survive reopening a view. Explicit refreshes ignore age.
 refresh(maxAge=0){
  if(!this.valid())return Promise.resolve(undefined);
  if(this.flight)return this.flight;
  if(Date.now()-this.received<maxAge)return Promise.resolve(this.snapshot.value);
  return this.request(this.read,false);
 }
 // A reconnect may follow an in-flight probe. No passive response should
 // replace that action's outcome, and repeated clicks must not issue two writes.
 run(action:()=>Promise<T>){
  if(!this.valid())return Promise.resolve(undefined);
  if(this.flight&&this.snapshot.pending)return this.flight;
  return this.request(action,true);
 }
 private request(load:()=>Promise<T>,pending:boolean){
  const prior=this.flight;
  const current=Promise.resolve(prior).catch(()=>{}).then(async()=>{
   if(!this.valid())return;
   try{
    const value=await load();
    if(!this.valid())return;
    if(current===this.flight){
     this.received=Date.now();
     this.publish({value,pending:false});
    }
    return value;
   }catch(error){
    if(!this.valid())return;
    if(current===this.flight){
     this.received=-Infinity;
     this.publish({value:this.unavailable??this.snapshot.value,error,pending:false});
    }
    throw error;
   }
  }).finally(()=>{if(this.flight===current)this.flight=undefined;});
  this.flight=current;
  if(pending)this.publish({value:this.snapshot.value,pending:true});
  return current;
 }
}
