import type {CodexInteraction,CodexInteractionView,CodexInteractionResult,CodexInteractionSubmission} from '../shared/codex-interactions';

type Attempt={item:CodexInteraction;clientRequestId:string;action:'answer'|'ignore'|'restore';state:'sending'|'accepted'|'resolved'|'failed'|'uncertain'|'ignored'|'restored';inFlight:boolean;after:number;error?:string;hostAccepted?:boolean;hostRecovery?:boolean};
/** Page-only intent, owned by the scoped source monitor, never proof of delivery. */
export class ControlSubmissions {
 private attempts=new Map<string,Attempt>();
 constructor(private threadId:string){}
 get size(){return this.attempts.size;}
 canBegin(item:CodexInteraction,action:Attempt['action']='answer'){
  const previous=this.attempts.get(item.id);
  return item.threadId===this.threadId&&(!previous||!previous.inFlight&&(['failed','ignored','restored'].includes(previous.state)||action==='ignore'&&previous.state==='uncertain'&&previous.item.deliveryStatus==='delivery_unknown'&&item.canIgnore===true));
 }
 begin(item:CodexInteraction,after:number,clientRequestId=crypto.randomUUID(),action:Attempt['action']='answer'):Attempt|undefined {
  if(!this.canBegin(item,action))return;
  const attempt:Attempt={item,clientRequestId,action,state:'sending',inFlight:true,after};this.attempts.set(item.id,attempt);return attempt;
 }
 accept(attempt:Attempt,status:CodexInteractionResult['status']){
  if(this.attempts.get(attempt.item.id)!==attempt)return;
  attempt.inFlight=false;if(attempt.state==='sending')attempt.state=status==='resolved'?'resolved':'accepted';
 }
 recover(attempt:Attempt,result:CodexInteractionSubmission){
  if(this.attempts.get(attempt.item.id)!==attempt||result.threadId!==this.threadId||result.questionId!==attempt.item.id||result.clientRequestId!==attempt.clientRequestId||result.action&&result.action!==attempt.action)return;
  attempt.inFlight=false;
  if(attempt.hostAccepted||attempt.hostRecovery)return;
  if(result.questionState==='answered'||result.questionState==='unavailable')attempt.state='resolved';
  else if(result.questionState==='pending')attempt.state='accepted';
  else if(result.status==='resolved')attempt.state=result.dismissStatus==='ignored'?'ignored':result.dismissStatus==='restored'?'restored':'resolved';
  else if(result.status==='accepted')attempt.state='accepted';
  else if(result.status==='failed'){attempt.state='failed';attempt.error='此提交已失败，你的选择已保留。';}
 }
 reject(attempt:Attempt,error:string,definite:boolean,after:number){
  if(this.attempts.get(attempt.item.id)!==attempt)return;
  attempt.inFlight=false;
  // A host failure observed while POST was outstanding is stronger than a lost response.
  if(attempt.state==='failed'||attempt.hostAccepted)return;
  Object.assign(attempt,{state:definite?'failed':'uncertain',after,error});
 }
 observe(view:CodexInteractionView,generation:number){
  if(view.threadId!==this.threadId)return;
  const items=new Map([...(view.items??[]),...(view.retainedQuestions??[]),...(view.questionHistory??[])].map(item=>[item.id,item]));
  for(const [id,attempt] of this.attempts){
   if(generation<=attempt.after)continue;
   const item=items.get(id);
   if(!item||item.state==='answered'||item.state==='ignored'||item.state==='unavailable'){
    // An ignored snapshot is the starting state of a restore, not its receipt.
    if(attempt.action==='restore'&&item?.state==='ignored')continue;
    if(!attempt.inFlight)this.attempts.delete(id);
    else {attempt.state=attempt.action==='ignore'&&item?.state==='ignored'?'ignored':'resolved';attempt.hostAccepted=true;}
    continue;
   }
   if(attempt.action==='restore'&&item.state==='unanswered'&&!item.responding){attempt.state='restored';attempt.hostAccepted=true;}
   if(attempt.action!=='answer')continue;
   if(item.deliveryStatus==='submitting'||item.deliveryStatus==='queued'){
    attempt.state='accepted';attempt.hostAccepted=true;attempt.hostRecovery=false;
   }else if((item.deliveryStatus==='failed'||item.deliveryStatus==='delivery_unknown')&&(!attempt.inFlight||item.deliveryStatus!==attempt.item.deliveryStatus)){
    attempt.state=item.deliveryStatus==='failed'?'failed':'uncertain';attempt.hostAccepted=false;attempt.hostRecovery=true;attempt.error=item.detail;attempt.item=item;attempt.after=generation;
   }else if((attempt.state==='uncertain'||attempt.state==='accepted')&&!attempt.inFlight&&item.responding===false&&(!item.state||item.state==='unanswered')){
    attempt.state='failed';attempt.error='这次提交未获主机确认，回答已保留；请重新提交。';
   }
  }
 }
 project(view:CodexInteractionView):CodexInteractionView {
  if(!this.attempts.size||view.threadId!==this.threadId)return view;
  const present=new Set<string>();
  const project=(items:CodexInteraction[])=>items.flatMap(item=>{
   present.add(item.id);const attempt=this.attempts.get(item.id);if(!attempt)return [item];
   if(['sending','accepted','resolved'].includes(attempt.state))return [];
   if(attempt.state==='ignored'||attempt.state==='restored')return [{...item,state:attempt.state==='ignored'?'ignored' as const:'unanswered' as const,responding:false}];
   const failed=attempt.state==='failed';
   return [{...item,state:attempt.action==='restore'?'ignored' as const:failed?'unanswered' as const:'pending' as const,responding:!failed,canIgnore:failed||attempt.item.deliveryStatus==='delivery_unknown'?item.canIgnore:false,deliveryStatus:failed?'failed' as const:'delivery_unknown' as const,detail:attempt.error??(failed?'提交失败，回答已保留。':'提交结果未知；不会自动重发。')}];
  });
  const result={...view,items:project(view.items),retainedQuestions:view.retainedQuestions&&project(view.retainedQuestions),questionHistory:view.questionHistory&&project(view.questionHistory)};
  for(const attempt of this.attempts.values())if(!present.has(attempt.item.id)&&['failed','uncertain'].includes(attempt.state))result.items.push(...project([attempt.item]));
  return result;
 }
}
