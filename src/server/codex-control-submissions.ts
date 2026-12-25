import {createHash} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import type {CodexControlsPort} from './codex-control-routes.js';
import type {CodexInteractionAnswer,CodexInteractionDismiss,CodexInteractionDismissResult,CodexInteractionResult,CodexInteractionSubmission} from '../shared/codex-interactions.js';
import {CODEX_SUBMISSION_RECEIPTS_CAPABILITY} from '../shared/codex-interactions.js';

type Status=CodexInteractionSubmission['status'];
type Action=NonNullable<CodexInteractionSubmission['action']>;
type Row={threadId:string;fingerprint:string;questions:string;action:Action;status:Status;result:string|null};
const conflict=()=>Object.assign(Error('此提交编号已用于另一项操作。'),{status:409});
const unknown=()=>Object.assign(Error('提交结果未知，原操作不会自动重发。'),{status:503});
function canonical(value:unknown):string{
 if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';
 if(value&&typeof value==='object')return '{'+Object.entries(value).filter(([,v])=>v!==undefined).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,v])=>JSON.stringify(k)+':'+canonical(v)).join(',')+'}';
 return JSON.stringify(value)??'null';
}
/** Metadata-only fences share the existing cloud-owned question database. */
export class CodexControlSubmissionStore {
 constructor(private db:DatabaseSync,private now:()=>number=Date.now){
  db.exec(`CREATE TABLE IF NOT EXISTS codex_control_submissions (
   clientRequestId TEXT PRIMARY KEY,threadId TEXT NOT NULL,fingerprint TEXT NOT NULL,
   questions TEXT NOT NULL,action TEXT NOT NULL,status TEXT NOT NULL,result TEXT,at INTEGER NOT NULL);`);
 }
 private row(id:string){return this.db.prepare('SELECT threadId,fingerprint,questions,action,status,result FROM codex_control_submissions WHERE clientRequestId=?').get(id) as Row|undefined;}
 begin(threadId:string,id:string,questions:string[],action:Action,body:unknown):Row|undefined {
  const fingerprint=createHash('sha256').update(canonical({threadId,action,body})).digest('hex'),prior=this.row(id);
  if(prior){if(prior.threadId!==threadId||prior.fingerprint!==fingerprint)throw conflict();return prior;}
  // Compact metadata is the durable no-replay fence, even after completion.
  // Keep it instead of scanning/counting or expiring IDs on the write path.
  this.db.prepare("INSERT INTO codex_control_submissions VALUES (?,?,?,?,?,'unknown',NULL,?)").run(id,threadId,fingerprint,JSON.stringify(questions),action,this.now());
 }
 finish(id:string,status:Status,result?:CodexInteractionResult|CodexInteractionDismissResult|Pick<CodexInteractionSubmission,'questionState'>){
  this.db.prepare('UPDATE codex_control_submissions SET status=?,result=?,at=? WHERE clientRequestId=?').run(status,result?JSON.stringify(result):null,this.now(),id);
 }
 lookup(threadId:string,id:string,questionId:string):CodexInteractionSubmission {
  const base={threadId,clientRequestId:id,questionId},row=this.row(id);
  if(!row||row.threadId!==threadId||!(JSON.parse(row.questions) as string[]).includes(questionId))return {...base,status:'unknown'};
  const result=row.result?JSON.parse(row.result) as CodexInteractionDismissResult&Pick<CodexInteractionSubmission,'questionState'>:undefined;
  return {...base,action:row.action,status:row.status,...(result?.questionState?{questionState:result.questionState}:{}),...(row.action!=='answer'&&Array.isArray(result?.items)?{dismissStatus:result.items.find(item=>item.requestId===questionId)?.status}:{})};
 }
}
/** The exact UUID is admitted before any native effect. Recovery only reads it. */
export function withCodexControlSubmissions(controls:CodexControlsPort,store:CodexControlSubmissionStore,answerStatus?:(threadId:string,questionId:string)=>Promise<Status|undefined>):CodexControlsPort {
 const replay=(row:Row)=>{
  if(row.status==='resolved'||row.status==='accepted'){if(row.result)return JSON.parse(row.result);}
  if(row.status==='failed')throw Object.assign(Error('此提交已失败，回答已保留。'),{status:409});
  throw unknown();
 };
 const execute=async<T extends CodexInteractionResult|CodexInteractionDismissResult>(threadId:string,body:CodexInteractionAnswer|CodexInteractionDismiss,questions:string[],action:Action,run:()=>Promise<T>):Promise<T>=>{
  if(!body.clientRequestId)return run();
  const prior=store.begin(threadId,body.clientRequestId,questions,action,body);
  if(prior){
   if(action==='answer'&&questions[0].startsWith('async:')&&answerStatus){
    const status=await answerStatus(threadId,questions[0]);
    if(status==='failed')throw Object.assign(Error('此提交已失败，回答已保留。'),{status:409});
    if(status==='unknown')throw unknown();
   }
   return replay(prior);
  }
  try{
   const result=await run();store.finish(body.clientRequestId,'status' in result&&result.status==='pending'?'accepted':'resolved',result);return result;
  }catch(error){const {status,questionState}=error as {status?:number;questionState?:CodexInteractionSubmission['questionState']};store.finish(body.clientRequestId,status&&status>=400&&status<500?'failed':'unknown',questionState?{questionState}:undefined);throw error;}
 };
 return {...controls,
  list:async(...args)=>({...await controls.list(...args),submissionReceipts:CODEX_SUBMISSION_RECEIPTS_CAPABILITY}),
  answer:(threadId,body)=>execute(threadId,body,[body.requestId],'answer',()=>controls.answer(threadId,body)),
  ...(controls.dismiss?{dismiss:(threadId:string,body:CodexInteractionDismiss)=>execute(threadId,body,body.requestIds,body.restore?'restore':'ignore',()=>controls.dismiss!(threadId,body))}:{}),
  submission:async(threadId,clientRequestId,questionId)=>{
   const saved=store.lookup(threadId,clientRequestId,questionId);
   if(saved.action==='answer'&&questionId.startsWith('async:')&&answerStatus){const status=await answerStatus(threadId,questionId);if(status)return {...saved,status};}
   return saved;
  },
 };
}
