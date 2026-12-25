import {isMacDownloadsPath} from './mac-downloads.js';
import {randomUUID} from 'node:crypto';
import {stat} from 'node:fs/promises';
import {isAbsolute,resolve,basename,relative,sep} from 'node:path';
import {markFileDeliveries,readFileReferences,readFileReferenceScope,writeFileReferences,fileReferenceId,type FileReference as StoredReference} from './file-reference-store.js';
import type {FileOutputMessage} from '../adapters/codex.js';
import type {SessionDetail} from '../../shared/types.js';
import type {FileLibraryItem,FileLibraryPage} from '../../shared/file-library.js';
import {extractLibraryReferences} from '../../shared/artifact-references.js';
import {recordedPath,type UwDocuments} from './documents.js';
import {downloadProvenance} from './file-provenance.js';
const unavailable=()=>Object.assign(new Error('此文件已不在文件库中，请刷新后重试。'),{status:404});
const savedId=(thread:string,id:string)=>`saved:${thread}:${id}`;
type FileReference=Pick<FileLibraryItem,'name'|'kind'|'sourcePath'|'delivered'>;
type FileDetail={session:SessionDetail['session'];items:FileOutputMessage[]};
// Avoid even realpath() on protected folders while indexing chat history.
const referencePath=(absolute:string)=>isMacDownloadsPath(absolute)?absolute:recordedPath(absolute);
function transient(path:string,cwd:string):boolean{
  // A project itself can be in the system temp directory. Check its descendants
  // and keep scratch paths outside that project out of the main collection.
  const local=isAbsolute(cwd)?relative(cwd,path):path;
  const target=local.startsWith('..'+sep)?path:local;
  return /(?:^|[\\/])(?:\.cache|\.git|\.results|node_modules|__pycache__|tmp|temp|Caches|TemporaryItems)(?:[\\/]|$)/i.test(target)
    || /^(?:\.|~\$)|(?:~|\.(?:tmp|temp|swp|swo|part|crdownload))$/i.test(basename(path));
}
export class FileLibrary {
  constructor(private documents:UwDocuments,private readSession?:((id:string)=>Promise<SessionDetail>),private indexDirectory?:string,private registeredOnly=false,private provenance:(path:string)=>Promise<string[]>=downloadProvenance){}
  private async known(threadId:string){
    if(!this.indexDirectory)return {references:[] as StoredReference[],exists:false};
    if(!/^[0-9a-f-]{36}$/i.test(threadId))throw unavailable();
    return readFileReferences(this.indexDirectory,threadId);
  }
  private async remembered(threadId:string,current:FileReference[],initialize=false){
    const described=await this.describe(threadId,current);
    return this.indexDirectory?writeFileReferences(this.indexDirectory,threadId,described,initialize):{references:described,changed:false};
  }
  private async references(detail:FileDetail,extraPaths:string[]=[],deliveriesOnly=false):Promise<FileReference[]>{
    if(detail.session.provider!=='codex'||detail.session.archived)throw unavailable();
    const found=new Map<string,FileReference>();
    for(const item of [...detail.items].reverse()){
      if(item.role!=='assistant')continue;
      const answer=(!item.kind||item.kind==='agentMessage')&&item.assistantPhase!=='commentary'&&!item.asyncPrompt&&!item.asyncQuestions?.length&&item.readWarning!=='unreadable';
      if(deliveriesOnly&&!answer)continue;
      for(const reference of extractLibraryReferences(item.text.slice(0,131072))){
        if(!isAbsolute(reference.path)&&!isAbsolute(detail.session.cwd))continue;
        const absolute=resolve(detail.session.cwd,reference.path);
        const offered=answer&&reference.explicitOutput&&!transient(absolute,detail.session.cwd);
        if(deliveriesOnly&&!offered)continue;
        const path=await referencePath(absolute),delivered=offered&&!transient(path,detail.session.cwd);
        if(deliveriesOnly&&!delivered)continue;
        const file=found.get(path)??{name:reference.name,kind:reference.kind,sourcePath:path};
        if(delivered)file.delivered=true;
        found.set(path,file);
      }
    }
    for(const value of extraPaths){if(typeof value!=='string'||!value||value.length>8192||/[\x00-\x1f]/.test(value)||!isAbsolute(value)&&!isAbsolute(detail.session.cwd))continue;const path=await referencePath(resolve(detail.session.cwd,value));if(!found.has(path))found.set(path,{name:basename(path),kind:'file',sourcePath:path});}
    return [...found.values()];
  }
  async backfillDeliveries(detail:FileDetail):Promise<boolean>{
    if(!this.indexDirectory)return false;
    const links=await this.references(detail,[],true);
    return markFileDeliveries(this.indexDirectory,detail.session.id,links.map(file=>file.sourcePath));
  }
  async observe(detail:FileDetail,extraPaths:string[]=[],initialize=false):Promise<{changed:boolean;hasReferences:boolean}>{
    const current=await this.references(detail,extraPaths),result=await this.remembered(detail.session.id,current,initialize);return {changed:result.changed,hasReferences:current.length>0};
  }
  async enrichRegistered(threadId:string):Promise<boolean>{
    const known=await this.known(threadId),paths=new Set(known.references.map(file=>file.sourcePath)),missing:FileReference[]=known.references.filter(file=>file.apps===undefined);
    const owners=new Set([threadId]),[saved,admitted]=await Promise.all([this.documents.library(owners),this.documents.sessionSources(owners,{background:true})]);
    for(const file of [...saved.map(doc=>({sourcePath:doc.sourcePath,name:doc.name,kind:doc.originalKind??doc.kind})),...admitted.map(file=>({sourcePath:file.path,name:file.name,kind:'file' as const}))])if(!paths.has(file.sourcePath)){paths.add(file.sourcePath);missing.push(file);}
    if(!missing.length)return false;
    return (await this.remembered(threadId,missing)).changed;
  }
  private async describe(threadId:string,references:FileReference[]):Promise<FileLibraryItem[]>{
    const result:FileLibraryItem[]=new Array(references.length);let cursor=0;
    const cached=references.some(file=>isMacDownloadsPath(file.sourcePath))
      ?new Map((await this.known(threadId)).references.map(file=>[file.sourcePath,file])):undefined;
    await Promise.all(Array.from({length:Math.min(8,references.length)},async()=>{
      for(let i=cursor++;i<references.length;i=cursor++){
        const reference=references[i],path=reference.sourcePath;
        const base={...reference,id:fileReferenceId(threadId,path),origin:'agent' as const,threadId};
        if(isMacDownloadsPath(path)){
          // Keep the action selectable. Revalidate the exact file at activation.
          const previous=cached?.get(path);
          result[i]={...previous,...base,available:true,apps:previous?.apps??[]};
          continue;
        }
        const info=await stat(path).catch(()=>null),apps=info?.isFile()?await this.provenance(path).catch(()=>[]):[];
        result[i]={...base,available:!!info?.isFile(),apps,...(info?.isFile()?{size:info.size,updatedAt:info.mtime.toISOString()}:{})};
      }
    }));
    return result;
  }
  async registeredFiles(threads?:ReadonlySet<string>):Promise<FileLibraryItem[]>{
    if(!this.indexDirectory)return [];
    const records=readFileReferenceScope(this.indexDirectory,threads),owners=[...new Set(records.map(item=>item.threadId))],allowed=new Set<string>();let cursor=0;
    await Promise.all(Array.from({length:Math.min(8,owners.length)},async()=>{for(let i=cursor++;i<owners.length;i=cursor++)try{await this.documents.assertThreadAccess(owners[i]);allowed.add(owners[i]);}catch{/* Removed or revoked owners cannot expose their records. */}}));
    return records.filter(item=>allowed.has(item.threadId));
  }
  async registeredFile(id:string):Promise<FileLibraryItem|undefined>{
    if(!this.indexDirectory||!/^agent:[0-9a-f]{64}$/.test(id))return;
    const item=readFileReferenceScope(this.indexDirectory,undefined,id)[0];if(item)await this.documents.assertThreadAccess(item.threadId);return item;
  }
  /** Explicit actions recheck deferred files and reject a changed symlink target. */
  async selectedFile(id:string,threadId?:string){
    const item=this.registeredOnly||!threadId?await this.registeredFile(id):(await this.discovered(threadId)).find(file=>file.id===id);
    if(!item||!isMacDownloadsPath(item.sourcePath))return item;
    const actual=await this.documents.fileLocation(item.threadId,item.sourcePath);
    if(actual!==item.sourcePath)throw unavailable();
    return {...item,available:true};
  }
  async discovered(threadId:string):Promise<FileLibraryItem[]>{
    if(this.registeredOnly){await this.documents.assertThreadAccess(threadId);const known=await this.known(threadId);if(!known.exists)throw Object.assign(Error('旧文件正在补登记，请稍后刷新。'),{status:503});return known.references.map(reference=>({...reference,id:fileReferenceId(threadId,reference.sourcePath),origin:'agent' as const,threadId}));}
    if(!this.readSession)return [];
    const detail=await this.readSession(threadId);if(detail.session.id!==threadId)throw unavailable();
    const result=await this.remembered(threadId,await this.references(detail));return this.describe(threadId,result.references);
  }
  async list(threadId:string,query:string,offset:number):Promise<FileLibraryPage>{
    const [saved,discovery]=await Promise.all([this.documents.library(),this.discovered(threadId).then(items=>({items,available:!!this.readSession}),()=>({items:[] as FileLibraryItem[],available:false}))]);
    const discovered=discovery.items,discoveryAvailable=discovery.available;
    const currentPaths=new Set(saved.filter(doc=>doc.threadId===threadId).map(doc=>doc.sourcePath));
    const items:FileLibraryItem[]=[...saved.map(doc=>({id:savedId(doc.threadId,doc.id),name:doc.name,kind:doc.originalKind??doc.kind,
      origin:'saved' as const,threadId:doc.threadId,sourcePath:doc.sourcePath,available:true,updatedAt:doc.updatedAt})),
      ...discovered.filter(item=>!currentPaths.has(item.sourcePath))];
    const search=query.trim().toLocaleLowerCase();
    const matches=items.filter(item=>!search||item.name.toLocaleLowerCase().includes(search)).sort((a,b)=>(b.updatedAt??'').localeCompare(a.updatedAt??'')||a.id.localeCompare(b.id));
    return {items:matches.slice(offset,offset+60),total:matches.length,nextOffset:offset+60<matches.length?offset+60:null,discoveryAvailable};
  }
  async add(threadId:string,id:string,requestId?:string){
    const registered=/^session:([0-9a-f-]{36}):([0-9a-f-]{36})$/.exec(id);if(registered){if(registered[1]!==threadId){const source=(await this.documents.sessionSources(new Set([registered[1]]),{id:registered[2]})).find(file=>file.threadId===registered[1]&&file.id===registered[2]);if(!source||!source.available)throw unavailable();return this.documents.open(threadId,source.path,source.name,{convertToPages:false,requestId});}return this.documents.enroll(threadId,registered[2],requestId??randomUUID());}
    const saved=/^saved:([0-9a-f-]{36}):([0-9a-f-]{36})$/.exec(id);
    if(saved)return this.documents.addFromLibrary(threadId,saved[1],saved[2],requestId);
    const candidate=await this.selectedFile(id,threadId);
    if(!candidate)throw unavailable();
    if(!candidate.available)throw Object.assign(new Error('原文件不可读，请在主机确认后重试。'),{status:409});
    return this.documents.open(threadId,candidate.sourcePath,candidate.name,{convertToPages:false,requestId});
  }
}
