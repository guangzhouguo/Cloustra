import {watch,type FSWatcher} from 'node:fs';
import {stat} from 'node:fs/promises';
import {basename,dirname} from 'node:path';
import type {UwDocuments} from './documents.js';
import {isMacDownloadsPath} from './mac-downloads.js';

type Source={threadId:string;path:string};
type Options={documents:Pick<UwDocuments,'syncSources'>;enabled:()=>boolean;onChange:(threadId:string)=>void;intervalMs?:number;registryMs?:number};
const sourceKey=({threadId,path}:Source)=>JSON.stringify([threadId,path]);
const accessDenied=(error:unknown)=>['EPERM','EACCES'].includes((error as NodeJS.ErrnoException)?.code??'');

/** Watch parents so editors can replace a file by renaming over it. No file contents cross this boundary. */
export function watchDocumentSources(options:Options){
  let stopped=false,timer:ReturnType<typeof setTimeout>|undefined,refreshNeeded=true,nextSweep=0;
  let sources:Source[]|undefined;
  const stamps=new Map<string,string>(),dirty=new Set<string>();
  const folders=new Map<string,Map<string,string>>(),watchers=new Map<string,FSWatcher>();
  // Refreshes, reconnects and periodic sweeps are not new permission grants.
  // Forget a denial once the source is unregistered or this observer is recreated.
  const deniedFolders=new Set<string>(),deniedFiles=new Set<string>();
  const refresh=()=>{refreshNeeded=true;};
  const close=(folder:string)=>{watchers.get(folder)?.close();watchers.delete(folder);};
  function arm(folder:string){
    const files=folders.get(folder)!;
    for(const path of files.values())dirty.add(path);
    // If the directory was removed, watch its nearest existing parent for recreation.
    let root=folder,missingChild='';
    for(;;){
      const entry=basename(root);
      try{
        const watcher=watch(root,{persistent:false},(event,name)=>{
          const current=folders.get(folder);
          if(!current||watchers.get(folder)!==watcher)return;
          if(root!==folder){
            if(name===null||name.normalize()===missingChild){
              close(folder);
              if(basename(dirname(folder))==='.membership')refresh();
            }
            return;
          }
          if(name===null){for(const path of current.values())dirty.add(path);return;}
          const path=current.get(name.normalize());
          if(path){
            dirty.add(path);
            if(name==='manifest.json'||basename(dirname(folder))==='.membership')refresh();
          }else if(event==='rename'&&name===entry)close(folder);
        });
        watchers.set(folder,watcher);
        watcher.on('error',error=>{
          if(watchers.get(folder)!==watcher)return;
          if(accessDenied(error))deniedFolders.add(folder);
          close(folder);
        });
        return;
      }catch(error){
        if(accessDenied(error)){deniedFolders.add(folder);return;}
        if((error as NodeJS.ErrnoException).code!=='ENOENT'||dirname(root)===root)return;
        missingChild=entry.normalize();
        root=dirname(root);
      }
    }
  }
  async function inventory(threads:Set<string>){
    refreshNeeded=false;
    // Even watching a parent can prompt on macOS. Track private manifests and
    // results as usual, leaving Downloads originals to explicit file actions.
    const next=(await options.documents.syncSources()).filter(source=>!isMacDownloadsPath(source.path));
    if(stopped)return;
    if(sources){
      const previousKeys=new Set(sources.map(sourceKey)),nextKeys=new Set(next.map(sourceKey));
      for(const source of next)if(!previousKeys.has(sourceKey(source)))threads.add(source.threadId);
      for(const source of sources)if(!nextKeys.has(sourceKey(source)))threads.add(source.threadId);
    }
    sources=next;
    const sweep=Date.now()>=nextSweep;
    if(sweep)nextSweep=Date.now()+(options.registryMs??60000);
    folders.clear();
    const valid=new Set(next.map(source=>source.path));
    for(const path of valid){
      const folder=dirname(path);
      if(!folders.has(folder))folders.set(folder,new Map());
      folders.get(folder)!.set(basename(path).normalize(),path);
      if(sweep||!stamps.has(path))dirty.add(path);
    }
    for(const folder of watchers.keys())if(!folders.has(folder))close(folder);
    for(const folder of deniedFolders)if(!folders.has(folder))deniedFolders.delete(folder);
    for(const path of deniedFiles)if(!valid.has(path))deniedFiles.delete(path);
    for(const path of dirty)if(!valid.has(path))dirty.delete(path);
    for(const path of stamps.keys())if(!valid.has(path)){stamps.delete(path);dirty.delete(path);}
  }
  const tick=async()=>{
    try{
      if(stopped)return;
      if(!options.enabled()){
        for(const folder of watchers.keys())close(folder);
        refresh();return;
      }
      const threads=new Set<string>();
      if(refreshNeeded||Date.now()>=nextSweep)await inventory(threads);
      if(stopped)return;
      for(const folder of folders.keys())if(!watchers.has(folder)&&!deniedFolders.has(folder))arm(folder);
      // Clear before awaiting stat so changes during a read survive to the next batch.
      const changed=new Set<string>(),paths=[...dirty];dirty.clear();
      for(let offset=0;offset<paths.length&&!stopped;offset+=16)await Promise.all(paths.slice(offset,offset+16).map(async path=>{
        if(deniedFolders.has(dirname(path))||deniedFiles.has(path))return;
        let value:string;
        try{const s=await stat(path);value=[s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs].join(':');}
        catch(error){if(accessDenied(error)){deniedFiles.add(path);return;}value='missing';}
        const before=stamps.get(path);stamps.set(path,value);if(before!==undefined&&before!==value)changed.add(path);
      }));
      if(changed.size)for(const source of sources??[])if(changed.has(source.path))threads.add(source.threadId);
      if(!stopped)for(const thread of threads)options.onChange(thread);
    }catch{refresh();}
    finally{if(!stopped){timer=setTimeout(tick,options.intervalMs??1000);timer.unref?.();}}
  };
  void tick();
  return Object.assign(()=>{stopped=true;clearTimeout(timer);for(const folder of watchers.keys())close(folder);},{refresh});
}
