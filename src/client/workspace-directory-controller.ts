import {needsNativeRunState,type AppWorkspaceDirectory,type AppWorkspaceSession,type StoredWorkspaceProject} from '../shared/agent-workspace';
import {applyWorkspaceDirectoryUpdate,type WorkspaceDirectoryUpdate} from '../shared/workspace-directory-live';
import {validateWorkspaceDirectory,visibleWorkspaceDirectory} from './app-workspace-client';
import {createSyncScheduler} from './session-sync';

export interface WorkspaceDirectoryState {directory:AppWorkspaceDirectory|null;loading:boolean;error:unknown;live:boolean}
export const sessionTitleKey=(session:AppWorkspaceSession)=>session.nativeThreadId??'workspace:'+session.id;
export interface WorkspaceRename {id:number;nativeId:string;version:number;title:string}
const nativeRunning=(row:AppWorkspaceSession)=>row.nativeRunState==='active'&&needsNativeRunState(row);
// A cursor can be resumed, but a previous connection's observation of a live
// process cannot. Keep the unmodified baseline for applying deltas.
function unconfirmed(directory:AppWorkspaceDirectory|null){
 if(!directory?.sessions.some(nativeRunning))return directory;
 return {...directory,sessions:directory.sessions.map(row=>nativeRunning(row)?{...row,nativeRunState:'unknown' as const}:row)};
}
interface Options {
 initial?:AppWorkspaceDirectory|null;
 read:(signal:AbortSignal)=>Promise<AppWorkspaceDirectory>;
 save:(directory:AppWorkspaceDirectory,authoritative:AppWorkspaceDirectory)=>void;
 check:()=>void;
 watch:(cursor:string,update:(value:unknown)=>void,lost:()=>void)=>(()=>void)|undefined;
 onReady:(callback:()=>void)=>()=>void;
 onLegacy:(callback:()=>void,hasDirectoryEvents:()=>boolean)=>()=>void;
}
/** One authorization scope owns its baseline, in-flight HTTP read and live cursor. */
export class WorkspaceDirectoryController {
 private base:AppWorkspaceDirectory|null;
 private state:WorkspaceDirectoryState;
 private readonly listeners=new Set<(value:WorkspaceDirectoryState)=>void>();
 private scheduler:ReturnType<typeof createSyncScheduler>|undefined;
 private stopLive:(()=>void)|undefined;
 private stopReady:(()=>void)|undefined;
 private stopLegacy:(()=>void)|undefined;
 private generation=0;
 private watchGeneration=0;
 private disposed=false;
 private dirty=true;
 private forceRead=false;
 private confirmed=false;
 private activityTimer?:ReturnType<typeof setTimeout>;
 private sequence=0;
 private titles=new Map<string,{token:WorkspaceRename;title:string}>();
 private titleVersions=new Map<string,number>();
 private projects=new Map<string,StoredWorkspaceProject>();
 private sessions=new Map<string,AppWorkspaceSession>();
 private removed=new Set<string>();
 constructor(private readonly options:Options){
  this.base=options.initial?.page?.nextCursor?null:options.initial??null;
  this.state={directory:unconfirmed(this.base&&visibleWorkspaceDirectory(this.base)),loading:false,error:null,live:false};
 }
 get snapshot(){return this.state;}
 get closed(){return this.disposed;}
 private valid(){try{this.options.check();return !this.disposed;}catch{this.dispose();return false;}}
 private publish(){
  if(!this.valid())return;
  let directory=this.dirty?this.base:this.state.directory;
  if(this.dirty&&directory){
   const projects=new Map(directory.projects.map(item=>[item.id,item]));for(const item of this.projects.values())projects.set(item.id,item);
   const sessions=new Map(directory.sessions.map(item=>[item.id,item]));for(const item of this.sessions.values())sessions.set(item.id,item);
   for(const id of this.removed)sessions.delete(id);
   directory={...directory,projects:[...projects.values()],sessions:[...sessions.values()].map(item=>{
    const title=this.titles.get(sessionTitleKey(item))?.title;
    return typeof title==='string'?{...item,title,summary:item.summary?{...item.summary,title}:null}:item;
   })};
   if(!this.confirmed)directory=unconfirmed(directory)!;
   directory=visibleWorkspaceDirectory(directory);
   this.options.save(directory,this.base!);this.dirty=false;
  }
  this.state={...this.state,directory};for(const listener of this.listeners)listener(this.state);
 }
 private accept(next:AppWorkspaceDirectory){
  const previous=new Map(this.base?.sessions.map(item=>[item.id,item]));
  for(const item of next.sessions){
   const before=previous.get(item.id);
   const key=sessionTitleKey(item);
   if(before&&sessionTitleKey(before)!==key)this.titles.delete(sessionTitleKey(before));
   if(before?.title!==item.title){this.titleVersions.set(key,(this.titleVersions.get(key)??0)+1);this.titles.delete(key);}
   this.sessions.delete(item.id);previous.delete(item.id);
  }
  for(const item of previous.values()){this.titles.delete(sessionTitleKey(item));this.removed.delete(item.id);}
  for(const item of next.projects)this.projects.delete(item.id);
  this.base=next;this.confirmed=true;this.dirty=true;this.state={...this.state,loading:false,error:null};this.publish();
  this.checkActivityLater();
 }
 private checkActivityLater(){
  clearTimeout(this.activityTimer);
  if(!this.scheduler||!this.base?.sessions.some(nativeRunning))return;
  // A terminal event may be missed even on an open socket. Renew only the
  // directory watch, asking the host for changes since the last cursor.
  this.activityTimer=setTimeout(()=>{
   if(!this.valid()||this.state.loading)return;
   if(this.state.live){this.disconnectLive();if(this.connectLive())return;}
   this.refresh();
  },30000);
 }
 private suspendActivity(){
  this.confirmed=false;
  this.state={...this.state,directory:unconfirmed(this.state.directory)};
 }
 private resume(){
  if(!this.valid()||this.state.loading||this.state.live)return;
  const recheck=!this.confirmed&&this.base?.sessions.some(nativeRunning);
  if(recheck||!this.connectLive())this.scheduler?.trigger(true);
 }
 subscribe(listener:(value:WorkspaceDirectoryState)=>void){
  if(!this.valid()){listener(this.state);return()=>{};}
  this.listeners.add(listener);
  if(!this.scheduler)this.start();
  listener(this.state);
  return()=>{this.listeners.delete(listener);if(!this.listeners.size)this.stop();};
 }
 private start(){
  this.scheduler=createSyncScheduler({intervalMs:null,run:async signal=>{
   const generation=this.generation;
   if(!this.valid()||this.state.live&&!this.forceRead)return;
   this.forceRead=false;
   this.disconnectLive();this.state={...this.state,loading:true};this.publish();
   try{
    const next=validateWorkspaceDirectory(await this.options.read(signal));
    if(signal.aborted||generation!==this.generation||!this.valid())return;
    this.accept(next);this.connectLive();
   }catch(error){if(!signal.aborted&&generation===this.generation&&this.valid()){
    this.suspendActivity();this.state={...this.state,loading:false,error};this.publish();this.checkActivityLater();
   }}
  }});
  this.stopLegacy=this.options.onLegacy(()=>{if(!this.state.live)this.scheduler?.trigger();},()=>this.base?.capabilities?.directoryEvents===true);
  this.stopReady=this.options.onReady(()=>this.resume());
  this.resume();
 }
 private disconnectLive(){this.watchGeneration++;this.stopLive?.();this.stopLive=undefined;this.state={...this.state,live:false};}
 private connectLive(){
  if(this.stopLive)return true;
  if(!this.scheduler||!this.base?.liveCursor||!this.valid())return false;
  const generation=++this.watchGeneration;
  const stop=this.options.watch(this.base.liveCursor,value=>{
   if(generation!==this.watchGeneration||!this.valid()||!this.base)return;
   let next:AppWorkspaceDirectory|null=null;
   try{next=applyWorkspaceDirectoryUpdate(this.base,value as WorkspaceDirectoryUpdate);if(next)validateWorkspaceDirectory(next);}catch{next=null;}
   if(!next){this.disconnectLive();this.scheduler?.trigger();return;}
   this.accept(next);
  },()=>{
   if(generation!==this.watchGeneration||!this.valid())return;
   this.disconnectLive();this.suspendActivity();this.publish();this.checkActivityLater();
   // Retain the cursor for ready/reconnect; legacy notifications and explicit
   // foreground refresh remain available while the live channel is absent.
  });
  if(!stop)return false;
  this.stopLive=stop;this.state={...this.state,live:true};this.publish();return true;
 }
 refresh(){if(this.valid()){this.forceRead=true;this.scheduler?.trigger(true);}}
 foreground(){if(!this.state.live)this.refresh();}
 private stop(){
  clearTimeout(this.activityTimer);this.suspendActivity();
  this.generation++;this.scheduler?.stop();this.scheduler=undefined;this.disconnectLive();
  this.stopReady?.();this.stopReady=undefined;this.stopLegacy?.();this.stopLegacy=undefined;
  this.state={...this.state,loading:false};
 }
 dispose(){if(this.disposed)return;this.disposed=true;this.stop();this.base=null;this.titles.clear();this.projects.clear();this.sessions.clear();this.removed.clear();this.state={directory:null,loading:false,error:null,live:false};for(const listener of this.listeners)listener(this.state);this.listeners.clear();}
 // A lazy phone detail can mount after the directory has already advanced.
 // Its navigation payload is only a fallback for a missing session.
 forNavigation(session:AppWorkspaceSession){
  const current=this.state.directory?.sessions.find(row=>row.id===session.id);
  if(current)return current;
  this.acceptCreated({session});
  return session;
 }
 acceptCreated({project,session}:{project?:StoredWorkspaceProject;session?:AppWorkspaceSession}){
  if(!this.valid())return;
  this.base??={projects:[],sessions:[],observedAt:'',sync:{available:true,note:''}};
  if(project)this.projects.set(project.id,project);if(session){this.sessions.set(session.id,session);this.removed.delete(session.id);}this.dirty=true;this.publish();
 }
 beginRename(nativeId:string,title:string):WorkspaceRename|null{
  if(!this.valid()||!this.state.directory?.sessions.some(item=>sessionTitleKey(item)===nativeId))return null;
  const token={id:++this.sequence,nativeId,version:this.titleVersions.get(nativeId)??0,title};this.titles.set(nativeId,{token,title});this.dirty=true;this.publish();return token;
 }
 finishRename(token:WorkspaceRename|null,title?:string):string|undefined{
  if(!token||!this.valid())return title;
  const pending=this.titles.get(token.nativeId);
  if(pending?.token.id===token.id){
   if(title!==undefined&&token.version===(this.titleVersions.get(token.nativeId)??0))this.titles.set(token.nativeId,{token,title});
   else this.titles.delete(token.nativeId);
   this.dirty=true;this.publish();
  }
  return this.state.directory?.sessions.find(item=>sessionTitleKey(item)===token.nativeId)?.title??title;
 }
 renameNative(nativeId:string,title:string){if(this.state.directory?.sessions.find(item=>item.nativeThreadId===nativeId)?.title===title)return;this.finishRename(this.beginRename(nativeId,title),title);}
 removeNative(nativeId:string){if(!this.valid())return;for(const item of this.state.directory?.sessions??[])if(item.nativeThreadId===nativeId)this.removed.add(item.id);this.titles.delete(nativeId);this.dirty=true;this.publish();}
}
