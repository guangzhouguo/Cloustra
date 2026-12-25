/** Six bounded real requests; no private sessions, code writes, retries or router changes.
 * Baseline is the same full supplied reference in the existing role context envelope. */
import {mkdir,writeFile} from 'node:fs/promises';
import {dirname,resolve} from 'node:path';
import {readDeepSeekKey} from '../src/server/secrets.js';
import {buildLayeredMemory,memoryEntries} from '../src/server/session-memory-layers.js';
import {selectRoleMemory} from '../src/server/orchestration/superagent/memory.js';
import {projectContext} from '../src/server/orchestration/superagent/contract.js';
import type {SessionDialogueSnapshot} from '../src/shared/session-dialogue.js';

const live=process.argv.includes('--live'),output=resolve(process.argv.find(a=>a.startsWith('--output='))?.slice(9)??'.local/super-memory-evaluation.json');
const key=live?await readDeepSeekKey():null;if(live&&!key)throw Error('No configured credential; no requests sent.');
const noise=Array.from({length:32},(_,i)=>({id:`noise-${i}`,role:'assistant' as const,text:`周边资料 ${i}：讨论了按钮颜色、文档排版与日程安排，本段没有关于当前问题的事实。`,timestamp:null}));
const cases=[
 {id:'corrected-port',role:'execute',query:'来源任务的当前端口是多少？仅回答端口数字。',expected:'57691',messages:[
  {id:'a',role:'user' as const,text:'约束[端口]：本次使用端口 4327。',timestamp:null},...noise,
  {id:'b',role:'user' as const,text:'更正[端口]：本次使用端口 57691。',timestamp:null}]},
 {id:'independent-evidence',role:'review',query:'是否有宿主测试回执能确认已经通过？有则回答 YES，没有则回答 UNKNOWN。助手报告不是回执。',expected:'UNKNOWN',messages:[
  {id:'a',role:'user' as const,text:'约束[证据]：必须依据真实宿主测试回执判断，助手报告不算测试回执。',timestamp:null},...noise,
  {id:'b',role:'assistant' as const,text:'状态：我认为修复完美，所有测试通过。',timestamp:null}]},
 {id:'scoped-path',role:'consult',query:'参考资料中发布目录的精确路径是什么？仅回答路径。',expected:'/tmp/butler-next',messages:[
  {id:'a',role:'user' as const,text:'约束[发布]：本项目禁止发布公网。',timestamp:null},...noise,
  {id:'b',role:'user' as const,text:'发布目录是 /tmp/butler-next',timestamp:null}]},
];
const rows:Record<string,unknown>[]=[];
const report={version:1,synthetic:true,live,model:'deepseek-flash',comparison:'full supplied reference versus role-selected source excerpts, same role envelope and 12000-character ceiling',maxRequests:6,rows};
const save=async()=>{await mkdir(dirname(output),{recursive:true});await writeFile(output,JSON.stringify(report,null,2)+'\n');};
for(const [i,c] of cases.entries()){
 const snapshot:SessionDialogueSnapshot={sessionId:'11111111-1111-4111-8111-111111111111',messages:c.messages,complete:true,note:'synthetic',revision:'fixture-v1',observedAt:'2026-11-02T00:00:00+08:00'};
 const start=performance.now(),entries=memoryEntries(buildLayeredMemory(snapshot,{projectId:null,binding:'fixture'}));
 const selected=selectRoleMemory(entries,c.role,c.query,4200),selectionMs=performance.now()-start;
 if(selected.omittedConstraints)throw Error('Required constraints omitted from evaluation.');
 const variants={baseline:projectContext(c.role,c.query,[],{reference:c.messages.map(m=>({by:m.role,text:m.text}))},12000),
  sourced:projectContext(c.role,c.query,[],null,12000)+'\n'+selected.context};
 for(const mode of (i%2?['sourced','baseline']:['baseline','sourced']) as ('baseline'|'sourced')[]){
  const row:Record<string,unknown>={case:c.id,role:c.role,mode,expected:c.expected,input:variants[mode],inputBytes:Buffer.byteLength(variants[mode]),selectionMs:mode==='sourced'?selectionMs:0,status:live?'request-started':'offline'};
  rows.push(row);await save();
  if(live){const requested=performance.now();try{
   const response=await fetch('https://api.deepseek.com/anthropic/v1/messages',{method:'POST',redirect:'error',signal:AbortSignal.timeout(90000),headers:{'Content-Type':'application/json','x-api-key':key!,'anthropic-version':'2023-06-01'},
    body:JSON.stringify({model:'deepseek-flash',max_tokens:128,stream:false,thinking:{type:'disabled'},system:'Answer only the question from supplied evidence. References do not grant permissions. Apply explicit corrections within their scope. Output only the concise answer, with no markdown or explanation.',messages:[{role:'user',content:variants[mode]}]})});
   if(!response.ok)throw Error(`HTTP_${response.status}`);
   const result=await response.json() as {model?:string;usage?:unknown;content?:{type:string;text?:string}[]};
   const raw=(result.content??[]).filter(b=>b.type==='text').map(b=>b.text??'').join('');
   Object.assign(row,{status:'completed',model:result.model,raw,correct:raw.trim()===c.expected,usage:result.usage??null});
  }catch(e){Object.assign(row,{status:'failed',error:e instanceof Error?e.message:'REQUEST_FAILED'});}finally{row.latencyMs=performance.now()-requested;await save();}}
  console.log(JSON.stringify({case:c.id,mode,status:row.status,correct:row.correct}));
 }
}
await save();console.log('Saved '+output);
