import {z} from 'zod';
import {roomPositionSchema,roomLayoutSnapshotSchema,type RoomLayout,type RoomAnchors,type RoomLayoutSnapshot} from '../../shared/town-room-layout';
const patchSchema=z.record(z.string().uuid(),roomPositionSchema.nullable());
type Patch=z.infer<typeof patchSchema>;
const apply=(base:RoomLayout,patch:Patch)=>{const next={...base};for(const [id,value] of Object.entries(patch)){if(value)next[id]=value;else delete next[id];}return next;};
const diff=(before:RoomLayout,after:RoomLayout):Patch=>Object.fromEntries([...new Set([...Object.keys(before),...Object.keys(after)])].filter(id=>JSON.stringify(before[id])!==JSON.stringify(after[id])).map(id=>[id,after[id]??null]));
type Options={initial?:RoomLayout;anchors?:RoomAnchors;recovery?:unknown;io:{acceptPush?():void;read(signal?:AbortSignal):Promise<RoomLayoutSnapshot>;write(value:RoomLayoutSnapshot,signal?:AbortSignal):Promise<RoomLayoutSnapshot>;project?(layout:RoomLayout):RoomLayout;projectAnchors?(anchors:RoomAnchors):RoomAnchors};onChange:()=>void};
/** A separate wire contract keeps older office clients fully compatible. */
export class TownRoomSync {
 layout:RoomLayout;anchors:RoomAnchors={};loaded=false;private patch:Patch={};private inFlight:Promise<void>|null=null;
 private latest?:RoomLayoutSnapshot;
 private runningSignal?:AbortSignal;
 needsRetry=false;
 constructor(private options:Options){this.anchors=options.anchors??{};const saved=patchSchema.safeParse(options.recovery);this.patch=saved.success?saved.data:{};this.layout=apply(options.initial??{},this.patch);}
 get pending(){return Object.keys(this.patch).length>0;}
 get needsWrite(){return this.pending;}
 get recovery(){return this.patch;}
 change(update:(layout:RoomLayout)=>RoomLayout){const next=update(this.layout);for(const id of new Set([...Object.keys(next),...Object.keys(this.layout)]))if(JSON.stringify(next[id])!==JSON.stringify(this.layout[id]))this.patch[id]=next[id]??null;this.layout=next;this.options.onChange();}
 private newest(snapshot:RoomLayoutSnapshot){
  if(!this.latest||snapshot.revision>=this.latest.revision)this.latest=snapshot;
  return this.latest;
 }
 private display(snapshot:RoomLayoutSnapshot){
  const projected=this.options.io.project?.(this.layout)??this.layout;
  const visibleAnchors=this.options.io.projectAnchors?.(this.anchors)??this.anchors;
  const localAnchors=Object.fromEntries(Object.entries(this.anchors).filter(([id])=>!Object.hasOwn(visibleAnchors,id)));
  this.anchors={...snapshot.anchors,...localAnchors};
  this.layout=apply(apply(snapshot.layout,diff(projected,this.layout)),this.patch);
  this.options.onChange();
 }
 receive(value:unknown):boolean {
  const parsed=roomLayoutSnapshotSchema.safeParse(value);
  if(!parsed.success)return false;
  this.options.io.acceptPush?.();
  if(this.latest&&parsed.data.revision<=this.latest.revision)return true;
  this.latest=parsed.data;
  this.loaded=true;
  this.display(parsed.data);
  return true;
 }
 sync(signal?:AbortSignal,reuseSnapshot=false):Promise<void>{
  if(this.inFlight&&this.runningSignal?.aborted){
   return this.inFlight.then(()=>{if(!signal?.aborted)return this.sync(signal,reuseSnapshot);});
  }
  if(this.inFlight)return this.inFlight;
  this.runningSignal=signal;
  this.inFlight=this.run(signal,reuseSnapshot).finally(()=>{this.inFlight=null;});return this.inFlight;
 }
 private async run(signal:AbortSignal|undefined,reuseSnapshot:boolean){
  this.needsRetry=false;
  try{
   const read=reuseSnapshot&&this.latest?this.latest:roomLayoutSnapshotSchema.parse(await this.options.io.read(signal));
   signal?.throwIfAborted();
   let snapshot=this.newest(read);
   this.loaded=true;
   for(let attempt=0;attempt<4;attempt++){
    const project=this.options.io.project??((layout:RoomLayout)=>layout);
    this.display(snapshot);if(!this.pending)return;
    const sent={...this.patch};
    const retained=diff(project(this.layout),this.layout);
    if(this.options.io.project&&!Object.keys(diff(project(snapshot.layout),project(this.layout))).length){this.patch=retained;this.options.onChange();return;}
    try{
     const result=roomLayoutSnapshotSchema.parse(await this.options.io.write({revision:snapshot.revision,layout:this.layout},signal));signal?.throwIfAborted();
     if(result.revision<=snapshot.revision)throw Error('invalid revision');
     for(const [id,value] of Object.entries(sent))if(this.patch[id]===value)delete this.patch[id];
     this.patch={...retained,...this.patch};
     snapshot=this.newest(result);this.display(snapshot);if(!this.pending)return;
    }catch(error){
     if((error as {status?:number}).status!==409)throw error;
     const fresh=roomLayoutSnapshotSchema.parse(await this.options.io.read(signal));signal?.throwIfAborted();
     snapshot=this.newest(fresh);
    }
   }
   // Further conflicts are retried on the next scheduled sync.
   this.needsRetry=true;
  }catch(error){
   // Keep the last room positions and pending moves until the next sync.
   this.needsRetry=!signal?.aborted&&![400,401,403,404].includes((error as {status?:number})?.status??0);
  }
 }
}
