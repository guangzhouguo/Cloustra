import type {CodexDelivery} from '../shared/codex-sync';
import type {CodexQueueActionResult,CodexQueueItem,CodexQueueView} from '../shared/codex-interactions';
import {parseAsyncQuestionReply} from '../shared/codex-interactions';
import type {SessionDetail,SessionItem} from '../shared/types';
import {mergeCodexDelivery,type CodexSubmission} from './codex-sync';

interface TrackedMessage {previousUsers?:Set<string>;imageCount:number;finished:boolean;accepted?:SessionItem;attachmentIds?:readonly string[];receipt?:CodexDelivery;acceptedAt?:number}
/** Presentation only. Never submits, retries, or grants permission to steer. */
export class CodexMessageContinuity {
  version=0;
  acceptanceVersion=0;
  private threads=new Map<string,Map<string,TrackedMessage>>();
  constructor(private linkImagePreview?:(from:string,to:string)=>void,private transport:'native'|'workspace'='native'){}
  historyRefreshInterval(threadId:string,socketReady:boolean,now=Date.now()):number {
    const awaiting=[...(this.threads.get(threadId)?.values()??[])].some(item=>!item.finished&&!!item.accepted?.turnId&&!item.accepted.receiptPending?.historyConfirmed&&item.acceptedAt!==undefined&&now>=item.acceptedAt&&now-item.acceptedAt<300000);
    return awaiting?2000:socketReady?30000:5000;
  }
  /** Cached optimistic messages must remain discoverable after a reload even
   * when their original transport journal no longer contains the request. */
  pendingRequestIds(threadId:string):string[]{
    return [...(this.threads.get(threadId)??[])].flatMap(([id,item])=>!item.finished&&['sending','confirming'].includes(item.accepted?.receiptPending?.state??'')?[id]:[]);
  }
  /** A restored receipt can be outside the visible page. Keep its date available
   * for bounded gap recovery without displaying it ahead of recent messages. */
  receivedOutsideHistory(threadId:string):SessionItem[]{
    return [...(this.threads.get(threadId)?.values()??[])].flatMap(item=>
      !item.finished&&item.accepted?.receiptPending?.state==='received'&&!item.accepted.receiptPending.historyConfirmed?[item.accepted]:[]);
  }
  private entries(threadId:string){
    let entries=this.threads.get(threadId);
    if(!entries){entries=new Map();this.threads.set(threadId,entries);}
    return entries;
  }
  trackRequest(threadId:string,requestId:string,imageCount=0,attachmentIds?:readonly string[]):void {
    const entries=this.entries(threadId);
    if(!entries.has(requestId))entries.set(requestId,{imageCount,finished:false,attachmentIds});
    else if(attachmentIds&&!entries.get(requestId)!.attachmentIds)entries.get(requestId)!.attachmentIds=attachmentIds;
  }
  preview(submission:CodexSubmission,now=new Date().toISOString(),history?:SessionDetail):void {
    this.trackRequest(submission.threadId,submission.requestId,submission.attachmentIds?.length??0,submission.attachmentIds);
    const tracked=this.entries(submission.threadId).get(submission.requestId)!;
    if(tracked.finished||tracked.accepted?.turnId||tracked.accepted?.receiptPending?.state==='received')return;
    if(this.transport==='workspace'&&history&&!history.historyRequestIds&&!tracked.previousUsers)
      tracked.previousUsers=new Set(history.items.filter(item=>item.role==='user').map(item=>item.id));
    tracked.attachmentIds=submission.attachmentIds;
    this.accept(submission.threadId,submission.requestId,submission.text,undefined,now,tracked.imageCount,submission.attachmentIds?[...submission.attachmentIds]:undefined);
    tracked.accepted={...tracked.accepted!,receiptPending:{imageCount:tracked.imageCount,state:'sending'}};this.version++;
  }
  fail(threadId:string,requestId:string,error:string,uncertain:boolean,authoritative=false):void {
    const tracked=this.entries(threadId).get(requestId);
    if(!tracked?.accepted?.receiptPending?.state||tracked.finished||tracked.accepted.turnId)return;
    // A definite refusal is returned to the editable draft (or its recovery
    // list). Keep the existing history feedback, not a second failed bubble.
    if(this.transport==='workspace'&&!uncertain){
      this.entries(threadId).delete(requestId);this.version++;return;
    }
    const state=uncertain?'confirming':'failed';
    // A late network failure cannot undo a receipt already observed independently.
    if(!authoritative&&uncertain&&tracked.accepted.receiptPending.state==='received')return;
    tracked.accepted={...tracked.accepted,receiptPending:{...tracked.accepted.receiptPending,state,error}};this.version++;
  }
  trackQueue(view:CodexQueueView):void {
    for(const item of view.items)if(item.owned&&item.clientUserMessageId){
      this.trackRequest(view.threadId,item.clientUserMessageId,item.imageCount);
      const tracked=this.entries(view.threadId).get(item.clientUserMessageId);
      // A queue edit updates only its still-pending presentation, never native history.
      if(tracked&&!tracked.finished&&tracked.accepted&&!tracked.accepted.turnId&&tracked.accepted.text!==item.text){tracked.accepted={...tracked.accepted,text:item.text};this.version++;}
    }
  }
  observe(threadId:string,receipts:readonly CodexDelivery[]):void {
    const entries=this.entries(threadId);
    for(const receipt of receipts){
      if(receipt.threadId!==threadId)continue;
      const optimistic=entries.get(receipt.requestId);
      // Only bridge sends made in this workspace. A journal entry on its own
      // could belong to older, untagged history or to a different client.
      if(this.transport==='workspace'&&(!optimistic||receipt.status==='submitting'))continue;
      if(optimistic?.accepted?.receiptPending?.state&&!optimistic.finished){
        if(optimistic.receipt){
          if(!optimistic.receipt.id.startsWith('cloud:')&&receipt.id.startsWith('cloud:'))continue;
          if(optimistic.receipt.id===receipt.id&&mergeCodexDelivery([optimistic.receipt],receipt)[0]!==receipt)continue;
        }
        optimistic.receipt=receipt;
        if(receipt.status==='cancelled'){optimistic.finished=true;this.version++;continue;}
        if(!(this.transport==='workspace'&&receipt.turnId)&&(receipt.status==='failed'||receipt.status==='interrupted'||receipt.status==='delivery_unknown'))this.fail(threadId,receipt.requestId,receipt.error??(receipt.status==='delivery_unknown'?'待送达':'未送达'),receipt.status==='delivery_unknown',true);
        else if(optimistic.accepted.receiptPending.state!=='received'){
          optimistic.accepted={...optimistic.accepted,receiptPending:{imageCount:optimistic.imageCount,state:'received',...(optimistic.accepted.receiptPending.historyConfirmed?{historyConfirmed:true}:{})}};this.version++;
        }
      }
      if(receipt.id.startsWith('cloud:'))continue;
      if(receipt.status==='queued'||receipt.status==='submitting'||receipt.status==='delivery_unknown'&&!receipt.turnId)this.trackRequest(threadId,receipt.requestId,receipt.attachmentIds?.length??0);
      const tracked=entries.get(receipt.requestId);
      if(tracked&&!tracked.attachmentIds&&receipt.attachmentIds)tracked.attachmentIds=receipt.attachmentIds;
      if(!tracked||tracked.finished)continue;
      if(receipt.status==='cancelled'){tracked.finished=true;this.version++;continue;}
      if(!receipt.turnId){
        if(!tracked.accepted&&['queued','submitting','delivery_unknown'].includes(receipt.status)&&!parseAsyncQuestionReply(receipt.text)){
          this.accept(threadId,receipt.requestId,receipt.text,undefined,receipt.createdAt,receipt.attachmentIds?.length??tracked.imageCount,receipt.attachmentIds);
          const item=tracked.accepted!;
          const state=receipt.status==='delivery_unknown'?'confirming':'received';
          tracked.accepted={...item,receiptPending:{imageCount:tracked.imageCount,state}};
          tracked.receipt=receipt;
        }
        continue;
      }
      this.accept(threadId,receipt.requestId,receipt.text,receipt.turnId,receipt.createdAt,receipt.attachmentIds?.length??tracked.imageCount,receipt.attachmentIds);
    }
  }
  acceptQueue(view:CodexQueueView,item:CodexQueueItem,result:CodexQueueActionResult,now=new Date().toISOString()):void {
    if(!item.owned||!item.clientUserMessageId||result.threadId!==view.threadId||result.queueId!==item.id||!['steered','started'].includes(result.status))return;
    this.trackRequest(view.threadId,item.clientUserMessageId,item.imageCount);
    this.accept(view.threadId,item.clientUserMessageId,item.text,result.turnId??undefined,now,item.imageCount);
  }
  private accept(threadId:string,requestId:string,text:string,turnId:string|undefined,time:string,imageCount:number,attachmentIds?:string[]):void {
    const tracked=this.entries(threadId).get(requestId);
    if(!tracked||tracked.finished)return;
    if(turnId&&tracked.acceptedAt===undefined){tracked.acceptedAt=Date.now();this.acceptanceVersion++;this.version++;}
    // These are the existing authenticated uploads, not newly imported copies.
    // Keep them available while the native client writes its own history record.
    const images=attachmentIds?.length?attachmentIds.slice(0,10).flatMap((id,index)=>/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)?[{id,name:`图片 ${index+1}`,url:`/api/attachments/${id}`}]:[]):tracked.accepted?.images;
    if(tracked.accepted?.text===text&&tracked.accepted.turnId===turnId&&tracked.accepted.receiptPending?.imageCount===imageCount&&JSON.stringify(tracked.accepted.images)===JSON.stringify(images))return;
    tracked.imageCount=imageCount;
    this.version++;
    tracked.accepted={id:`received:${requestId}`,clientRequestId:requestId,turnId,role:'user',kind:'userMessage',text,timestamp:tracked.accepted?.timestamp??time,receiptPending:{imageCount,...(tracked.accepted?.receiptPending?.state?{state:'received' as const}:{}),...(tracked.accepted?.receiptPending?.historyConfirmed?{historyConfirmed:true}:{})},...(images?.length?{images}:{})};
  }
  project(detail:SessionDetail):SessionDetail {
    const entries=this.entries(detail.session.id);
    // An already received message in the offline cache survives a reload too.
    for(const item of detail.items)if(item.role==='user'&&item.clientRequestId&&item.receiptPending){
      this.trackRequest(detail.session.id,item.clientRequestId,item.receiptPending.imageCount);
      const tracked=entries.get(item.clientRequestId)!;
      if(!tracked.finished&&!tracked.accepted)tracked.accepted=item.receiptPending.state==='sending'?{...item,receiptPending:{...item.receiptPending,state:'confirming'}}:item;
    }
    const native=detail.items.filter(item=>!item.receiptPending);
    if(this.transport==='workspace'){
      // One native command can contain several text and image parts. Retire
      // only the preview; every original part stays visible in native order.
      for(const item of native)if(item.role==='user'&&item.clientRequestId)
        entries.delete(item.clientRequestId);
      // Old hosts omit request IDs. After acceptance, yield to their next
      // untagged user row without inferring delivery or matching on content.
      for(const [id,tracked] of entries)if(tracked.previousUsers&&tracked.accepted?.turnId&&
        native.some(item=>item.role==='user'&&!item.clientRequestId&&!tracked.previousUsers!.has(item.id)))entries.delete(id);
      if(!entries.size)return detail;
    }
    const awaitingImages=new Set<string>();
    const nativeCounts=new Map<string,number>();
    for(const item of native)if(item.role==='user'&&item.clientRequestId)nativeCounts.set(item.clientRequestId,(nativeCounts.get(item.clientRequestId)??0)+1);
    for(const item of native)if(item.role==='user'&&item.clientRequestId){
      const tracked=entries.get(item.clientRequestId);
      if(tracked){
        // A receipt can still bridge an image after native text has arrived.
        // Preserve that distinction in cached history and late receipt updates.
        if(tracked.accepted?.receiptPending&&!tracked.accepted.receiptPending.historyConfirmed){
          tracked.accepted={...tracked.accepted,receiptPending:{...tracked.accepted.receiptPending,historyConfirmed:true}};this.version++;
        }
        const paths=tracked.attachmentIds?.map(id=>`/api/attachments/${id}`)??tracked.accepted?.images?.map(image=>image.url);
        if(paths?.length&&paths.length===item.images?.length&&nativeCounts.get(item.clientRequestId)===1)
          item.images.forEach((image,index)=>{if(paths[index]&&image.url&&!image.unavailable)this.linkImagePreview?.(paths[index]!,image.url);});
        if(!tracked.finished&&tracked.accepted?.images?.length&&(item.images?.filter(image=>image.url&&!image.unavailable).length??0)<tracked.imageCount)awaitingImages.add(item.clientRequestId);
        else tracked.finished=true;
      }
    }
    // Antigravity can publish the user's step before answering the POST.
    // Match at most one echo per step for this snapshot only. Keep polling
    // the request and retain every native row, including repeated prompts.
    const untagged=detail.session.provider==='antigravity'
      ?native.filter(row=>row.role==='user'&&!row.clientRequestId&&!row.readWarning):undefined;
    const additions=[...entries.values()].flatMap(({finished,accepted,previousUsers})=>{
      if(finished||!accepted)return [];
      if(untagged&&previousUsers&&!accepted.turnId){
        const text=accepted.text.trim();
        const match=untagged.findIndex(row=>!previousUsers.has(row.id)&&(row.sourceText??row.text).trim()===text);
        if(match!==-1){untagged.splice(match,1);return [];}
      }
      return [accepted];
    });
    if(!additions.length&&native.length===detail.items.length)return detail;
    // Receipts outside a paged history window remain tracked, not prepended to
    // recent conversation. Loading their date makes them visible again.
    const historyStart=detail.historyPage?.hasMore?native.reduce((oldest,item)=>{
      const time=Date.parse(item.timestamp??'');
      return Number.isFinite(time)?Math.min(oldest,time):oldest;
    },Infinity):NaN;
    // Keep the native ordering intact. A receipt bridges only missing messages.
    const items=native.filter(item=>!item.clientRequestId||!awaitingImages.has(item.clientRequestId));
    for(const item of additions.sort((a,b)=>Date.parse(a.timestamp??'')-Date.parse(b.timestamp??''))){
      const time=Date.parse(item.timestamp??'');
      if(this.transport==='workspace'){items.push(item);continue;}
      if(Number.isFinite(historyStart)&&time<historyStart&&!awaitingImages.has(item.clientRequestId??''))continue;
      const index=items.findIndex(existing=>Date.parse(existing.timestamp??'')>time);
      if(index<0)items.push(item);else items.splice(index,0,item);
    }
    return {...detail,items};
  }
}
