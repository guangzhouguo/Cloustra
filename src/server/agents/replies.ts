import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { AgentActor, AgentHandoff, AgentReply } from '../../shared/agents.js';
import type { SessionItem } from '../../shared/types.js';
import type { AgentCodexPort } from './handoffs.js';
import { AgentStore } from './store.js';
import { HarnessSupervisor } from './supervisor.js';
import { assertShareable, fault, fingerprint, id } from './protocol.js';

export interface CodexReplyTurn { threadId:string; turnId:string; status:string; items:SessionItem[] }
const approval=z.object({requestId:id,messageId:z.string().min(1).max(512),revision:z.string().regex(/^[a-f0-9]{64}$/),text:z.string().trim().min(1).max(16000)}).strict();
/** Discovery only reads an exact completed turn. A separate user action is required to enqueue DSH. */
export class ReplyService {
 private pending=new Map<string,Promise<void>>();
 private lastCheck=new Map<string,number>();
 private closed=false;
 constructor(private store:AgentStore,private harness:HarnessSupervisor,private codex:AgentCodexPort,private authorized:(actor:AgentActor)=>boolean){}
 private save(reply:AgentReply){this.store.transaction(()=>{this.store.put('replies',reply);this.store.event(reply.sessionId,'reply.changed',{id:reply.id,status:reply.status});});return reply;}
 private unavailable(h:AgentHandoff,error:string){this.store.transaction(()=>{this.store.put('handoffs',{...h,replyCheck:'unavailable',replyError:error});this.store.event(h.sessionId,'reply.unavailable',{id:h.id});});this.lastCheck.delete(h.id);}
 private receiptMatches(h:AgentHandoff){const r=this.codex.receipt(h.envelope.to.sessionId,h.id);return !!r&&r.requestId===h.id&&r.threadId===h.envelope.to.sessionId&&r.turnId===h.turnId&&r.status==='completed';}
 private async final(h:AgentHandoff){
  if(!h.turnId||!this.codex.readTurn||!this.receiptMatches(h))return null;
  const turn=await this.codex.readTurn(h.envelope.to.sessionId,h.turnId);
  if(turn.threadId!==h.envelope.to.sessionId||turn.turnId!==h.turnId||turn.status!=='completed'||turn.items.length>=200)return null;
  const finals=turn.items.filter(m=>m.role==='assistant'&&m.kind==='agentMessage'&&m.assistantPhase==='final');
  if(finals.length!==1)return null;
  const m=finals[0];
  if((m.turnStatus!==undefined&&m.turnStatus!=='completed')||!m.id||m.id.length>512||m.turnId!==h.turnId||m.asyncQuestions?.length||m.readWarning||m.hasUnshownAttachments||m.imageSources?.length||!m.text.trim()||m.text.length>16000)return null;
  assertShareable(m.text);
  return {message:m,revision:fingerprint({threadId:turn.threadId,turnId:turn.turnId,messageId:m.id,text:m.text})};
 }
 observe(){
  if(this.closed||!this.store.enabled()||!this.codex.readTurn)return;
  for(let h of this.store.list('handoffs')){
   if(h.status!=='completed'||h.replyCheck==='unavailable'||this.store.get('replies',h.id)||this.pending.has(h.id))continue;
   if(h.envelope.budget.maxHops<2){this.unavailable(h,'交接预算仅允许一跳，不能交回云舱。');continue;}
   if(!h.turnId){this.unavailable(h,'没有已确认的回合编号，请在 Codex 查看。');continue;}
   if(!h.replyDeadline){h={...h,replyCheck:'waiting',replyDeadline:Date.now()+180000};this.store.put('handoffs',h);}
   if(Date.now()>=h.replyDeadline!){this.unavailable(h,'未在期限内找到唯一、完整的最终回复，请在 Codex 查看；不会猜测匹配。');continue;}
   if(Date.now()-(this.lastCheck.get(h.id)??0)<1000)continue;
   this.lastCheck.set(h.id,Date.now());
   const work=this.discover(h).catch(()=>{/* Transient reads are bounded by replyDeadline. */}).finally(()=>this.pending.delete(h.id));
   this.pending.set(h.id,work);
  }
 }
 private async discover(h:AgentHandoff){
  let result:Awaited<ReturnType<ReplyService['final']>>;
  try{result=await this.final(h);}catch(error){if(!this.closed&&this.store.enabled()&&(error as {status?:number}).status===400)this.unavailable(h,'回复包含敏感内容，无法建立回流卡片。');return;}
  if(!result||this.closed||!this.store.enabled()||!this.receiptMatches(h)||this.store.get('replies',h.id)||Date.now()>=h.replyDeadline!)return;
  const source={handoffId:h.id,correlationId:h.envelope.correlationId,threadId:h.envelope.to.sessionId,turnId:h.turnId!,messageId:result.message.id};
  this.store.transaction(()=>{
   this.save({id:h.id,sessionId:h.sessionId,source,revision:result.revision,text:result.message.text,status:'pending_approval',createdAt:new Date().toISOString(),deadline:Date.now()+1800000});
   this.store.put('handoffs',{...this.store.get('handoffs',h.id)!,replyCheck:'ready'});
  });
  this.lastCheck.delete(h.id);
 }
 private get(actor:AgentActor,id:string){const r=this.store.get('replies',id);if(!r)throw fault(404,'最终回复尚不可用。');this.harness.session(r.sessionId,actor);return r;}
 async approve(actor:AgentActor,id:string,input:unknown){
  if(this.closed)throw fault(403,'服务正在关闭，不接受回复审批。');
  const body=approval.parse(input);let reply=this.get(actor,id);
  const signature=fingerprint({replyId:id,...body});
  const prior=()=>this.store.prior(actor,body.requestId,signature,'replies');
  if(this.closed||!this.authorized(actor))throw fault(403,'Agent 控制未开启或设备权限已撤销。');
  const old=prior();if(old)return old;
  if(reply.status!=='pending_approval')throw fault(409,'此回复已处理，不会重复交回云舱。');
  if(reply.source.messageId!==body.messageId||reply.revision!==body.revision||!reply.text.includes(body.text))throw fault(409,'回复预览不匹配，请重新核对。');
  assertShareable(body.text);
  const h=this.store.get('handoffs',id)!;
  await this.codex.assertTarget(reply.source.threadId);
  if(this.closed||!this.authorized(actor))throw fault(403,'设备权限已撤销或服务正在关闭。');
  let current:Awaited<ReturnType<ReplyService['final']>>=null;
  try{current=await this.final(h);}catch{/* Fail closed if the source becomes sensitive or unreadable. */}
  if(this.closed||!this.authorized(actor))throw fault(403,'设备权限已撤销。');
  return this.store.transaction(()=>{
   const old=prior();if(old)return old;
   reply=this.get(actor,id);
   if(reply.status!=='pending_approval')throw fault(409,'此回复已处理。');
   if(Date.now()>=reply.deadline||!this.receiptMatches(h)||!current||current.revision!==reply.revision||current.message.id!==body.messageId){
    return this.save({...reply,status:'invalid',error:'原回合或回复已变化、不可核对或审批期限已到；未发送。'});
   }
   const run=this.harness.send(actor,reply.sessionId,{requestId:randomUUID(),text:body.text},reply.source);
   const next=this.save({...reply,status:'forwarded',runId:run.id,approvedBy:actor});
   this.store.receipt(actor,body.requestId,signature,'replies',id);this.store.audit(actor,'approve-reply',id);return next;
  });
 }
 reject(actor:AgentActor,id:string){const reply=this.get(actor,id);if(reply.status!=='pending_approval')return reply;this.store.audit(actor,'reject-reply',id);return this.save({...reply,status:'rejected'});}
 async close(){this.closed=true;await Promise.allSettled(this.pending.values());}
}
