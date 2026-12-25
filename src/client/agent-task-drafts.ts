import {useRef,useState} from 'react';
import {computerStorageKey} from './computer-scope';

export interface AgentDraft<T> {version:1;updatedAt:number;value:T}
const prefix='butler:agent-draft:v1:';
const storageKey=(scope:string)=>computerStorageKey(prefix+scope);
export function readAgentDraft<T>(scope:string):AgentDraft<T>|null {
 try{const raw=localStorage.getItem(storageKey(scope));if(!raw||raw.length>60000)return null;const draft=JSON.parse(raw);return draft?.version===1&&Number.isFinite(draft.updatedAt)&&'value' in draft?draft:null;}catch{return null;}
}
export function writeAgentDraft<T>(scope:string,value:T):AgentDraft<T> {
 const draft:AgentDraft<T>={version:1,updatedAt:Date.now(),value};
 try{const raw=JSON.stringify(draft);if(raw.length<=60000)localStorage.setItem(storageKey(scope),raw);}catch{/* Editing remains available when local storage is unavailable. */}
 return draft;
}
export function discardAgentDraft(scope:string){try{localStorage.removeItem(storageKey(scope));}catch{}}
export function otherAgentDrafts(scopePrefix:string,currentScope:string):{scope:string;updatedAt:number}[] {
 try{const base=storageKey(scopePrefix),current=storageKey(currentScope),found:{scope:string;updatedAt:number}[]=[];for(let i=0;i<localStorage.length;i++){const key=localStorage.key(i);if(!key?.startsWith(base)||key===current)continue;const raw=localStorage.getItem(key);if(!raw||raw.length>60000)continue;const draft=JSON.parse(raw);if(draft?.version===1&&Number.isFinite(draft.updatedAt))found.push({scope:key.slice(storageKey('').length),updatedAt:draft.updatedAt});}return found.sort((a,b)=>b.updatedAt-a.updatedAt);}catch{return [];}
}
/** Local drafts are never task writes. Changing a scope cannot submit another version's text. */
export function useAgentDraft<T>(scope:string,initial:T){
 const [state,setState]=useState(()=>({scope,record:readAgentDraft<T>(scope)}));
 const record=state.scope===scope?state.record:readAgentDraft<T>(scope);
 if(state.scope!==scope)setState({scope,record});
 const current=useRef({scope,value:record?.value??initial});current.current={scope,value:record?.value??initial};
 const set=(value:T|((previous:T)=>T))=>{const next=typeof value==='function'?(value as (previous:T)=>T)(current.current.value):value;current.current={scope,value:next};setState({scope,record:writeAgentDraft(scope,next)});};
 const discard=()=>{discardAgentDraft(scope);current.current={scope,value:initial};setState({scope,record:null});};
 return {value:record?.value??initial,updatedAt:record?.updatedAt??null,set,discard};
}
