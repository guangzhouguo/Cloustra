/** Host-only fault seam for opt-in end-to-end tests. Never read from HTTP/model arguments. */
import { closeSync, existsSync, fsyncSync, lstatSync, openSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute } from 'node:path';
import type { OrchestrationStore } from './store.js';
import type { ToolScope } from './types.js';
import { codeFault } from './code-contract.js';
import {privatePath} from '../../shared/private-files.mjs';
export interface CodeFaultInjection {marker:string;operation:'write'|'integrate'|'test';role:'main'|'worker';action:'throw'|'hold'}
export function codeFaultHook(store:OrchestrationStore,scope:ToolScope,dbPath:string,role:string,raw:string|undefined):((key:string)=>void)|undefined {
 if(!raw)return;
 const v=JSON.parse(raw) as CodeFaultInjection;
 if(!isAbsolute(v.marker)||dirname(v.marker)!==dirname(dbPath)||!['write','integrate','test'].includes(v.operation)||!['main','worker'].includes(v.role)||!['throw','hold'].includes(v.action))codeFault('CODE_INVALID_FAULT_CONFIGURATION');
 return key=>{
  if(role!==v.role||!existsSync(v.marker+'.armed'))return;
  const s=lstatSync(v.marker+'.armed');if(!s.isFile()||s.nlink!==1||!privatePath(v.marker+'.armed',s))codeFault('CODE_INVALID_FAULT_CONFIGURATION');
  const receipt=store.codeRecord(scope.runId,key),kind=key.startsWith('test:')?'test':receipt?.kind;
  if(kind!==v.operation)return;
  unlinkSync(v.marker+'.armed');
  const fd=openSync(v.marker,'wx',0o600);try{writeFileSync(fd,JSON.stringify({key,scope,operation:kind,pid:process.pid,at:Date.now()})+'\n');fsyncSync(fd);}finally{closeSync(fd);}
  if(v.action==='hold')Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0);
  codeFault('CODE_INJECTED_ACK_LOSS');
 };
}
