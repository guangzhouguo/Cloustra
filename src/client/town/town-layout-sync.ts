import {z} from 'zod';
import {applyTownLayoutPatch,diffTownLayout,emptyTownLayout,materializeTownLayout,townEntranceSchema,officeBoundsSchema,townLayoutSnapshotSchema,type TownLayout,type TownLayoutPatch,type TownLayoutSnapshot} from '../../shared/town-layout';
import {townBuildingIdSchema,townBuildingDefinitionSchema,townMapPointSchema} from '../../shared/town-buildings';
const id=z.string().uuid();
const patchSchema=z.object({hiddenBuildings:z.record(townEntranceSchema,z.boolean()).optional(),marketPosition:townMapPointSchema.nullable().optional(),windows:z.record(id,z.boolean()).optional(),positions:z.record(id,officeBoundsSchema.nullable()).optional(),assignments:z.record(id,townBuildingIdSchema.nullable()).optional(),buildings:z.record(townBuildingIdSchema,townBuildingDefinitionSchema.partial().nullable()).optional(),order:z.array(id).optional(),columns:z.union([z.literal(1),z.literal(2),z.literal(3)]).optional()}).strict();
export const townRecoverySchema=z.object({version:z.literal(1),legacy:z.boolean(),patches:z.array(patchSchema)}).strict();
type Recovery=z.infer<typeof townRecoverySchema>;
type Options={initial:TownLayout;legacy:boolean;recovery?:unknown;io:{acceptPush?():void;read(signal?:AbortSignal):Promise<TownLayoutSnapshot>;write(input:{revision:number;layout:TownLayout},signal?:AbortSignal):Promise<TownLayoutSnapshot>;project?(layout:TownLayout):TownLayout};onChange:()=>void};
export class TownLayoutSync {
 layout:TownLayout;
 loaded=false;
 private patches:TownLayoutPatch[]=[];
 private legacy:boolean;
 private migration:TownLayout;
 private inFlight:Promise<void>|null=null;
 private runningSignal?:AbortSignal;
 private latest?:TownLayoutSnapshot;
 needsRetry=false;
 constructor(private options:Options){
  this.layout=materializeTownLayout(options.initial);this.migration=this.layout;
  const saved=townRecoverySchema.safeParse(options.recovery);this.legacy=saved.success?saved.data.legacy:options.legacy;
  if(saved.success){
   this.patches=saved.data.patches;
   // Other tabs also write the shared layout. Restore this tab's edits before its first render.
   this.layout=this.patches.reduce(applyTownLayoutPatch,this.layout);
  }
 }
 get pending(){return this.patches.length>0;}
 get needsWrite(){return this.pending||this.legacy&&this.latest?.layout===null;}
 get recovery():Recovery{return {version:1,legacy:this.legacy,patches:this.patches};}
 change(update:(before:TownLayout)=>TownLayout){
  const next=materializeTownLayout(update(this.layout)),patch=diffTownLayout(this.layout,next);if(!Object.keys(patch).length)return;
  this.layout=next;this.patches.push(patch);this.options.onChange();
 }
 private newest(snapshot:TownLayoutSnapshot){
  if(!this.latest||snapshot.revision>=this.latest.revision)this.latest=snapshot;
  return this.latest;
 }
 private base(snapshot:TownLayoutSnapshot) {
  const projected=this.options.io.project?.(this.layout)??this.layout;
  const source=snapshot.layout??(this.legacy?this.migration:emptyTownLayout());
  return applyTownLayoutPatch(materializeTownLayout(source),diffTownLayout(projected,this.layout));
 }
 receive(value:unknown):boolean {
  const parsed=townLayoutSnapshotSchema.safeParse(value);
  if(!parsed.success)return false;
  this.options.io.acceptPush?.();
  if(this.latest&&parsed.data.revision<=this.latest.revision)return true;
  this.latest=parsed.data;
  this.loaded=true;
  if(parsed.data.layout)this.legacy=false;
  this.layout=this.patches.reduce(applyTownLayoutPatch,this.base(parsed.data));
  this.options.onChange();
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
   const firstRead=!this.loaded;
   const read=reuseSnapshot&&this.latest?this.latest:townLayoutSnapshotSchema.parse(await this.options.io.read(signal));
   signal?.throwIfAborted();
   let snapshot=this.newest(read);
   this.loaded=true;
   let attempts=0;
   while(true){
    const migrate=snapshot.layout===null&&this.legacy;
    const project=this.options.io.project??((layout:TownLayout)=>layout);
    // Unsupported fields stay local and remain recoverable instead of being acknowledged by an older host.
    const base=this.base(snapshot);
    const count=this.patches.length,next=this.patches.reduce(applyTownLayoutPatch,base);
    if(!count&&!migrate){
     const changed=firstRead||this.legacy||Object.keys(diffTownLayout(this.layout,next)).length>0;
     this.legacy=false;
     if(changed){this.layout=next;this.options.onChange();}
     return;
    }
    this.layout=next;this.options.onChange();
    const retained=diffTownLayout(project(next),next);
    if(!migrate&&this.options.io.project&&!Object.keys(diffTownLayout(project(base),project(next))).length){
     this.patches.splice(0,count,...(Object.keys(retained).length?[retained]:[]));this.options.onChange();return;
    }
    try{
     const result=townLayoutSnapshotSchema.parse(await this.options.io.write({revision:snapshot.revision,layout:next},signal));signal?.throwIfAborted();
     if(result.revision<=snapshot.revision||!result.layout)throw Error('主机返回的布局版本无效。');
     this.patches.splice(0,count,...(Object.keys(retained).length?[retained]:[]));this.legacy=false;snapshot=this.newest(result);
     this.layout=this.patches.reduce(applyTownLayoutPatch,this.base(snapshot));this.options.onChange();
     if(!this.patches.length)return;
    }catch(error){
     if((error as {status?:number})?.status!==409||++attempts>=4)throw error;
     const fresh=townLayoutSnapshotSchema.parse(await this.options.io.read(signal));signal?.throwIfAborted();
     snapshot=this.newest(fresh);
    }
   }
  }catch(error){
   // The local office is already usable. Keep all unacknowledged edits for the next sync.
   this.needsRetry=!signal?.aborted&&![400,401,403,404].includes((error as {status?:number})?.status??0);
  }
 }
}
