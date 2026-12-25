import type {WorkspaceStore} from './agent-workspace.js';
import type {SessionDialogueSource} from './session-dialogue.js';
import type {SessionDialogueSnapshot} from '../shared/session-dialogue.js';
import {UNGROUPED_PROJECT_ID} from '../shared/agent-workspace.js';
import {type MemoryChannel} from './session-memory.js';
import {memoryEntries,memoryEvidenceKey,renderLayeredMemoryContext,selectLayeredMemory,resolveMemoryRelations,type MemoryContextRenderer,type MemoryLayer} from './session-memory-layers.js';
import type {SessionMemoryStore} from './session-memory-store.js';

/** Project recall uses only indexed main dialogue, never discovers new sessions,
 * attachments, tool output or workflow artifacts. Membership is host-owned. */
export class SessionMemoryHost {
 constructor(private options:{workspace:WorkspaceStore;source:SessionDialogueSource;store:SessionMemoryStore}){}
 async collect(snapshot:SessionDialogueSnapshot,channel:MemoryChannel,projectWide=false){
  const {workspace,source,store}=this.options,session=workspace.displaySession(snapshot.sessionId);
  if(!session||session.id!==snapshot.sessionId||session.archived)throw Error('记忆来源会话不可用。');
  const directory=workspace.directory();
  const identity={projectId:session.projectId===UNGROUPED_PROJECT_ID?null:session.projectId,projectName:directory.projects.find(p=>p.id===session.projectId)?.name,
   binding:channel==='main'?`${session.agent}:${session.nativeThreadId??''}`:'discussion'};
  const own=store.updateEvidence(snapshot,identity,channel),entries=memoryEntries(own),proofs=own.chronology?[own.chronology]:[],collected=[session];
  let indexedPeers=0,unverifiedCorrectionPeers=0;
  const peers=projectWide&&channel==='main'&&identity.projectId?directory.sessions.filter(s=>!s.archived&&s.id!==session.id&&s.projectId===session.projectId):[];
  if(peers.length){
   const indexed=peers.flatMap(peer=>{
    const saved=store.readEvidence(peer.id,'main');
    if(!saved||saved.identity.projectId!==session.projectId||saved.identity.binding!==`${peer.agent}:${peer.nativeThreadId??''}`)return [];
    const keys=saved.layers.constraints.filter(e=>e.scope.level==='project'&&e.relation&&e.relation.kind!=='supplement').map(memoryEvidenceKey);
    return [{peer,saved,keys}];
   });
   // Spend the bounded refresh budget on distinct original corrections first.
   // Fill spare slots with aliases for verification fallback and new evidence.
   const refresh=new Set<string>(),covered=new Set<string>();
   for(const {peer,keys} of indexed){
    if(refresh.size===4)break;
    if(keys.some(key=>!covered.has(key))){refresh.add(peer.id);keys.forEach(key=>covered.add(key));}
   }
   for(const {peer,keys} of indexed){if(refresh.size===4)break;if(keys.length)refresh.add(peer.id);}
   // Keep collection order unchanged; membership is validated after all awaits.
   for(const record of indexed){
    const {peer}=record,correction=record.keys.length>0;let saved=record.saved;
    let current:SessionDialogueSnapshot|null,confirmed=false;
    try{
     // Only already-indexed corrections can invalidate another session's rule.
     // Refresh their source first; bound work and leave the rest unresolved.
     if(refresh.has(peer.id)){current=await source.sync(peer.id);confirmed=current.complete;}
     else current=await source.read(peer.id);
    }catch{current=await source.read(peer.id).catch(()=>null);}
    if(!current||current.sessionId!==peer.id){if(correction)unverifiedCorrectionPeers++;continue;}
    const livePeer=workspace.displaySession(peer.id);
    if(!livePeer||livePeer.id!==peer.id||livePeer.archived||livePeer.projectId!==session.projectId||livePeer.nativeThreadId!==peer.nativeThreadId||livePeer.agent!==peer.agent)continue;
    saved=store.updateEvidence(current,{...identity,binding:`${peer.agent}:${peer.nativeThreadId??''}`},'main');
    confirmed=confirmed&&saved.complete;
    if(correction&&!confirmed)unverifiedCorrectionPeers++;
    const available=memoryEntries(saved).filter(e=>e.scope.level==='project'&&e.layer!=='state');
    entries.push(...available.map(e=>({...e,fresh:confirmed&&e.fresh,sourceComplete:confirmed&&e.sourceComplete===true})));
    if(saved.chronology)proofs.push(saved.chronology);collected.push(peer);indexedPeers++;
   }
  }
  // No await after this validation: all included sources must still belong to
  // the scope and binding under which their evidence was collected.
  for(const observed of collected){
   const live=workspace.displaySession(observed.id);
   if(!live||live.id!==observed.id||live.archived||live.projectId!==observed.projectId||live.nativeThreadId!==observed.nativeThreadId||live.agent!==observed.agent)
    throw Object.assign(Error('记忆来源的项目或会话映射已变化，请重新读取。'),{status:409});
  }
  return {entries:resolveMemoryRelations(entries,proofs,{sessionId:session.id,channel}),indexedPeers,unindexedPeers:peers.length-indexedPeers,unverifiedCorrectionPeers,complete:own.complete&&peers.length===0};
 }
 async query(snapshot:SessionDialogueSnapshot,channel:MemoryChannel,query:string,maxBytes:number,options:{projectWide?:boolean;layer?:MemoryLayer;includeInactive?:boolean}={}){
  const {entries,indexedPeers,unindexedPeers,unverifiedCorrectionPeers,complete}=await this.collect(snapshot,channel,options.projectWide);
  return {...selectLayeredMemory(entries,query,maxBytes,options),complete,indexedPeers,unindexedPeers,unverifiedCorrectionPeers,coverage:'已读来源的索引；跨会话更正经来源刷新后才替代旧规则；其余未核验记录仍需回查。'};
 }
 async context(snapshot:SessionDialogueSnapshot,query:string):Promise<MemoryContextRenderer>{
  const {entries,complete,indexedPeers,unindexedPeers,unverifiedCorrectionPeers}=await this.collect(snapshot,'main',true);
  const renderer:MemoryContextRenderer=maxBytes=>{
   const result=renderLayeredMemoryContext(entries,query,maxBytes,{sourceComplete:complete,indexedPeers,unindexedPeers,unverifiedCorrectionPeers});
   renderer.partial=result.partial;return result.text;
  };
  renderer.partial=!complete;return renderer;
 }
}
