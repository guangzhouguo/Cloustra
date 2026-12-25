import {watch,existsSync,type FSWatcher} from 'node:fs';
import {dirname,relative,sep} from 'node:path';

/** Observe configuration changes, including creation/replacement of missing
 * directories. No timers, filesystem polling or per-request reads. */
export function watchNativeConfiguration(paths:string[],changed:()=>void,health:(ready:boolean)=>void){
 let watchers:FSWatcher[]=[],closed=false,queued=false;
 const rebuild=()=>{
  if(closed)return;
  for(const watcher of watchers)watcher.close();watchers=[];
  let ready=true;
  const directories=new Map<string,Set<string>>();
  for(const path of paths){
   let directory=dirname(path);
   while(!existsSync(directory)&&dirname(directory)!==directory)directory=dirname(directory);
   const names=directories.get(directory)??new Set<string>();
   names.add(relative(directory,path).split(sep)[0]);directories.set(directory,names);
  }
  for(const [directory,names] of directories)try{
   const watcher=watch(directory,{persistent:false},(_event,name)=>{
    if(name&&!names.has(String(name)))return;
    changed();
    if(!queued){queued=true;queueMicrotask(()=>{queued=false;rebuild();});}
   });
   watcher.on('error',()=>{health(false);changed();watcher.close();});watchers.push(watcher);
  }catch{ready=false;}
  health(ready);
 };
 rebuild();
 return ()=>{closed=true;for(const watcher of watchers)watcher.close();watchers=[];};
}
