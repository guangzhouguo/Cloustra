import type {HostFilePage} from '../shared/host-files';
import {libraryName, type LibraryPage} from '../shared/host-library';
import type {SearchHit} from '../shared/unified-search';
import {apiGet, captureAccessCheck, isLocalContentAccess} from './api';

export type Folder={id:string;name:string};
const nameKey=(name:string)=>name.normalize('NFC').toLocaleLowerCase('en-US');

function localCheck(signal:AbortSignal) {
  const check=captureAccessCheck(signal);
  return ()=>{
    check();
    if(!isLocalContentAccess()) throw Error('请在本机管家会话中查看收录预览。');
  };
}

export async function checkCollectionSource(hit:SearchHit,signal:AbortSignal) {
  const check=localCheck(signal);
  check();
  const slash=hit.path.lastIndexOf('/'),name=hit.path.slice(slash+1);
  if(hit.kind!=='file'||!hit.path.startsWith('/')||slash<0||hit.path.includes('\0')||!libraryName.safeParse(name).success)
    throw Error('此候选没有可收录的普通主机文件名。');
  let offset:number|null=0;
  do {
    check();
    const query=new URLSearchParams({path:hit.path.slice(0,slash)||'/',search:name,offset:String(offset)});
    const page:HostFilePage=await apiGet('/api/host/files?'+query,signal);
    check();
    const file=page.items.find(entry=>entry.path===hit.path&&!entry.directory);
    if(file){
      const modified=Date.parse(file.modifiedAt);
      if(!Number.isFinite(modified)||!Number.isFinite(hit.mtime)||Math.abs(modified-hit.mtime*1000)>=1)
        throw Error('候选文件的修改时间已变化，请重新查找后选择。');
      if(file.size===null||file.size>4*1024**3) throw Error('文件库支持收录不超过 4 GiB 的普通文件。');
      return name.trim().normalize('NFC');
    }
    offset=page.nextOffset;
  } while(offset!==null);
  throw Error('当前候选在主机普通文件目录中不可用，请重新查找后选择。');
}

export interface CollectionFolder {breadcrumbs:Folder[];folders:Folder[];conflict:boolean}
export async function readCollectionFolder(parentId:string|undefined,sourceName:string,signal:AbortSignal):Promise<CollectionFolder>{
  const check=localCheck(signal);
  const folders:Folder[]=[];
  let offset:number|null=0,conflict=false,breadcrumbs:Folder[]=[];
  do {
    check();
    const query=new URLSearchParams({view:'files',offset:String(offset)});
    if(parentId) query.set('parentId',parentId);
    const page:LibraryPage=await apiGet('/api/files?'+query,signal);
    check();
    if(offset===0) breadcrumbs=page.breadcrumbs;
    for(const item of page.items){
      if(item.trashedAt || item.parentId!==(parentId??null)) continue;
      if(nameKey(item.name)===nameKey(sourceName)) conflict=true;
      if(item.kind==='folder') folders.push({id:item.id,name:item.name});
    }
    offset=page.nextOffset;
  } while(offset!==null);
  return {folders,breadcrumbs,conflict};
}

export async function findCollectionFolder(destination:string,sourceName:string,signal:AbortSignal){
  let current=await readCollectionFolder(undefined,sourceName,signal);
  const parts=destination.trim().split('/').map(part=>part.trim()).filter(Boolean);
  if(parts[0]==='主机文件库') parts.shift();
  for(const part of parts){
    const matches=current.folders.filter(folder=>nameKey(folder.name)===nameKey(part));
    if(matches.length!==1) return {current,unresolved:true};
    current=await readCollectionFolder(matches[0].id,sourceName,signal);
  }
  return {current,unresolved:false};
}
