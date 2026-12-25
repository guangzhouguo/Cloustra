import {expect,it,vi} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import {CodexMessageContinuity} from '../src/client/message-continuity';
import {SessionHistoryPages} from '../src/client/session-history-pages';
import {SessionConversation} from '../src/client/SessionConversation';
import {conversationEntries} from '../src/shared/conversation';
import {offlineSession,visibleCloudMessages,cloudReceipt} from '../src/client/cloud-session';
import {reconcileCodexQueue} from '../src/client/CodexInteractions';
import type {CodexDelivery} from '../src/shared/codex-sync';
const threadId='one';
const receipt:CodexDelivery={id:'delivery',threadId,requestId:'request',text:'修改后的要求',queueId:'queue',status:'accepted',turnId:'turn',createdAt:'2026-10-12T12:00:00Z',updatedAt:'2026-10-12T12:01:00Z',error:null};
const detail=()=>offlineSession({id:threadId,title:'test'});
const queue={threadId,activeTurnId:'turn',canSteer:true,items:[{id:'queue',clientUserMessageId:'request',text:receipt.text,revision:'v',imageCount:0,owned:true,canSteer:true,canDelete:true}]};
it('keeps old unresolved receipts outside recent history until their date is loaded',()=>{
 const messages=new CodexMessageContinuity(),pages=new SessionHistoryPages();
 const old={...receipt,status:'delivery_unknown' as const,turnId:null,createdAt:'2026-12-02T02:34:00Z'};
 const second={...old,id:'second',requestId:'second',createdAt:'2026-12-03T00:43:00Z'};
 messages.observe(threadId,[old,second]);
 const recent={...detail(),historyPage:{before:'older',hasMore:true},items:[{id:'recent',role:'assistant' as const,kind:'agentMessage',text:'Recent reply',timestamp:'2026-12-11T15:35:00Z'}]};
 pages.recent(recent);
 expect(messages.project(pages.detail(recent)).items.map(item=>item.id)).toEqual(['recent']);
 expect(messages.pendingRequestIds(threadId)).toEqual(['request','second']);
 messages.preview({threadId,requestId:'new',text:'New message',revision:0},'2026-12-12T00:00:00Z');
 expect(messages.project(pages.detail(recent)).items.map(item=>item.id)).toEqual(['recent','received:new']);
 pages.older(threadId,'older',{threadId,items:[{id:'earlier',role:'assistant',kind:'agentMessage',text:'Earlier reply',timestamp:'2026-12-01T00:00:00Z'}],nextCursor:'oldest',hasMore:true,observedAt:recent.observedAt});
 expect(messages.project(pages.detail(recent)).items.map(item=>item.id)).toEqual(['earlier','received:request','received:second','recent','received:new']);
});
it('does not reinsert an out-of-page receipt restored from the offline cache',()=>{
 const original=new CodexMessageContinuity();original.observe(threadId,[{...receipt,status:'delivery_unknown',turnId:null}]);
 const cached=original.project(detail()),restored=new CodexMessageContinuity();
 const native={id:'recent',role:'assistant' as const,kind:'agentMessage',text:'Recent reply',timestamp:'2026-12-11T15:35:00Z'};
 expect(restored.project({...cached,items:[...cached.items,native],historyPage:{before:'older',hasMore:true}}).items).toEqual([native]);
 expect(restored.project({...detail(),items:[native],historyPage:{before:null,hasMore:false}}).items.map(item=>item.id)).toEqual(['received:request','recent']);
 expect(restored.project({...detail(),items:[{...native,timestamp:null}],historyPage:{before:'older',hasMore:true}}).items).toHaveLength(2);
});
it('retains an image bridge for a native message at the start of a paged window',()=>{
 const messages=new CodexMessageContinuity(),imageId='55555555-5555-4555-8555-555555555555';
 messages.preview({threadId,requestId:'request',text:receipt.text,revision:0,attachmentIds:[imageId]},'2026-12-11T15:34:59Z');
 messages.observe(threadId,[{...receipt,attachmentIds:[imageId]}]);
 const native={id:'native',role:'user' as const,kind:'userMessage',clientRequestId:'request',text:receipt.text,timestamp:'2026-12-11T15:35:00Z'};
 const projected=messages.project({...detail(),items:[native],historyPage:{before:'older',hasMore:true}});
 expect(projected.items).toHaveLength(1);expect(projected.items[0].images).toHaveLength(1);
});
it('checks accepted steering promptly, stops after its exact native message, and never renews a polling deadline',()=>{
 vi.useFakeTimers();vi.setSystemTime(new Date('2026-11-11T08:20:00Z'));
 try{
  const messages=new CodexMessageContinuity();messages.trackQueue(queue);messages.observe(threadId,[receipt]);
  expect(messages.historyRefreshInterval(threadId,true)).toBe(2000);
  const html=renderToStaticMarkup(<SessionConversation application="codex" items={messages.project(detail()).items}/>);
  expect(html).not.toContain('Codex 已接收');expect(html).not.toContain('等待纳入');
  messages.project({...detail(),items:[{id:'other-native',kind:'userMessage',role:'user',text:receipt.text,clientRequestId:'different-request',timestamp:null}]});
  expect(messages.historyRefreshInterval(threadId,true)).toBe(2000);
  vi.advanceTimersByTime(300000);messages.observe(threadId,[receipt]);
  expect(messages.historyRefreshInterval(threadId,true)).toBe(30000);
  expect(messages.historyRefreshInterval(threadId,false)).toBe(5000);
  messages.acceptQueue(queue,queue.items[0],{threadId,queueId:'queue',status:'steered',turnId:'turn'});
  expect(messages.historyRefreshInterval(threadId,true)).toBe(30000);
  const native={id:'native',kind:'userMessage',role:'user' as const,text:receipt.text,clientRequestId:'request',timestamp:null};
  const displayed=messages.project({...detail(),items:[native]});messages.observe(threadId,[receipt]);
  expect(displayed.items).toEqual([native]);
  expect(renderToStaticMarkup(<SessionConversation application="codex" items={messages.project(displayed).items}/>)).not.toContain('Codex 已接收');
 }finally{vi.useRealTimers();}
});
it('ends fast history checks as soon as the matching native message arrives',()=>{
 const messages=new CodexMessageContinuity();messages.trackQueue(queue);messages.observe(threadId,[receipt]);
 expect(messages.historyRefreshInterval(threadId,true)).toBe(2000);
 messages.project({...detail(),items:[{id:'native',kind:'userMessage',role:'user',text:receipt.text,clientRequestId:'request',timestamp:null}]});
 expect(messages.historyRefreshInterval(threadId,true)).toBe(30000);
});
it('shows outgoing text before a remote receipt without claiming acceptance, then reconciles silently',()=>{
 const messages=new CodexMessageContinuity();
 messages.preview({threadId,requestId:'request',text:receipt.text,revision:0});
 const outgoing=messages.project(detail());expect(outgoing.items.map(item=>item.text)).toEqual([receipt.text]);
 const html=renderToStaticMarkup(<SessionConversation application="codex" items={outgoing.items}/>);
 expect(html).toContain(receipt.text);expect(html).not.toContain('发送中');expect(html).not.toContain('Codex 已接收');
 messages.observe(threadId,[{...receipt,status:'submitting',turnId:null}]);
 const received=renderToStaticMarkup(<SessionConversation application="codex" items={messages.project(detail()).items}/>);
 expect(received).toContain(receipt.text);expect(received).not.toContain('发送中');expect(received).not.toContain('Codex 已接收');
 messages.observe(threadId,[receipt]);
 expect(messages.project({...detail(),items:[{id:'native',role:'user',kind:'userMessage',clientRequestId:'request',text:receipt.text,timestamp:null}]}).items).toHaveLength(1);
 expect(messages.project(offlineSession({id:'two',title:'other'})).items).toEqual([]);
});
it('keeps an uncertain outgoing message visible across cached reload without claiming it was sent',()=>{
 const messages=new CodexMessageContinuity();messages.preview({threadId,requestId:'request',text:receipt.text,revision:0});
 const cache=messages.project(detail()),restored=new CodexMessageContinuity();
 const html=renderToStaticMarkup(<SessionConversation application="codex" items={restored.project(JSON.parse(JSON.stringify(cache))).items}/>);
 expect(html).toContain(receipt.text);expect(html).toContain('送达待确认');expect(html).not.toContain('发送中');expect(html).not.toContain('Codex 已接收');
});
it.each(['queued','delivery_unknown'] as const)('restores a %s ordinary message in history without a local draft',status=>{
 const messages=new CodexMessageContinuity();
 messages.observe(threadId,[{...receipt,status,turnId:null}]);
 const restored=messages.project(detail());
 expect(restored.items).toMatchObject([{role:'user',clientRequestId:receipt.requestId,text:receipt.text}]);
 expect(restored.items[0].receiptPending?.state).toBe(status==='queued'?'received':'confirming');
 const native={id:'native',kind:'userMessage',role:'user' as const,text:receipt.text,clientRequestId:receipt.requestId,timestamp:null};
 expect(messages.project({...detail(),items:[native]}).items).toEqual([native]);
});
it('includes restored confirming messages in receipt recovery even after their original route journal is gone',()=>{
 const original=new CodexMessageContinuity();original.preview({threadId,requestId:'request',text:receipt.text,revision:0});
 const restored=new CodexMessageContinuity();restored.project(JSON.parse(JSON.stringify(original.project(detail()))));
 expect(restored.pendingRequestIds(threadId)).toEqual(['request']);expect(restored.pendingRequestIds('other')).toEqual([]);
 restored.observe(threadId,[{...receipt,status:'running'}]);
 expect(restored.pendingRequestIds(threadId)).toEqual([]);
 expect(renderToStaticMarkup(<SessionConversation application="codex" items={restored.project(detail()).items}/>)).not.toContain('发送中');
});
it('keeps a later authoritative failure visible when a stale submitting snapshot arrives',()=>{
 const messages=new CodexMessageContinuity();messages.preview({threadId,requestId:'request',text:receipt.text,revision:0});
 messages.observe(threadId,[{...receipt,status:'failed',turnId:null,error:'未送达',updatedAt:'2026-10-12T12:02:00Z'}]);
 messages.observe(threadId,[{...receipt,status:'submitting',turnId:null}]);
 const html=renderToStaticMarkup(<SessionConversation application="codex" items={messages.project(detail()).items}/>);
 expect(html).toContain('未发送');expect(html).toContain('未送达');
});
it('shows authoritative uncertainty after storage while ignoring a late transport failure',()=>{
 const messages=new CodexMessageContinuity();messages.preview({threadId,requestId:'request',text:receipt.text,revision:0});
 messages.observe(threadId,[{...receipt,status:'submitting',turnId:null}]);messages.fail(threadId,'request','late connection error',true);
 expect(messages.project(detail()).items[0].receiptPending?.state).toBe('received');
 messages.observe(threadId,[{...receipt,status:'delivery_unknown',turnId:null,updatedAt:'2026-10-12T12:03:00Z'}]);
 expect(messages.project(detail()).items[0].receiptPending?.state).toBe('confirming');
});
it('preserves cloud waiting controls alongside local presentation and reflects later failure/cancellation',()=>{
 const messages=new CodexMessageContinuity();messages.preview({threadId,requestId:'request',text:receipt.text,revision:0});
 const cloud={requestId:'request',threadId,text:receipt.text,status:'waiting',createdAt:1,updatedAt:1,detail:null};
 messages.observe(threadId,[cloudReceipt(cloud)]);
 expect(visibleCloudMessages([cloud],threadId,[],messages.project(detail()))).toHaveLength(1);
 messages.observe(threadId,[cloudReceipt({...cloud,status:'needs_review',updatedAt:2})]);
 expect(messages.project(detail()).items[0].receiptPending?.state).toBe('confirming');
 messages.observe(threadId,[cloudReceipt({...cloud,status:'failed',updatedAt:3,detail:'电脑未接收'})]);
 expect(messages.project(detail()).items[0].receiptPending?.state).toBe('failed');
 messages.observe(threadId,[cloudReceipt({...cloud,status:'cancelled',updatedAt:4})]);expect(messages.project(detail()).items).toHaveLength(0);
});
it('keeps the message visible between native acceptance and delayed history without retaining steering controls',()=>{
 const messages=new CodexMessageContinuity();messages.trackQueue(queue);
 expect(messages.project(detail()).items).toEqual([]);
 messages.observe(threadId,[receipt]);
 expect(reconcileCodexQueue(queue,[receipt],new Set())?.items).toEqual([]);
 expect(visibleCloudMessages([{requestId:'request',threadId,text:receipt.text,status:'delivered',createdAt:0,updatedAt:0,detail:null}],threadId,[receipt],detail())).toEqual([]);
 const pending=messages.project(detail());
 expect(pending.items.map(item=>item.text)).toEqual([receipt.text]);
 const html=renderToStaticMarkup(<SessionConversation application="codex" items={pending.items}/>);
 expect(html).not.toContain('Codex 已接收');expect(html).toContain(receipt.text);expect(html).not.toContain('立即发送</button>');
 const key=conversationEntries(pending.items)[0].key;
 const native={...detail(),items:[{id:'native',clientRequestId:'request',turnId:'turn',kind:'userMessage',role:'user' as const,text:receipt.text,timestamp:receipt.createdAt}]};
 const caughtUp=messages.project(native);
 expect(caughtUp.items).toHaveLength(1);expect(conversationEntries(caughtUp.items)[0].key).toBe(key);
 expect(messages.project(detail()).items).toEqual([]); // A later partial window must not resurrect it.
});
it('moves confirmed steering content into history before the receipt poll returns',()=>{
 const messages=new CodexMessageContinuity();
 messages.acceptQueue(queue,queue.items[0],{threadId,queueId:'queue',status:'steered',turnId:'turn'},'2026-10-12T12:01:00Z');
 expect(messages.project(detail()).items.map(item=>item.text)).toEqual([receipt.text]);
 messages.observe(threadId,[{...receipt,status:'queued',turnId:null}]);
 expect(messages.project(detail()).items).toHaveLength(1);
});
it('distinguishes acknowledged steering from a message actually included in native history',()=>{
 const messages=new CodexMessageContinuity();
 messages.preview({threadId,requestId:'request',text:receipt.text,revision:0});
 messages.acceptQueue(queue,queue.items[0],{threadId,queueId:'queue',status:'steered',turnId:'turn'});
 const waiting=renderToStaticMarkup(<SessionConversation application="codex" items={messages.project(detail()).items}/>);
 expect(waiting).toContain(receipt.text);expect(waiting).not.toContain('Codex 已接收');expect(waiting).not.toContain('等待纳入');
 const native={id:'native',role:'user' as const,kind:'userMessage',clientRequestId:'request',turnId:'turn',text:receipt.text,timestamp:receipt.createdAt};
 const included=renderToStaticMarkup(<SessionConversation application="codex" items={messages.project({...detail(),items:[native]}).items}/>);
 expect(included).not.toContain('Codex 已接收');
 expect(included).toContain(receipt.text);
});
it('stops the steering wait once native text arrives even while its image is still bridged across reload',()=>{
 const messages=new CodexMessageContinuity(),imageId='55555555-5555-4555-8555-555555555555';
 messages.preview({threadId,requestId:'request',text:receipt.text,revision:0,attachmentIds:[imageId]});
 const accepted={...receipt,attachmentIds:[imageId]};messages.observe(threadId,[accepted]);
 const native={id:'native',role:'user' as const,kind:'userMessage',clientRequestId:'request',turnId:'turn',text:receipt.text,timestamp:receipt.createdAt};
 const bridged=messages.project({...detail(),items:[native]});
 const check=(value:ReturnType<typeof detail>)=>{
  expect(value.items[0].images).toHaveLength(1);
  expect(renderToStaticMarkup(<SessionConversation application="codex" items={value.items}/>)).not.toContain('Codex 已接收');
 };
 check(bridged);
 const restored=new CodexMessageContinuity();check(restored.project(JSON.parse(JSON.stringify(bridged))));
 restored.observe(threadId,[{...accepted,status:'completed'}]);check(restored.project(detail()));
 const early=new CodexMessageContinuity();early.preview({threadId,requestId:'request',text:receipt.text,revision:0,attachmentIds:[imageId]});
 check(early.project({...detail(),items:[native]}));early.observe(threadId,[accepted]);check(early.project(detail()));
});
it('matches repeated text by request identity and keeps edited text and image-only requests',()=>{
 const messages=new CodexMessageContinuity();messages.trackQueue({...queue,items:[...queue.items,{...queue.items[0],id:'second',clientUserMessageId:'second',imageCount:1}]});
 messages.observe(threadId,[receipt,{...receipt,id:'two',requestId:'second',queueId:'second',text:'',attachmentIds:['image']}]);
 const snapshot={...detail(),items:[{id:'different',role:'user' as const,kind:'userMessage',text:receipt.text,turnId:'turn',clientRequestId:'different',timestamp:null}]};
 const projected=messages.project(snapshot);expect(projected.items).toHaveLength(3);
 const html=renderToStaticMarkup(<SessionConversation application="codex" items={projected.items}/>);
 expect(html).toContain('1 张图片');
 expect(html).not.toMatch(/此消息没有可读取的文本|已接收/);
});
it('keeps a historic receipt hidden and does not treat an unknown action as acceptance',()=>{
 const messages=new CodexMessageContinuity();messages.observe(threadId,[receipt]);expect(messages.project(detail()).items).toEqual([]);
 messages.trackQueue(queue);
 messages.observe(threadId,[{...receipt,status:'queued',turnId:null}]);
 const pending=messages.project(detail()).items;
 expect(pending).toMatchObject([{clientRequestId:'request',turnId:undefined,receiptPending:{state:'received'}}]);
 messages.acceptQueue(queue,queue.items[0],{threadId,queueId:'queue',status:'unknown'},receipt.updatedAt);expect(messages.project(detail()).items).toEqual(pending);
 messages.observe(threadId,[{...receipt,status:'cancelled',turnId:null}]);messages.observe(threadId,[receipt]);expect(messages.project(detail()).items).toEqual([]);
 expect(messages.project(offlineSession({id:'two',title:'other'})).items).toEqual([]);
});
it('preserves a receipt-backed message in offline cached history across reload until its exact native record arrives',()=>{
 const messages=new CodexMessageContinuity();messages.trackQueue(queue);messages.observe(threadId,[receipt]);
 const cached=messages.project(detail()),restored=new CodexMessageContinuity();
 expect(restored.project(cached).items).toHaveLength(1);
 expect(restored.project(detail()).items).toHaveLength(1);
 const native={...detail(),items:[{...cached.items[0],id:'native',receiptPending:undefined}]};
 expect(restored.project(native).items).toHaveLength(1);
 expect(restored.project(detail()).items).toEqual([]);
});
it('hands an unknown receipt restored after reload to confirmed history without a second visibility gap',()=>{
 const messages=new CodexMessageContinuity();
 messages.observe(threadId,[{...receipt,status:'delivery_unknown',turnId:null}]);
 expect(messages.project(detail()).items).toMatchObject([{clientRequestId:'request',turnId:undefined,receiptPending:{state:'confirming'}}]);
 messages.observe(threadId,[receipt]);
 expect(messages.project(detail()).items.map(item=>item.text)).toEqual([receipt.text]);
});
it('keeps the unresolved host presentation as the only owner after a cloud handoff',()=>{
 const cloud=[{requestId:'request',threadId,text:receipt.text,status:'needs_review',createdAt:0,updatedAt:0,detail:null}];
 expect(visibleCloudMessages(cloud,threadId,[{...receipt,status:'delivery_unknown',turnId:null}],detail())).toEqual([]);
});
it('shows an already uploaded image before native history and restores it after reload',()=>{
 const messages=new CodexMessageContinuity(),attachment='11111111-1111-4111-8111-111111111111';
 messages.trackRequest(threadId,'request',1);messages.observe(threadId,[{...receipt,attachmentIds:[attachment]}]);
 const pending=messages.project(detail());
 expect(pending.items).toHaveLength(1);
 expect(pending.items[0].images).toEqual([{id:attachment,name:'图片 1',url:'/api/attachments/11111111-1111-4111-8111-111111111111'}]);
 const html=renderToStaticMarkup(<SessionConversation application="codex" items={pending.items}/>);
 expect(html).toContain('放大查看 图片 1');expect(html).not.toContain('预览同步中');
 const restored=new CodexMessageContinuity();restored.project(JSON.parse(JSON.stringify(pending)));
 expect(restored.project(detail()).items[0].images).toEqual(pending.items[0].images);
 expect(restored.project(offlineSession({id:'two',title:'other'})).items).toEqual([]);
});
it('shows confirmed Antigravity image-only history without relying on a pending bubble',()=>{
 const id='11111111-1111-4111-8111-111111111111',image={id,name:'Image 1',url:'/api/attachments/'+id};
 const row={id:'native:1',role:'user' as const,kind:'text',timestamp:null,text:'',images:[image],
   clientRequestId:'22222222-2222-4222-8222-222222222222'};
 const render=(application:'antigravity'|'zcode'|'codex',item:typeof row|Omit<typeof row,'clientRequestId'>)=>
   renderToStaticMarkup(<SessionConversation application={application} items={[item]}/>);
 expect(render('antigravity',row)).toContain('放大查看 Image 1');
 const {clientRequestId,...untagged}=row;
 expect(render('antigravity',untagged)).toContain('图片暂不可用');
 expect(render('antigravity',{...row,images:[{...image,id:clientRequestId}]})).toContain('图片暂不可用');
 for(const app of ['codex','zcode'] as const)expect(render(app,row)).toContain('图片暂不可用');
});
it('keeps the uploaded preview until the matching native message also contains its images',()=>{
 const messages=new CodexMessageContinuity();messages.trackRequest(threadId,'request',1);
 messages.observe(threadId,[{...receipt,attachmentIds:['11111111-1111-4111-8111-111111111111']}]);
 const native={...detail(),items:[{id:'native',clientRequestId:'request',turnId:'turn',kind:'userMessage',role:'user' as const,text:receipt.text,timestamp:receipt.createdAt}]};
 const partial=messages.project(native);expect(partial.items).toHaveLength(1);expect(partial.items[0].images).toHaveLength(1);
 const image={id:'native-image',name:'原生图片',url:'/api/session-images/native-token'};
 const complete=messages.project({...native,items:[{...native.items[0],images:[image]}]});
 expect(complete.items).toHaveLength(1);expect(complete.items[0].id).toBe('native');expect(complete.items[0].images).toEqual([image]);
 expect(complete.items[0].receiptPending).toBeUndefined();expect(messages.project(detail()).items).toEqual([]);
});
it('adds uploaded previews when a receipt arrives after steering and rejects non-upload identifiers',()=>{
 const messages=new CodexMessageContinuity();messages.acceptQueue({...queue,items:[{...queue.items[0],imageCount:1}]},{...queue.items[0],imageCount:1},{threadId,queueId:'queue',status:'steered',turnId:'turn'});
 messages.observe(threadId,[{...receipt,attachmentIds:['11111111-1111-4111-8111-111111111111']}]);
 expect(messages.project(detail()).items[0].images).toHaveLength(1);
 const invalid=new CodexMessageContinuity();invalid.trackRequest(threadId,'request',1);invalid.observe(threadId,[{...receipt,attachmentIds:['../../private-file']}]);
 expect(invalid.project(detail()).items[0].images??[]).toEqual([]);
});
it('links previews by exact request and thread even when native history arrives before the receipt',()=>{
 const link=vi.fn(),messages=new CodexMessageContinuity(link),id='11111111-1111-4111-8111-111111111111';
 messages.trackRequest(threadId,'request',1,[id]);
 const item={id:'native',role:'user' as const,kind:'userMessage',text:'same text',clientRequestId:'request',timestamp:null,images:[{id:'image',name:'image',url:'/api/session-images/native'}]};
 messages.project({...offlineSession({id:'another',title:'other'}),items:[item]});
 messages.project({...detail(),items:[{...item,clientRequestId:'another'}]});
 messages.project({...detail(),items:[item,{...item,id:'duplicate'}]});
 messages.project({...detail(),items:[{...item,images:[...item.images,...item.images]}]});
 expect(link).not.toHaveBeenCalled();
 messages.project({...detail(),items:[item]});
 expect(link).toHaveBeenCalledExactlyOnceWith(`/api/attachments/${id}`,'/api/session-images/native');
});

