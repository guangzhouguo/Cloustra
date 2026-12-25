import {useMemo,useState} from 'react';
import {decodeAntigravityModel,encodeAntigravityModel} from '../shared/antigravity-models';
import type {CodexDelivery} from '../shared/codex-sync';

// Receipts are newest first. They describe the last request, not the model
// Antigravity actually ran (the desktop can fall back to another model).
export function lastAntigravityRequest(id:string,rows:CodexDelivery[]){
 const last=rows.find(row=>row.threadId===id&&!row.steerTarget&&row.turnId&&
   ['accepted','running','completed','interrupted','failed'].includes(row.status));
 return last?.model&&decodeAntigravityModel(last.model)?last.model:undefined;
}

function readChoice(key:string){
 try{
  const value=sessionStorage.getItem(key);
  if(value===''||value&&decodeAntigravityModel(value))return value;
 }catch{/* Keep the in-memory selection when storage is unavailable. */}
}

export function useAgentModelChoice(host:string,access:AbortSignal,provider:string|undefined,id:string|null){
 const [choices,setChoices]=useState<{access:AbortSignal;values:Record<string,string>}>();
 const key=provider&&id?JSON.stringify(['agent-model-v1',host,provider,id]):undefined;
 const antigravity=provider==='antigravity';
 const saved=useMemo(()=>key&&antigravity&&!access.aborted?readChoice(key):undefined,[key,antigravity,access]);
 const choice=key&&choices?.access===access?choices.values[key]??saved:saved;
 function choose(model:string,level?:string){
  if(!key||access.aborted)return;
  const value=antigravity&&model?encodeAntigravityModel(model,level):model;
  if(value===undefined)return;
  // An explicit empty choice cancels the creation draft's model as well.
  if(antigravity)try{sessionStorage.setItem(key,value);}catch{/* Storage is optional. */}
  setChoices(previous=>({access,values:{...(previous?.access===access?previous.values:{}),[key]:value}}));
 }
 return {choice,choose};
}
