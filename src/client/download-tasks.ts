import {captureAccessCheck,directSelected,errorText,getAccessSignal} from './api';
import {matchRemoteCall,remoteContract} from '../shared/remote/registry';
import {readRemoteFile} from './remote-transport';
import {saveRemoteFile} from './direct-download';
import {computerBasePath} from './computer-scope';
export interface DownloadTask {id:number;scope:string;path:string;name:string;owner:string;state:'running'|'complete'|'cancelled'|'failed';received:number;total:number;error:string}
/** The application owns the transfer. Views only subscribe; unmount never cancels. */
class DownloadTasks {
 private rows:readonly DownloadTask[]=[];private listeners=new Set<()=>void>();private sequence=0;
 private handles=new Map<number,{controller:AbortController;access:AbortSignal;revoke:()=>void}>();
 snapshot=()=>this.rows;
 subscribe=(listener:()=>void)=>{this.listeners.add(listener);return()=>{this.listeners.delete(listener);};};
 private publish(){for(const listener of this.listeners)listener();}
 private update(id:number,value:Partial<DownloadTask>){this.rows=this.rows.map(row=>row.id===id?{...row,...value}:row);this.publish();}
 dismiss(id:number){if(this.rows.find(row=>row.id===id)?.state==='running')return;this.remove(id);}
 private remove(id:number){const handle=this.handles.get(id);handle?.access.removeEventListener('abort',handle.revoke);this.handles.delete(id);this.rows=this.rows.filter(row=>row.id!==id);this.publish();}
 cancel(id:number){this.handles.get(id)?.controller.abort(new DOMException('下载已取消。','AbortError'));}
 start(path:string,name?:string){
  const scope=computerBasePath(),pending=this.rows.find(row=>row.scope===scope&&row.path===path&&row.state==='running');if(pending)return pending.id;
  const id=++this.sequence,controller=new AbortController(),access=getAccessSignal(),signal=AbortSignal.any([controller.signal,access]),check=captureAccessCheck(signal);
  const revoke=()=>{controller.abort();this.remove(id);};this.handles.set(id,{controller,access,revoke});access.addEventListener('abort',revoke,{once:true});
  this.rows=[...this.rows,{id,scope,path,name:name||'原文件',owner:directSelected()?'直连':'云端',state:'running',received:0,total:0,error:''}];this.publish();
  void(async()=>{let file:Awaited<ReturnType<typeof readRemoteFile>>|undefined,lastProgress=0;
   try{check();const call=matchRemoteCall('GET',path);if(!call||remoteContract(call.operation)?.responseKind!=='file')throw Error('文件地址无效。');
    file=await readRemoteFile(call,{signal,retainDownload:true,onProgress:(received,total)=>{const now=Date.now();if(!signal.aborted&&(received===total||now-lastProgress>=100)){lastProgress=now;this.update(id,{received,total});}}});check();
    this.update(id,{name:name||file.name,total:file.size});await saveRemoteFile({...file,name:name||file.name},signal);check();this.update(id,{state:'complete',received:file.size});
   }catch(error){this.update(id,{state:signal.aborted?'cancelled':'failed',error:signal.aborted?'':errorText(error)});}
   finally{void file?.cancel().catch(()=>{});for(const row of this.rows.filter(row=>row.state!=='running').slice(0,-20))this.remove(row.id);}
  })();return id;
 }
}
export const downloadTasks=new DownloadTasks();