it('updates prepared attachment identities in one outgoing bubble and clears a failed preparation on explicit retry',()=>{
 const messages=new CodexMessageContinuity(),original='11111111-1111-4111-8111-111111111111',prepared='22222222-2222-4222-8222-222222222222';
 const first={threadId,requestId:'preparing',text:'图片',revision:0,attachmentIds:[original]};messages.preview(first);
 messages.fail(threadId,first.requestId,'准备失败',false);expect(messages.project(detail()).items[0].receiptPending?.state).toBe('failed');
 messages.preview(first);expect(messages.project(detail()).items[0].receiptPending?.state).toBe('sending');
 messages.preview({...first,attachmentIds:[prepared]});const result=messages.project(detail());expect(result.items).toHaveLength(1);expect(result.items[0].images?.[0].url).toBe('/api/attachments/'+prepared);expect(result.items[0].receiptPending?.state).toBe('sending');
});

it('bridges only local managed sends, then preserves every native part even if history wins the race',()=>{
 const messages=new CodexMessageContinuity(undefined,'workspace');
 const user={id:'earlier',kind:'userMessage',role:'user' as const,text:receipt.text,timestamp:null};
 const before={...detail(),historyRequestIds:true,items:[user]};
 messages.observe(threadId,[{...receipt,status:'submitting',turnId:null}]);
 expect(messages.project(before)).toBe(before);
 messages.preview({threadId,agent:'zcode',requestId:receipt.requestId,revision:0,text:receipt.text,
   attachmentIds:['55555555-5555-4555-8555-555555555555']},undefined,before);
 messages.observe(threadId,[{...receipt,status:'submitting',turnId:null}]);
 expect(messages.project(before).items.at(-1)?.receiptPending?.state).toBe('sending');
 const other={...user,id:'other'};
 expect(messages.project({...before,items:[user,other]}).items).toHaveLength(3);
 const prompt={...user,id:'new',clientRequestId:receipt.requestId};
 const now={...before,items:[user,other,prompt,{...prompt,id:'photo',text:'photo'}]};
 expect(messages.project(now)).toBe(now);
 messages.observe(threadId,[receipt]);
 expect(messages.project(now).items).toEqual(now.items);
 expect(messages.pendingRequestIds(threadId)).toEqual([]);
});

