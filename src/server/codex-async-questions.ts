import type { CodexQuestionDismissalIdentity,CodexQuestionDismissalsPort } from './codex-question-dismissals.js';
import type {CodexHistoryPriority} from './adapters/codex-history-reader.js';
import { createHash } from 'node:crypto';
import type { SessionDetail } from '../shared/types.js';
import type { CodexDelivery,CodexSendRequest } from '../shared/codex-sync.js';
import type { CodexInteractionDismiss,CodexInteractionDismissResult,CodexInteraction,CodexInteractionAnswer,CodexInteractionResult,CodexInteractionView,CodexQueueView,CodexQueueAction,CodexQueueActionResult } from '../shared/codex-interactions.js';
import { parseAsyncQuestionReply } from '../shared/codex-interactions.js';
const error=(status:number,message:string)=>Object.assign(new Error(message),{status});
const accepted=new Set(['accepted','running','completed','interrupted']);
const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
function deliveryId(handle:string){const h=digest(['async-answer',handle]);return `${h.slice(0,8)}-${h.slice(8,12)}-4${h.slice(13,16)}-8${h.slice(17,20)}-${h.slice(20,32)}`;}
interface Options {
  dismissals?:CodexQuestionDismissalsPort;
  now?:()=>number;
  adapter:{read(id:string,limit?:number):Promise<SessionDetail>;readInteractionHistory?(id:string,priority?:CodexHistoryPriority):Promise<SessionDetail>};
  receipts:{get(requestId:string):CodexDelivery|null;questionReplies?(threadId:string):CodexDelivery[]};
  delivery:{send(id:string,input:CodexSendRequest,onPrepared?:(record:CodexDelivery)=>void):Promise<CodexDelivery>;queue(id:string):Promise<CodexQueueView>;actOnQueue(id:string,input:CodexQueueAction):Promise<CodexQueueActionResult>};
}
/** Async choices are native messages, not live JSON-RPC approval requests. */
export class CodexAsyncQuestions {
  private mutations=new Map<string,Promise<unknown>>();
  constructor(private options:Options){}
  async submission(threadId:string,questionId:string):Promise<import('../shared/codex-interactions.js').CodexInteractionSubmission['status']|undefined>{
    if(!/^async:[a-f0-9]{64}(?::[0-9]+)?$/.test(questionId))return;
    const receipt=this.options.receipts.get(deliveryId(questionId));
    if(!receipt||receipt.threadId!==threadId)return;
    return accepted.has(receipt.status)?'resolved':['submitting','queued'].includes(receipt.status)?'accepted':['failed','cancelled'].includes(receipt.status)?'failed':'unknown';
  }
  private mutate<T>(threadId:string,run:()=>Promise<T>):Promise<T>{
    const previous=this.mutations.get(threadId)??Promise.resolve();
    const next=previous.catch(()=>{}).then(run);
    this.mutations.set(threadId,next);
    void next.finally(()=>{if(this.mutations.get(threadId)===next)this.mutations.delete(threadId);}).catch(()=>{});
    return next;
  }
  private async prompts(threadId:string,priority:CodexHistoryPriority='interactive'):Promise<{history:CodexInteraction[];latestTurn:SessionDetail['latestTurn'];identities:Map<string,CodexQuestionDismissalIdentity>}> {
    const detail=await (this.options.adapter.readInteractionHistory?.(threadId,priority)??this.options.adapter.read(threadId,200));
    if(detail.session.id!==threadId||detail.session.archived)throw error(409,'会话已改变或已归档，请刷新。');
    const replies=detail.items.flatMap(item=>item.role==='user'?parseAsyncQuestionReply(item.sourceText??item.text)??[]:[]);
    const sources=detail.items.filter(item=>item.role==='assistant'&&item.asyncQuestions?.length);
    const identities=new Map<string,CodexQuestionDismissalIdentity>();
    // Read once per thread, without the UI/recovery APIs' global/list caps.
    let priorReceipts:CodexDelivery[]|undefined;
    const history=sources.map(item=>{
      const allQuestions=item.asyncQuestions!.map((q,index)=>({id:JSON.stringify(['request_user_input_async',item.id,index]),header:`问题 ${index+1}`,question:q.title,isOther:true,isSecret:false,options:q.options?.map(label=>({label,description:''}))??null}));
      const answers:Record<string,string[]>=Object.create(null);
      // Native reply IDs omit turnId. Ambiguous reused IDs must never authorize
      // an answer to a different historical turn.
      const unique=sources.filter(source=>source.id===item.id).length===1;
      if(unique)for(const q of allQuestions){
        const reply=replies.find(reply=>reply.questionItemId===q.id&&reply.question===q.question);
        if(reply)answers[q.id]=[reply.answer];
      }
      const questions=allQuestions.filter(q=>!Object.hasOwn(answers,q.id));
      const confirmedInHistory=questions.length===0;
      const deadline=new Date(Date.parse(item.timestamp??'')+30_000);
      const expiresAt=Number.isFinite(deadline.getTime())?deadline.toISOString():null;
      // Preserve the deployed delivery identity, including partial native replies.
      const base='async:'+digest([threadId,item.turnId,item.id,questions]);
      let id=base;
      for(let attempt=1;this.options.receipts.get(deliveryId(id))?.status==='cancelled';attempt++) {
        if(attempt>100)throw error(409,'该问题的回答撤回次数过多，请在 Codex 中处理。');
        id=base+':'+attempt;
      }
      let receipt=this.options.receipts.get(deliveryId(id));
      // Partial native replies rotate the handle. Match the old envelope to
      // the exact remaining-question superset and deterministic delivery ID;
      // a reused source/turn/thread or changed options cannot inherit a lock.
      if(!receipt&&!confirmedInHistory&&unique&&questions.length<allQuestions.length){
        receipt=(priorReceipts??=this.options.receipts.questionReplies?.(threadId)??[]).find(prior=>{
          if(prior.threadId!==threadId||!(['queued','submitting','delivery_unknown'].includes(prior.status)||accepted.has(prior.status)))return false;
          const replies=parseAsyncQuestionReply(prior.text);
          if(!replies||new Set(replies.map(reply=>reply.questionItemId)).size!==replies.length||replies.some(reply=>!allQuestions.some(q=>q.id===reply.questionItemId&&q.question===reply.question))||questions.some(q=>!replies.some(reply=>reply.questionItemId===q.id)))return false;
          const priorQuestions=allQuestions.filter(q=>replies.some(reply=>reply.questionItemId===q.id));
          const base='async:'+digest([threadId,item.turnId,item.id,priorQuestions]);
          for(let attempt=0;attempt<=100;attempt++)if(deliveryId(base+(attempt?':'+attempt:''))===prior.requestId)return true;
          return false;
        })??null;
      }
      const responding=!confirmedInHistory&&!!receipt&&['queued','submitting','delivery_unknown'].includes(receipt.status);
      if(receipt&&(responding||accepted.has(receipt.status)))for(const reply of parseAsyncQuestionReply(receipt.text)??[]){
        if(!Object.hasOwn(answers,reply.questionItemId)&&allQuestions.some(q=>q.id===reply.questionItemId&&q.question===reply.question))answers[reply.questionItemId]=[reply.answer];
      }
      const answered=allQuestions.every(q=>Object.hasOwn(answers,q.id));
      const available=unique&&!!detail.latestTurn?.id&&!!item.turnId&&(item.turnStatus==='inProgress'||item.turnStatus==='completed');
      const identity={threadId,turnId:item.turnId??'',sourceItemId:item.id,fingerprint:digest(allQuestions)};
      identities.set(id,identity);
      // An uncertain answer with no native acknowledgement is a recoverable
      // reminder, not an endlessly active operation. Hiding it does not cancel
      // its durable receipt, answer the question, or authorize another send.
      const uncertainWithoutQueue=receipt?.status==='delivery_unknown'&&!receipt.queueId&&!receipt.turnId;
      const canIgnore=!!this.options.dismissals&&available&&!confirmedInHistory&&(uncertainWithoutQueue||!responding&&!answered);
      const ignored=canIgnore&&this.options.dismissals!.has(identity);
      const state:CodexInteraction['state']=confirmedInHistory?'answered':ignored?'ignored':responding?'pending':answered?'answered':!available?'unavailable':'unanswered';
      return {id,threadId,turnId:item.turnId??null,sourceItemId:item.id,kind:'question' as const,title:'Codex 的问题',questions:allQuestions,answers,state,...(receipt?{deliveryStatus:receipt.status}:{}),...(this.options.dismissals?{canIgnore}:{}),blocking:false,expiresAt,responding:responding&&!ignored,
        ...(answered?{answerSource:confirmedInHistory?'history' as const:'receipt' as const}:{}),
        detail:receipt?.status==='queued'?'回答正在等待送入 Codex，可在排队消息中查看。':receipt?.error??undefined};
    });
    return {history,latestTurn:detail.latestTurn,identities};
  }
  async list(threadId:string,priority:CodexHistoryPriority='interactive'):Promise<CodexInteractionView>{
    const {history:questionHistory,latestTurn}=await this.prompts(threadId,priority);
    const now=(this.options.now??Date.now)();
    const items:CodexInteraction[]=[],retainedQuestions:CodexInteraction[]=[];
    // Popup lifetime remains separate from persistent history. In particular,
    // a finished turn or 30-second timeout does not answer an async question.
    for(const prompt of questionHistory){
      if(!latestTurn||latestTurn.status!=='inProgress'||prompt.turnId!==latestTurn.id||!['unanswered','pending'].includes(prompt.state!))continue;
      const item={...prompt,title:'Codex 等待你的选择',questions:prompt.questions!.filter(q=>prompt.state==='pending'||!Object.hasOwn(prompt.answers!,q.id))};
      const deadline=Date.parse(prompt.expiresAt??'');
      (Number.isFinite(deadline)&&now<deadline?items:retainedQuestions).push(item);
    }
    return {threadId,observedAt:new Date(now).toISOString(),items,retainedQuestions,questionHistory};
  }
  dismiss(threadId:string,body:CodexInteractionDismiss):Promise<CodexInteractionDismissResult>{
    return this.mutate(threadId,async()=>{
      if(!this.options.dismissals)throw error(503,'此主机暂不支持忽略问题。');
      if(!Array.isArray(body.requestIds)||!body.requestIds.length||body.requestIds.length>100||new Set(body.requestIds).size!==body.requestIds.length)throw error(400,'请选择最多 100 个不同的问题。');
      const {history,identities}=await this.prompts(threadId);
      const items=body.requestIds.map(requestId=>{
        const prompt=history.find(item=>item.id===requestId);
        let status:CodexInteractionDismissResult['items'][number]['status']='unavailable';
        if(prompt?.state==='answered')status='already-resolved';
        else if(prompt?.canIgnore&&identities.has(requestId)){
          if(body.restore)this.options.dismissals!.restore(identities.get(requestId)!);
          else this.options.dismissals!.ignore(identities.get(requestId)!);
          status=body.restore?'restored':'ignored';
        }
        return {requestId,status};
      });
      return {threadId,nativePanel:'unsupported',items};
    });
  }
  answer(threadId:string,body:CodexInteractionAnswer):Promise<CodexInteractionResult>{
    return new Promise((resolve,reject)=>{
      // A durable host receipt releases HTTP, while the original serialized
      // operation still completes delivery and steering exactly once.
      void this.mutate(threadId,()=>this.answerLocked(threadId,body,record=>{
        if(record.status==='submitting')resolve({threadId,requestId:body.requestId,status:'pending'});
      })).then(resolve,reject);
    });
  }
  private async answerLocked(threadId:string,body:CodexInteractionAnswer,onPrepared?:(record:CodexDelivery)=>void):Promise<CodexInteractionResult>{
    const prompt=(await this.prompts(threadId)).history.find(item=>item.id===body.requestId);
    if(!prompt||prompt.state==='unavailable'||prompt.state==='ignored')throw Object.assign(error(409,'此问题已回答、不可用或已改变，请刷新会话。'),{questionState:'unavailable'});
    const existing=this.options.receipts.get(deliveryId(prompt.id));
    const priorReplies=existing?parseAsyncQuestionReply(existing.text)??[]:[];
    // Confirm an identical retry without ever sending a second answer.
    if(prompt.state==='answered'||prompt.state==='pending'){
      if(body.decision===undefined&&body.answers&&priorReplies.length===Object.keys(body.answers).length&&priorReplies.length>0&&priorReplies.every(reply=>Array.isArray(body.answers![reply.questionItemId])&&body.answers![reply.questionItemId].length===1&&body.answers![reply.questionItemId][0]===reply.answer))return {threadId,requestId:body.requestId,status:prompt.state==='answered'?'resolved':'pending'};
      throw Object.assign(error(409,'此问题已有回答，请刷新核对。'),{questionState:prompt.state==='answered'?'answered':'pending'});
    }
    const questions=prompt.questions!.filter(q=>!Object.hasOwn(prompt.answers??{},q.id));
    const answers=body.answers;
    if(body.decision!==undefined||!answers||Object.keys(answers).length!==questions.length||Object.keys(answers).some(id=>!questions.some(q=>q.id===id)))throw error(400,'请回答当前显示的问题。');
    const replies=questions.map(q=>{
      const values=answers[q.id];
      if(!Array.isArray(values)||values.length!==1||typeof values[0]!=='string'||!values[0].trim()||values[0].length>12000)throw error(400,'请输入或选择一个有效回答。');
      return {questionItemId:q.id,question:q.question,answer:values[0]};
    });
    const requestId=deliveryId(prompt.id);
    const text='<send_user_message_question_reply>\n'+JSON.stringify(replies)+'\n</send_user_message_question_reply>';
    const prior=this.options.receipts.get(requestId);
    if(prior&&prior.text!==text)throw error(409,'此问题已有另一份回答在同步，请先刷新核对。');
    if(prior?.status==='cancelled')throw error(409,'这次回答已撤回，请在 Codex 原会话中继续回答。');
    let delivery=prior&&!(prior.status==='failed'&&!prior.queueId&&!prior.turnId)?prior:await this.options.delivery.send(threadId,{requestId,text},onPrepared);
    if(delivery.status==='failed')throw error(409,delivery.error||'回答暂未送达，请稍后重试。');
    if(delivery.status==='queued'&&delivery.queueId){
      try {
        const queue=await this.options.delivery.queue(threadId);
        const item=queue.items.find(item=>item.id===delivery.queueId&&item.clientUserMessageId===requestId);
        if(queue.canSteer&&item?.canSteer)await this.options.delivery.actOnQueue(threadId,{queueId:item.id,action:'steer',expectedTurnId:queue.activeTurnId,revision:item.revision});
      } catch { /* A retained queue or an uncertain receipt is not a lost answer. */ }
      delivery=this.options.receipts.get(requestId)??delivery;
    }
    return {threadId,requestId:body.requestId,status:accepted.has(delivery.status)?'resolved':'pending'};
  }
}
