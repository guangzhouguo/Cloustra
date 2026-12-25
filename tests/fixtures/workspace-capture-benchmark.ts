// Synthetic multi-session sync only: node --import tsx tests/fixtures/workspace-capture-benchmark.ts
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {WorkspaceStore} from '../../src/server/agent-workspace.js';
import {AppWorkspaceService} from '../../src/server/app-workspace-service.js';
import type {SessionDetail} from '../../src/shared/types.js';

const sessions=16,items=100,text='synthetic mail-free session text '.repeat(512);
async function measure(captureInWorker:boolean){
 const root=mkdtempSync(join(tmpdir(),'workspace-capture-benchmark-')),store=new WorkspaceStore(join(root,'workspace.sqlite'),{captureInWorker});
 const details=new Map<string,SessionDetail>();
 try{
  for(let n=0;n<sessions;n++){
   const id='synthetic-'+n,observedAt='2026-11-24T00:00:00Z';
   const detail:SessionDetail={session:{id,provider:'codex',title:id,cwd:'/synthetic',model:null,updatedAt:observedAt,archived:false,state:'idle',stateSource:'synthetic',capabilities:{read:true,send:true,interrupt:false}},items:Array.from({length:items},(_,i)=>({id:'item-'+i,role:'assistant',kind:'agentMessage',text,timestamp:null,revision:1})),coverage:'partial',coverageNote:'synthetic',totalItems:items,observedAt,usage:{contextWindow:null,contextUsed:null,lastInputTokens:null,lastOutputTokens:null,cumulativeTokens:null,observedAt:null,source:'synthetic',note:''}};
   store.capture(detail);details.set(id,detail);
  }
  const service=new AppWorkspaceService({store,read:async id=>details.get(id)!});
  // Warm the worker and SessionSync equally; the measurement is recurring sync.
  await Promise.all([...details.keys()].map(id=>service.sync(store.settings(id).sessionId,items)));
  let ticks=0,maxGapMs=0,last=performance.now();
  const timer=setInterval(()=>{const now=performance.now();maxGapMs=Math.max(maxGapMs,now-last);last=now;ticks++;},2);
  const start=performance.now();
  try{for(let round=1;round<=3;round++){
   for(const value of details.values())value.observedAt=`2026-11-24T00:00:0${round}Z`;
   await Promise.all([...details.keys()].map(id=>service.sync(store.settings(id).sessionId,items)));
  }await delay(5);}finally{clearInterval(timer);}
  return {mode:captureInWorker?'worker':'foreground',sessions,itemsPerSession:items,rounds:3,elapsedMs:Math.round(performance.now()-start),maxEventLoopGapMs:Math.round(maxGapMs),ticks};
 }finally{await store.close();rmSync(root,{recursive:true,force:true});}
}
console.log(JSON.stringify(await measure(false)));console.log(JSON.stringify(await measure(true)));