it('does not infer a legacy managed send from identical old text or a later assistant message',()=>{
 const messages=new CodexMessageContinuity(undefined,'workspace');
 const old={id:'earlier',kind:'userMessage',role:'user' as const,text:receipt.text,timestamp:null};
 const before={...detail(),items:[old]};
 const submission={threadId,agent:'zcode' as const,requestId:receipt.requestId,revision:0,text:receipt.text};
 messages.preview(submission,undefined,before);
 messages.fail(threadId,receipt.requestId,'未发送',false);
 expect(messages.project(before)).toBe(before);
 messages.preview(submission,undefined,before);
 messages.observe(threadId,[receipt]);
 const reply={...old,id:'previous-reply',role:'assistant' as const};
 expect(messages.project({...before,items:[old,reply]}).items).toHaveLength(3);
 const now={...before,items:[old,reply,{...old,id:'new'}]};
 expect(messages.project(now)).toBe(now);
});

it('shows an Antigravity prompt immediately and only once if untagged history arrives before the receipt',()=>{
 const messages=new CodexMessageContinuity(undefined,'workspace');
 const history=detail();
 const old={id:'native:1',kind:'text',role:'user' as const,text:receipt.text,timestamp:null};
 const before={...history,session:{...history.session,provider:'antigravity' as const},items:[old]};
 const submission={threadId,agent:'antigravity' as const,requestId:receipt.requestId,revision:0,text:receipt.text};
 messages.preview(submission,undefined,before);
 expect(messages.project(before).items).toMatchObject([old,{text:receipt.text,receiptPending:{state:'sending'}}]);
 const other={...old,id:'native:2',text:'另一条消息'};
 expect(messages.project({...before,items:[old,other]}).items).toHaveLength(3);
 const prompt={...old,id:'native:3'};
 const now={...before,items:[old,other,prompt]};
 expect(messages.project(now).items).toEqual(now.items);
 // Visibility alone must neither acknowledge the request nor discard a real row.
 expect(messages.pendingRequestIds(threadId)).toEqual([receipt.requestId]);
 expect(messages.project(before).items.at(-1)?.receiptPending?.state).toBe('sending');
 messages.fail(threadId,receipt.requestId,'待送达',true);
 expect(messages.project(now).items).toEqual(now.items);
 expect(messages.project(before).items.at(-1)?.receiptPending?.state).toBe('confirming');
 expect(messages.pendingRequestIds(threadId)).toEqual([receipt.requestId]);
 const repeated={...now,items:[...now.items,{...prompt,id:'native:4'}]};
 expect(messages.project(repeated).items).toEqual(repeated.items);
 messages.observe(threadId,[receipt]);
 expect(messages.project(repeated)).toBe(repeated);
 expect(messages.pendingRequestIds(threadId)).toEqual([]);
});

it('never hides two outstanding Antigravity sends behind a single new history step',()=>{
 const messages=new CodexMessageContinuity(undefined,'workspace');
 const history=detail(),before={...history,session:{...history.session,provider:'antigravity' as const}};
 const submission={threadId,agent:'antigravity' as const,requestId:'first',revision:0,text:receipt.text};
 messages.preview(submission,undefined,before);
 messages.fail(threadId,'first','待送达',true);
 messages.preview({...submission,requestId:'second'},undefined,before);
 const row={id:'native:1',kind:'text',role:'user' as const,text:receipt.text,timestamp:null};
 expect(messages.project({...before,items:[row]}).items).toMatchObject([row,{clientRequestId:'second'}]);
 expect(messages.pendingRequestIds(threadId)).toEqual(['first','second']);
});
