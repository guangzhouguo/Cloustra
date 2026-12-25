import { ReplyService, type CodexReplyTurn } from './replies.js';
import { randomUUID } from 'node:crypto';
import type { AgentActor, AgentHandoff, AgentView } from '../../shared/agents.js';
import type { CodexBridgeStatus, CodexDelivery, CodexSendRequest } from '../../shared/codex-sync.js';
import { AgentStore } from './store.js';
import { HarnessSupervisor } from './supervisor.js';
import { assertShareable, fault, fingerprint, handoffInput } from './protocol.js';

export interface AgentCodexPort {
 status():Promise<CodexBridgeStatus>;
 assertTarget(id:string):Promise<void>;
 submit(id:string,request:CodexSendRequest):Promise<CodexDelivery>;
 receipt(id:string,requestId:string):CodexDelivery|null;
 readTurn?(threadId:string,turnId:string):Promise<CodexReplyTurn>;
 interrupt?(threadId:string,turnId:string):Promise<void>;
}
const terminal=new Set(['completed','rejected','cancelled','failed','unknown']);
const active=new Set(['delivering','delivered','cancel_requested']);
export class HandoffService {
 private pending=new Set<Promise<unknown>>();
 private closed=false;
 private idleRevision?:number;
 readonly replies:ReplyService;
 constructor(readonly store:AgentStore,readonly harness:HarnessSupervisor,readonly codex:AgentCodexPort,private authorized:(actor:AgentActor)=>boolean){this.replies=new ReplyService(store,harness,codex,authorized);}
 get(id:string,actor:AgentActor){
  const h=this.store.get('handoffs',id);if(!h)throw fault(404,'交接不存在。');
  this.harness.session(h.sessionId,actor);return this.observe(h);
 }
 private save(h:AgentHandoff){
  return this.store.transaction(()=>{this.store.put('handoffs',h);this.store.event(h.sessionId,'handoff.changed',{id:h.id,status:h.status});return h;});
 }
 private track(work:Promise<unknown>){this.pending.add(work);void work.then(()=>this.pending.delete(work),()=>this.pending.delete(work));}
 /** Read durable receipts only; this never submits or replays a handoff. */
 observeActive(){
  if(this.closed||this.idleRevision===this.store.handoffRevision)return;
  const handoffs=this.store.list('handoffs');
  // Pending approvals still have deadlines and completed handoffs can
  // have an outstanding reply. Only remember a completely idle ledger.
  if(!handoffs.some(h=>!terminal.has(h.status)||h.status==='completed'&&h.replyCheck!=='ready'&&h.replyCheck!=='unavailable')){
   this.idleRevision=this.store.handoffRevision;
   return;
  }
  for(const h of handoffs)if(active.has(h.status)||h.status==='pending_approval'){
   const next=this.observe(h);
   if(next.status==='cancel_requested'&&next.turnId&&!next.interruptRequested)this.track(this.interrupt(next));
  }
  this.replies.observe();
 }
 private observe(h:AgentHandoff):AgentHandoff {
  if(terminal.has(h.status))return h;
  if(active.has(h.status)){
   const r=this.codex.receipt(h.envelope.to.sessionId,h.id);
   if(r){
    if(r.threadId!==h.envelope.to.sessionId||r.requestId!==h.id||(h.turnId&&r.turnId&&h.turnId!==r.turnId))return this.save({...h,status:'unknown',error:'回执身份不匹配。'});
    let status:AgentHandoff['status']=h.status;
    let error=h.error,notSent=h.notSent;
    if(r.status==='delivery_unknown'){status='unknown';error='送达不确定，请核对原会话；不会重发。';}
    else if(r.status==='completed'){status='completed';error=h.status==='cancel_requested'?'停止请求未赶在完成之前；请核对 Codex 结果。':undefined;}
    else if(r.status==='cancelled'||r.status==='interrupted'){status='cancelled';error='Codex 回执已确认取消或中断；此前操作仍需核对。';}
    else if(r.status==='failed'){status='failed';notSent=!h.turnId&&r.turnId===null&&r.queueId===null;error=notSent?'回执确认未提交，可重新提议。':'Codex 未完成，请在原会话处理。';}
    else if(h.status!=='cancel_requested')status=['accepted','running','queued'].includes(r.status)?'delivered':'delivering';
    const turnId=r.turnId??h.turnId;
    if(status!==h.status||h.turnId!==turnId||h.deliveryId!==r.id)return this.save({...h,status,deliveryId:r.id,turnId,notSent,error});
   }
  }
  if(Date.now()>=h.deadline)return this.save({...h,status:h.status==='pending_approval'?'failed':'unknown',notSent:h.status==='pending_approval'||h.dispatchStarted===false,error:h.status==='pending_approval'?'审批期限已到，未发送。':'等待期限已到，可能已派发；请核对原会话，不会重发。'});
  return h;
 }
 view(id:string,actor:AgentActor):AgentView {
  const session=this.harness.session(id,actor),handoffs=this.store.list('handoffs',id).map(h=>this.observe(h));
  return {session,runs:this.store.list('runs',id),messages:this.store.list('messages',id),handoffs,replies:this.store.list('replies',id),cursor:this.store.cursor()};
 }
 async propose(actor:AgentActor,input:unknown){
  const body=handoffInput.parse(input);this.harness.session(body.sessionId,actor);
  const signature=fingerprint(body),prior=this.store.prior(actor,body.requestId,signature,'handoffs');if(prior)return this.observe(prior);
  const message=this.store.get('messages',body.messageId),run=message&&this.store.get('runs',message.runId);
  if(!message||message.sessionId!==body.sessionId||message.role!=='assistant'||!message.final||run?.status!=='completed')throw fault(409,'只能引用已完成的云舱最终回答。');
  if(run.source)throw fault(409,'本版最多支持一次人工往返，不继续转发回流结果。');
  if(!message.text.includes(body.text))throw fault(400,'只能发送所选最终回答中的原文片段。');assertShareable(body.text);
  await this.codex.assertTarget(body.targetSessionId);
  if(!this.authorized(actor))throw fault(403,'设备写权限已撤销。');
  return this.store.transaction(()=>{
   const prior=this.store.prior(actor,body.requestId,signature,'handoffs');if(prior)return prior;
   const fp=fingerprint({source:body.messageId,target:body.targetSessionId,text:body.text});
   const reusable=(h:AgentHandoff)=>h.status==='rejected'||(['cancelled','failed'].includes(h.status)&&h.notSent===true);
   if(this.store.list('handoffs',body.sessionId).some(h=>h.fingerprint===fp&&!reusable(h)))throw fault(409,'此内容已向该会话建立过交接，请核对原记录，未重复发送。');
   const id=randomUUID(),createdAt=new Date().toISOString();
   const h:AgentHandoff={id,sessionId:body.sessionId,actor,status:'pending_approval',dispatchStarted:false,notSent:true,hop:1,fingerprint:fp,deadline:Date.now()+body.budget.deadlineMs,envelope:{v:1,id,requestId:body.requestId,correlationId:randomUUID(),from:{agent:'harness',sessionId:body.sessionId,messageId:body.messageId},to:{agent:'codex',sessionId:body.targetSessionId},kind:'handoff',intent:body.intent,text:body.text,attachments:[],sourceRefs:[body.messageId],budget:body.budget,requiresApproval:true,createdAt}};
   this.store.put('handoffs',h);this.store.receipt(actor,body.requestId,signature,'handoffs',id);this.store.audit(actor,'propose',id);this.store.event(h.sessionId,'handoff.created',{id});return h;
  });
 }
 async approve(actor:AgentActor,id:string){
  if(this.closed)throw fault(403,'服务正在关闭，不接受派发审批。');
  let h=this.get(id,actor);if(h.status!=='pending_approval')return h;
  if(this.closed||!this.authorized(actor))throw fault(403,'无法批准：设备权限已撤销或服务正在关闭。');
  await this.codex.assertTarget(h.envelope.to.sessionId);
  if(!(await this.codex.status()).canSend)throw fault(409,'Codex 连接未就绪，请先在本机修复连接。');
  if(this.closed||!this.authorized(actor))throw fault(403,'设备权限已撤销。');
  h=this.get(id,actor);if(h.status!=='pending_approval')return h;
  h=this.store.transaction(()=>{this.store.audit(actor,'approve',id);return this.save({...h,status:'delivering',dispatchStarted:false,notSent:true,approvedBy:actor});});
  // Give cancellation a defined pre-dispatch window; re-read state at the actual side-effect boundary.
  this.track(new Promise<void>(resolve=>setImmediate(()=>{void this.deliver(id).then(resolve,resolve);})));return h;
 }
 private async deliver(id:string){
  let h=this.store.get('handoffs',id)!;
  if(h.status!=='delivering'||h.dispatchStarted!==false)return;
  if(this.closed||Date.now()>=h.deadline||!this.authorized(h.approvedBy!)){
   this.save({...h,status:'failed',notSent:true,error:'派发前权限或期限失效，未发送。'});return;
  }
  h=this.save({...h,dispatchStarted:true,notSent:false});
  try{
   const r=await this.codex.submit(h.envelope.to.sessionId,{requestId:h.id,text:h.envelope.text});
   const current=this.store.get('handoffs',id)!;
   if(!terminal.has(current.status)){
    if(r.threadId!==h.envelope.to.sessionId||r.requestId!==h.id)this.save({...current,status:'unknown',error:'回执身份不匹配。'});
    else this.observeActive();
   }
  }catch{
   const current=this.store.get('handoffs',id)!;
   if(!terminal.has(current.status))this.save({...current,status:'unknown',error:'派发结果不确定；请核对原会话，不会自动重发。'});
  }
 }
 private async interrupt(h:AgentHandoff){
  if(h.status!=='cancel_requested'||!h.turnId||h.interruptRequested||!this.codex.interrupt)return;
  this.store.audit(h.cancelledBy??h.actor,'interrupt-exact-turn',h.id);
  this.save({...h,interruptRequested:true,error:'已请求停止，可能已经派发；等待原回合回执，请在 Codex 核对。'});
  try{await this.codex.interrupt(h.envelope.to.sessionId,h.turnId);}catch{/* No retry after an uncertain interrupt. */}
  this.observeActive();
 }
 async action(actor:AgentActor,id:string,action:'reject'|'cancel'){
  const h=this.get(id,actor);if(terminal.has(h.status))return h;
  if(h.status==='pending_approval'||(action==='cancel'&&h.status==='delivering'&&h.dispatchStarted===false)){
   this.store.audit(actor,action,id);return this.save({...h,status:action==='reject'?'rejected':'cancelled',notSent:true});
  }
  if(action==='reject')throw fault(409,'已批准的交接无法拒绝。');
  let next=h;
  if(h.status!=='cancel_requested'){
   this.store.audit(actor,'cancel-request',id);
   next=this.save({...h,status:'cancel_requested',cancelledBy:actor,error:'已请求停止，可能已经派发；取得精确回合后尝试中断，请在 Codex 核对。'});
  }
  await this.interrupt(next);return this.store.get('handoffs',id)!;
 }
 async close(){this.closed=true;const replies=this.replies.close();await Promise.allSettled([...this.pending,replies]);}
}
