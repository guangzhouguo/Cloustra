import { expect, it } from 'vitest';
import type { CodexDelivery } from '../shared/codex-sync';
import { CodexDrafts, WorkspaceSubmissions, dispatchCodexMessage, isNativeDeliverySettled, validateCodexDeliveries } from './codex-sync';

function delivery(threadId: string, requestId: string, text = '你好'): CodexDelivery {
  return { id: 'delivery-1', requestId, threadId, text, status: 'accepted', turnId: 'turn-1', createdAt: '2026-10-09T00:00:00Z', updatedAt: '2026-10-09T00:00:00Z', error: null };
}
it('separates the submitted image from the editable next draft before acknowledgement',()=>{
 const drafts=new CodexDrafts();drafts.edit('daily','你好');
 drafts.beginImageUpload('daily',{id:'image',name:'first.png',previewUrl:'blob:first'});
 drafts.completeImageUpload('daily','image',{id:'uploaded',name:'first.png',mimeType:'image/png',size:1,path:'/fixture/first.png',createdAt:''} as any);
 const sent=drafts.begin('daily','request-1');drafts.present(sent);
 expect(drafts.get('daily')).toMatchObject({text:'',images:[],files:[],pending:false});
 drafts.edit('daily','下一条要求');
 drafts.accept(sent,{...delivery('daily','request-1'),attachmentIds:['uploaded']});
 expect(drafts.get('daily')).toMatchObject({text:'下一条要求',images:[],pending:false});
 expect(drafts.begin('daily','request-2').attachmentIds).toBeUndefined();
});
it('restores a detached original draft on failure but never overwrites a newer draft',()=>{
 const drafts=new CodexDrafts();drafts.edit('daily','你好');let sent=drafts.begin('daily','request-1');drafts.present(sent);
 expect(drafts.get('daily').text).toBe('');drafts.fail(sent,'断线',true);
 expect(drafts.get('daily')).toMatchObject({text:'你好',pending:false});
 sent=drafts.begin('daily','ignored-new-id');expect(sent.requestId).toBe('request-1');drafts.present(sent);
 drafts.edit('daily','下一条');drafts.fail(sent,'断线',true);expect(drafts.get('daily').text).toBe('下一条');
});

it('binds an asynchronous submission to its original session and keeps other session drafts', async () => {
  const drafts = new CodexDrafts();
  drafts.edit('daily', '你好');
  const submission = drafts.begin('daily', 'request-1');
  drafts.edit('research', '查找论文');
  const result = await dispatchCodexMessage(submission, async (path, body) => {
    expect(path).toBe('/api/apps/codex/sessions/daily/messages');
    expect(body).toEqual({ requestId: 'request-1', text: '你好' });
    return delivery('daily', 'request-1');
  });
  drafts.accept(submission, result);
  expect(drafts.get('daily').text).toBe('');
  expect(drafts.get('research').text).toBe('查找论文');
});

it('retains the request ID after a lost acknowledgement, and never resends automatically', () => {
  const drafts = new CodexDrafts();
  drafts.edit('daily', '你好');
  const first = drafts.begin('daily', 'request-1');
  expect(() => drafts.begin('daily', 'duplicate')).toThrow();
  drafts.fail(first, '连接中断');
  expect(drafts.get('daily')).toMatchObject({ text: '你好', pending: false, error: '连接中断' });
  const retry = drafts.begin('daily', 'request-2');
  expect(retry.requestId).toBe('request-1');
  drafts.fail(retry, '连接中断');
  drafts.edit('daily', '新的要求');
  expect(drafts.begin('daily', 'request-3').requestId).toBe('request-3');
});

it('releases the composer after an exact durable host acknowledgement while native delivery remains pending',()=>{
  const drafts=new CodexDrafts();drafts.edit('daily','你好');
  const submission=drafts.begin('daily','request-1');
  const prepared={...delivery('daily','request-1'),status:'submitting' as const,turnId:null,queueId:null};
  drafts.accept(submission,prepared);
  expect(drafts.get('daily')).toMatchObject({text:'',pending:false,attempt:null,error:''});
  expect(isNativeDeliverySettled(prepared)).toBe(false);
  drafts.edit('daily','下一条要求');
  expect(drafts.begin('daily','request-2').requestId).toBe('request-2');
});

it('does not clear a draft edited while its earlier message was being sent', () => {
  const drafts = new CodexDrafts();
  drafts.edit('daily', '你好');
  const submission = drafts.begin('daily', 'request-1');
  drafts.edit('daily', '下一条要求');
  drafts.accept(submission, delivery('daily', 'request-1'));
  expect(drafts.get('daily')).toMatchObject({ text: '下一条要求', pending: false });
});

it('keeps a changed-and-restored draft and an uncertain delivery for explicit review', () => {
  const drafts = new CodexDrafts();
  drafts.edit('daily', '你好');
  const submission = drafts.begin('daily', 'request-1');
  drafts.edit('daily', '你好！'); drafts.edit('daily', '你好');
  drafts.accept(submission, delivery('daily', 'request-1'));
  expect(drafts.get('daily').text).toBe('你好');
  const next = drafts.begin('daily', 'request-2');
  drafts.accept(next, { ...delivery('daily', 'request-2'), status: 'delivery_unknown', error: '发送结果未知' });
  expect(drafts.get('daily')).toMatchObject({ text: '你好', pending: false, error: '发送结果未知' });
  expect(drafts.begin('daily', 'request-3').requestId).toBe('request-2');
});

it('refuses empty messages and mismatched dispatch acknowledgements', async () => {
  const drafts = new CodexDrafts();
  expect(() => drafts.begin('daily', 'request-1')).toThrow();
  drafts.edit('daily', '你好');
  const submission = drafts.begin('daily', 'request-1');
  await expect(dispatchCodexMessage(submission, async () => delivery('different-session', 'request-1'))).rejects.toThrow('不匹配');
  await expect(dispatchCodexMessage(submission, async () => delivery('daily', 'wrong-request'))).rejects.toThrow('不匹配');
  await expect(dispatchCodexMessage(submission, async () => delivery('daily', 'request-1', 'different message'))).rejects.toThrow('不匹配');
  expect(drafts.get('daily').text).toBe('你好');
});

it('rejects another session’s delivery history instead of displaying its state', () => {
  expect(validateCodexDeliveries('daily', [delivery('daily', 'request-1')])).toHaveLength(1);
  expect(() => validateCodexDeliveries('daily', [delivery('other', 'request-1')])).toThrow('不匹配');
});

const picture = (id: string) => ({ id, name: `${id}.png`, mimeType: 'image/png', size: 1024, url: `/api/codex-images/${id}` });
const pendingPicture = (id: string) => ({ id, name: `${id}.png`, previewUrl: `blob:${id}` });

it('keeps uploads in the originating session and preserves selected image order when they finish out of order', () => {
  const drafts = new CodexDrafts();
  drafts.beginImageUpload('daily', pendingPicture('first'));
  drafts.beginImageUpload('daily', pendingPicture('second'));
  drafts.edit('research', 'another draft');
  drafts.completeImageUpload('daily', 'second', picture('two'));
  expect(() => drafts.begin('daily', 'request-1')).toThrow('上传');
  drafts.completeImageUpload('daily', 'first', picture('one'));
  const submission = drafts.begin('daily', 'request-1');
  expect(submission.text).toBe('');
  expect(submission.attachmentIds).toEqual(['one', 'two']);
  expect(drafts.get('research').images).toEqual([]);
  expect(drafts.get('research').text).toBe('another draft');
});

it('ignores an upload completion after its thumbnail was removed and counts uploading pictures toward the ten-image limit', () => {
  const drafts = new CodexDrafts();
  for (let n = 0; n < 10; n++) drafts.beginImageUpload('daily', pendingPicture(String(n)));
  expect(() => drafts.beginImageUpload('daily', pendingPicture('extra'))).toThrow('10');
  drafts.removeImage('daily', '0');
  drafts.completeImageUpload('daily', '0', picture('removed'));
  expect(drafts.get('daily').images).toHaveLength(9);
  expect(drafts.get('daily').images.some(image => image.attachment?.id === 'removed')).toBe(false);
});

it('keeps failed uploads visible and never sends a partial set of intended pictures', () => {
  const drafts = new CodexDrafts();
  drafts.edit('daily', '看这两张图');
  drafts.beginImageUpload('daily', pendingPicture('one'));
  drafts.beginImageUpload('daily', pendingPicture('two'));
  drafts.completeImageUpload('daily', 'one', picture('ready'));
  drafts.failImageUpload('daily', 'two', '连接中断');
  expect(drafts.get('daily').images[1]).toMatchObject({ state: 'failed', error: '连接中断', previewUrl: 'blob:two' });
  expect(() => drafts.begin('daily', 'request-1')).toThrow('失败');
  drafts.removeImage('daily', 'two');
  expect(drafts.begin('daily', 'request-2').attachmentIds).toEqual(['ready']);
});

it('reuses a failed send only when both text and ordered picture IDs match', () => {
  const drafts = new CodexDrafts();
  drafts.beginImageUpload('daily', pendingPicture('first'));
  drafts.completeImageUpload('daily', 'first', picture('one'));
  const first = drafts.begin('daily', 'request-1');
  drafts.fail(first, 'lost ack');
  const same = drafts.begin('daily', 'request-2');
  expect(same.requestId).toBe('request-1');
  drafts.fail(same, 'lost ack');
  drafts.removeImage('daily', 'first');
  drafts.beginImageUpload('daily', pendingPicture('next'));
  drafts.completeImageUpload('daily', 'next', picture('two'));
  expect(drafts.begin('daily', 'request-3').requestId).toBe('request-3');
  expect(first.attachmentIds).toEqual(['one']);
});

it('binds an image-only dispatch acknowledgement to the exact ordered picture IDs', async () => {
  const drafts = new CodexDrafts();
  for (const id of ['one', 'two']) {
    drafts.beginImageUpload('daily', pendingPicture(id));
    drafts.completeImageUpload('daily', id, picture(id));
  }
  const submission = drafts.begin('daily', 'request-1');
  await expect(dispatchCodexMessage(submission, async () => delivery('daily', 'request-1', ''))).rejects.toThrow('不匹配');
  await expect(dispatchCodexMessage(submission, async () => ({ ...delivery('daily', 'request-1', ''), attachmentIds: ['two', 'one'] }))).rejects.toThrow('不匹配');
  const result = await dispatchCodexMessage(submission, async (_path, body) => {
    expect(body).toEqual({ requestId: 'request-1', text: '', attachmentIds: ['one', 'two'] });
    return { ...delivery('daily', 'request-1', ''), attachmentIds: ['one', 'two'] };
  });
  drafts.accept(submission, result);
  expect(drafts.get('daily').images).toEqual([]);
});

it('does not clear newly selected pictures when an older text send succeeds', () => {
  const drafts = new CodexDrafts();
  drafts.edit('daily', '你好');
  const submission = drafts.begin('daily', 'request-1');
  drafts.beginImageUpload('daily', pendingPicture('new'));
  drafts.accept(submission, delivery('daily', 'request-1'));
  expect(drafts.get('daily').images).toHaveLength(1);
  drafts.completeImageUpload('daily', 'new', picture('new-ready'));
  expect(drafts.get('daily').images[0].attachment?.id).toBe('new-ready');
});

it('rejects empty, oversized or non-image picks before reserving upload slots', async () => {
  const { validateCodexImageFiles } = await import('./codex-sync');
  expect(validateCodexImageFiles([{ name: 'photo.jpg', type: 'image/jpeg', size: 20 * 1024 * 1024 }], 9)).toBeNull();
  expect(validateCodexImageFiles([{ name: 'photo.png', type: '', size: 1 }], 0)).toBeNull();
  expect(validateCodexImageFiles([{ name: 'photo.jpg', type: 'image/jpeg', size: 20 * 1024 * 1024 + 1 }], 0)).toContain('20');
  expect(validateCodexImageFiles([{ name: 'empty.png', type: 'image/png', size: 0 }], 0)).toContain('空');
  expect(validateCodexImageFiles([{ name: 'photo.jpg', type: 'image/jpeg', size: 1 }], 10)).toContain('10');
  expect(validateCodexImageFiles([{ name: 'document.pdf', type: 'application/pdf', size: 1 }], 0)).toContain('图片');
});

it('treats absent and empty acknowledgement picture arrays identically for text-only sends', () => {
  const drafts = new CodexDrafts();
  drafts.edit('daily', '你好');
  const submission = drafts.begin('daily', 'request-1');
  drafts.accept(submission, { ...delivery('daily', 'request-1'), attachmentIds: [] });
  expect(drafts.get('daily').text).toBe('');
});

it('recovers a lost POST acknowledgement from matching successful delivery polling', () => {
  const drafts = new CodexDrafts();
  drafts.edit('daily', '你好');
  const submission = drafts.begin('daily', 'request-1');
  drafts.fail(submission, '正在核对发送结果');
  expect(drafts.reconcile('daily', [delivery('daily', 'request-1')])).toBe(true);
  expect(drafts.get('daily')).toMatchObject({ text: '', images: [], pending: false, error: '', attempt: null });
});

it('accepts poll confirmation before POST completes and ignores the later transport failure', () => {
  const drafts = new CodexDrafts();
  drafts.edit('daily', '你好');
  const submission = drafts.begin('daily', 'request-1');
  drafts.reconcile('daily', [{ ...delivery('daily', 'request-1'), status: 'queued' }]);
  drafts.fail(submission, 'late network error');
  expect(drafts.get('daily')).toMatchObject({ text: '', pending: false, error: '', attempt: null });
});

it('does not infer delivery when polled identity, text, pictures or status differ', () => {
  const drafts = new CodexDrafts();
  drafts.edit('daily', '你好');
  drafts.beginImageUpload('daily', pendingPicture('picture'));
  drafts.completeImageUpload('daily', 'picture', picture('one'));
  const submission = drafts.begin('daily', 'request-1');
  drafts.fail(submission, '正在核对发送结果');
  const exact = { ...delivery('daily', 'request-1'), attachmentIds: ['one'] };
  for (const wrong of [
    { ...exact, threadId: 'other' }, { ...exact, requestId: 'another-request' }, { ...exact, text: 'different' },
    { ...exact, attachmentIds: [] }, { ...exact, status: 'delivery_unknown' as const },
    { ...exact, status: 'failed' as const }, { ...exact, status: 'submitting' as const },
  ]) {
    expect(drafts.reconcile('daily', [wrong])).toBe(false);
    expect(drafts.get('daily').text).toBe('你好');
    expect(drafts.get('daily').images[0].attachment?.id).toBe('one');
    expect(drafts.get('daily').attempt).toBe(submission);
  }
});

it('preserves later edits and pictures when polling confirms the older submission', () => {
  const drafts = new CodexDrafts();
  drafts.edit('daily', '你好');
  const submission = drafts.begin('daily', 'request-1');
  drafts.fail(submission, '正在核对发送结果');
  drafts.edit('daily', '下一条要求');
  drafts.beginImageUpload('daily', pendingPicture('new'));
  drafts.reconcile('daily', [{ ...delivery('daily', 'request-1'), status: 'completed' }]);
  expect(drafts.get('daily')).toMatchObject({ text: '下一条要求', pending: false, error: '', attempt: null });
  expect(drafts.get('daily').images).toHaveLength(1);
});

it('does not let a delayed successful POST overwrite a newer terminal failure from polling', () => {
  for (const status of ['failed', 'interrupted'] as const) {
    const drafts = new CodexDrafts();
    drafts.edit('daily', '你好');
    const submission = drafts.begin('daily', 'request-1');
    drafts.reconcile('daily', [{ ...delivery('daily', 'request-1'), status, error: '原会话已终止', updatedAt: '2026-10-10T10:01:00Z' }]);
    drafts.accept(submission, { ...delivery('daily', 'request-1'), status: 'running', updatedAt: '2026-10-10T10:00:00Z' });
    expect(drafts.get('daily')).toMatchObject({ text: '你好', error: '原会话已终止', resultStatus: status, attempt: submission });
  }
});

it('allows a newer authoritative success to recover a previously unknown delivery', () => {
  const drafts = new CodexDrafts();
  drafts.edit('daily', '你好');
  const submission = drafts.begin('daily', 'request-1');
  drafts.accept(submission, { ...delivery('daily', 'request-1'), status: 'delivery_unknown', error: '尚未确认', updatedAt: '2026-10-10T10:00:00Z' });
  drafts.reconcile('daily', [{ ...delivery('daily', 'request-1'), status: 'running', updatedAt: '2026-10-10T10:01:00Z' }]);
  expect(drafts.get('daily')).toMatchObject({ text: '', error: '', attempt: null });
});

it('keeps newer polled delivery history when an older POST acknowledgement arrives', async () => {
  const { mergeCodexDelivery } = await import('./codex-sync');
  const latest = { ...delivery('daily', 'request-1'), status: 'failed' as const, updatedAt: '2026-10-10T10:01:00Z', error: '真实失败' };
  const stale = { ...delivery('daily', 'request-1'), status: 'queued' as const, updatedAt: '2026-10-10T10:00:00Z' };
  expect(mergeCodexDelivery([latest], stale)).toEqual([latest]);
  const unknown = { ...latest, status: 'delivery_unknown' as const };
  const recovered = { ...latest, status: 'completed' as const, updatedAt: '2026-10-10T10:02:00Z', error: null };
  expect(mergeCodexDelivery([unknown], recovered)).toEqual([recovered]);
});

it('accepts an explicitly retried submission with a strictly newer queued receipt after an older failed poll', async () => {
  const { mergeCodexDelivery } = await import('./codex-sync');
  const drafts = new CodexDrafts();
  drafts.edit('daily', '你好');
  const first = drafts.begin('daily', 'request-1');
  const failed = { ...delivery('daily', 'request-1'), status: 'failed' as const, error: '尚未提交', updatedAt: '2026-10-10T10:00:00Z' };
  drafts.accept(first, failed);
  const retry = drafts.begin('daily', 'request-2');
  expect(retry.requestId).toBe('request-1');
  drafts.reconcile('daily', [failed]);
  const queued = { ...delivery('daily', 'request-1'), status: 'queued' as const, updatedAt: '2026-10-10T10:01:00Z' };
  drafts.accept(retry, queued);
  expect(drafts.get('daily')).toMatchObject({ text: '', error: '', pending: false, attempt: null });
  expect(mergeCodexDelivery([failed], queued)).toEqual([queued]);
});

it('keeps upload progress bound to its image without changing the draft message revision',()=>{
  const drafts=new CodexDrafts();
  drafts.beginImageUpload('thread-a',{id:'image-a',name:'photo.png',previewUrl:'blob:a'});
  const revision=drafts.get('thread-a').revision;
  drafts.updateImageUploadProgress('thread-a','image-a',{phase:'uploading',loaded:10,total:20});
  expect(drafts.get('thread-a').images[0].progress).toEqual({phase:'uploading',loaded:10,total:20});
  expect(drafts.get('thread-a').revision).toBe(revision);expect(drafts.get('thread-b').images).toEqual([]);
  drafts.removeImage('thread-a','image-a');
  drafts.updateImageUploadProgress('thread-a','image-a',{phase:'processing',loaded:20,total:20});
  expect(drafts.get('thread-a').images).toEqual([]);
});

it('returns a routing failure after host storage to the composer with the original image and request',()=>{
  const drafts=new CodexDrafts();
  drafts.edit('daily','你好');
  drafts.beginImageUpload('daily',{id:'image',name:'photo.png',previewUrl:'blob:photo'});
  drafts.completeImageUpload('daily','image',{id:'uploaded',name:'photo.png'} as any);
  const sent=drafts.begin('daily','request-1');
  drafts.present(sent);
  const receipt={...delivery('daily','request-1'),attachmentIds:['uploaded'],turnId:null,queueId:null};
  drafts.accept(sent,{...receipt,status:'submitting'});
  drafts.reconcile('daily',[{...receipt,status:'failed',error:'切换额度时原请求未发送。'}]);
  expect(drafts.get('daily')).toMatchObject({text:'你好',pending:false,awaitingConfirmation:false,images:[{id:'image'}]});
  expect(drafts.begin('daily','request-2').requestId).toBe('request-1');
});

it('keeps a returned message available when the user is editing a newer draft',()=>{
  const drafts=new CodexDrafts();
  drafts.edit('daily','你好');
  const attempt=drafts.begin('daily','request-1');
  const receipt={...delivery('daily','request-1'),turnId:null,queueId:null};
  drafts.accept(attempt,{...receipt,status:'submitting'});
  drafts.edit('daily','下一条要求');
  drafts.reconcile('daily',[{...receipt,status:'failed',error:'额度路由未送达。'}]);
  expect(drafts.get('daily').text).toBe('下一条要求');
  expect(drafts.unsubmitted('daily')).toMatchObject([{requestId:'request-1',text:'你好'}]);
  drafts.edit('daily','');
  expect(drafts.restoreUnsubmitted('daily','request-1')).toBe(true);
  expect(drafts.begin('daily','request-2').requestId).toBe('request-1');
});

it('returns a stalled handoff as unconfirmed and reconciles a late native receipt once',()=>{
  const drafts=new CodexDrafts();drafts.edit('daily','你好');
  const submission=drafts.begin('daily','request-1');
  const receipt={...delivery('daily','request-1'),turnId:null,queueId:null};
  const start=Date.now();
  drafts.accept(submission,{...receipt,status:'submitting'},start);
  expect(drafts.returnExpired('daily',start+29_999)).toEqual([]);
  expect(drafts.returnExpired('daily',start+30_000)).toEqual(['request-1']);
  expect(drafts.get('daily')).toMatchObject({text:'你好',awaitingConfirmation:true});
  expect(drafts.returnExpired('daily',start+31_000)).toEqual([]);
  drafts.reconcile('daily',[{...receipt,status:'completed',turnId:'turn-1'}]);
  expect(drafts.get('daily')).toMatchObject({text:'',attempt:null,awaitingConfirmation:false});
});

it('does not return a message already admitted to a native turn when that turn fails',()=>{
  const drafts=new CodexDrafts();drafts.edit('daily','你好');
  const submission=drafts.begin('daily','request-1');
  const receipt=delivery('daily','request-1');
  drafts.accept(submission,{...receipt,status:'submitting',turnId:null});
  drafts.reconcile('daily',[{...receipt,status:'failed',error:'模型执行失败。'}]);
  expect(drafts.get('daily').text).toBe('');
  expect(drafts.unsubmitted('daily')).toEqual([]);
});

it.each(['groupQueueBlockedMessage','groupSupplyUnavailableMessage'] as const)('restores a confirmed pool refusal (%s) for a new explicit send',async key=>{
  const refusal=(await import('../shared/brain-inference'))[key];
  const drafts=new CodexDrafts();drafts.edit('daily','你好');
  const submission=drafts.begin('daily','request-1');
  const receipt=delivery('daily','request-1');
  drafts.accept(submission,{...receipt,status:'queued',turnId:null,queueId:'queue-1'});
  drafts.reconcile('daily',[{...receipt,status:'running',queueId:'queue-1'}]);
  drafts.reconcile('daily',[{...receipt,status:'failed',queueId:'queue-1',error:refusal}]);
  expect(drafts.get('daily')).toMatchObject({text:'你好',pending:false,awaitingConfirmation:false});
  expect(drafts.begin('daily','request-2').requestId).toBe('request-2');
});

it('keeps rapid sends separate even when responses arrive in reverse order',async()=>{
  const drafts=new CodexDrafts();
  const submit=async(id:string,text:string)=>{
    drafts.edit('daily',text);
    return drafts.prepare('daily',id,async()=>undefined,()=>{});
  };
  const a=await submit('first','你好'),b=await submit('second','下一条');
  drafts.edit('daily','正在编辑');
  drafts.accept(b,delivery('daily','second','下一条'));
  drafts.fail(a,'未能提交');
  expect(drafts.get('daily')).toMatchObject({text:'正在编辑',pending:false,error:'',attempt:null});
  expect(drafts.unsubmitted('daily')).toMatchObject([{requestId:'first',text:'你好'}]);
  drafts.edit('daily','');
  expect(drafts.restoreUnsubmitted('daily','first')).toBe(true);
  expect(drafts.get('daily')).toMatchObject({text:'你好',error:'未能提交'});
});

it('matches late acknowledgements to a detached request without clearing another draft',async()=>{
  const drafts=new CodexDrafts();drafts.edit('daily','你好');
  const a=await drafts.prepare('daily','first',async()=>undefined,()=>{});
  drafts.edit('daily','new');
  drafts.fail(a,'网络中断',true);
  expect(drafts.unsubmitted('daily')).toHaveLength(1);
  drafts.reconcile('daily',[delivery('daily','first')]);
  expect(drafts.unsubmitted('daily')).toHaveLength(0);
  expect(drafts.get('daily').text).toBe('new');
});

it('keeps a cloud-only refusal recoverable without reviving an accepted local send',async()=>{
  const drafts=new CodexDrafts();drafts.edit('daily','你好');
  const a=await drafts.prepare('daily','first',async()=>undefined,()=>{});
  const cloud={...delivery('daily','first'),id:'cloud:first',turnId:null,status:'queued' as const};
  drafts.accept(a,cloud);
  drafts.reconcile('daily',[{...cloud,status:'failed',error:'拒收'}]);
  expect(drafts.get('daily')).toMatchObject({text:'你好',pending:false,returned:true,error:'拒收'});
  expect(drafts.begin('daily','new-request').requestId).toBe('new-request');
});

it('issues a new cloud id on a manual resend after a definitive refusal',async()=>{
  const drafts=new CodexDrafts();drafts.edit('daily','你好');
  const a=await drafts.prepare('daily','first',async()=>undefined,()=>{});
  drafts.accept(a,{...delivery('daily','first'),id:'cloud:first',turnId:null,status:'failed',error:'拒收'});
  expect(drafts.get('daily')).toMatchObject({text:'你好',returned:true,error:'拒收'});
  expect(drafts.begin('daily','new-request').requestId).toBe('new-request');
});

it('keeps the original snapshot when a lost response is followed by queued and then rejected',async()=>{
  const drafts=new CodexDrafts();drafts.edit('daily','你好');
  const a=await drafts.prepare('daily','first',async()=>undefined,()=>{});
  drafts.edit('daily','new');
  drafts.fail(a,'网络中断',true);
  const queued={...delivery('daily','first'),turnId:null,status:'queued' as const};
  drafts.reconcile('daily',[queued]);
  expect(drafts.unsubmitted('daily')).toHaveLength(0);
  drafts.reconcile('daily',[{...queued,status:'failed',error:'拒收'}]);
  expect(drafts.unsubmitted('daily')).toMatchObject([{requestId:'first',text:'你好'}]);
  expect(drafts.get('daily').text).toBe('new');
});

it('does not revive an old failure poll during retry after undoing a draft edit',async()=>{
  const drafts=new CodexDrafts();drafts.edit('daily','你好');
  const submit=()=>drafts.prepare('daily','first',async()=>undefined,()=>{});
  const rejected={...delivery('daily','first'),turnId:null,status:'failed' as const,error:'拒收'};
  drafts.accept(await submit(),rejected);
  drafts.edit('daily','你好啊');drafts.edit('daily','你好');
  const retry=await submit();
  drafts.reconcile('daily',[rejected]);
  expect(drafts.get('daily')).toMatchObject({text:'',pending:false});
  drafts.accept(retry,{...delivery('daily','first'),updatedAt:'2026-10-09T00:01:00Z'});
  expect(drafts.get('daily').text).toBe('');
  expect(drafts.unsubmitted('daily')).toHaveLength(0);
  expect(drafts.updateTexts(new Set())).toBeNull();
});

it('keeps a separate editable draft until managed submission resolves, even if polling wins',()=>{
 const drafts=new CodexDrafts();drafts.edit('room','你好');
 const sent=drafts.begin('room','first',{agent:'zcode'});drafts.present(sent);
 drafts.edit('room','下一条');
 const row=delivery('room','first');
 drafts.reconcile('room',[{...row,turnId:null,status:'submitting'}]);
 drafts.reconcile('room',[{...row,status:'failed',error:'任务执行失败'}]);
 drafts.fail(sent,'迟到的网络错误',true);
 expect(drafts.unsubmitted('room')).toEqual([]);
 expect(drafts.get('room').text).toBe('下一条');
});

it('detaches an Antigravity draft synchronously and reuses its original request after a lost response',async()=>{
 const drafts=new CodexDrafts(),turns=new WorkspaceSubmissions();
 const room='existing',target={agent:'antigravity' as const,model:'pro'};
 drafts.edit(room,'你好');
 const prepare=(requestId:string)=>drafts.prepare(room,requestId,async()=>undefined,preview=>{
  turns.begin(preview,preview.requestId!==requestId);
 },target);
 const pending=prepare('first');
 expect(drafts.get(room)).toMatchObject({text:'',pending:false,attempt:null});
 expect(turns.stage(room)).toBe('submitting');
 drafts.edit(room,'下一条');
 const sent=await pending;
 turns.failed(room,sent.requestId);
 drafts.fail(sent,'待送达',true);
 expect(drafts.get(room).text).toBe('下一条');
 expect(drafts.unsubmitted(room)).toMatchObject([{requestId:'first',text:'你好',awaitingConfirmation:true}]);
 drafts.edit(room,'');
 expect(drafts.restoreUnsubmitted(room,'first')).toBe(true);
 const retry=prepare('second');
 expect(drafts.get(room).text).toBe('');
 expect(await retry).toMatchObject({...target,text:'你好',requestId:'first'});
 const accepted=delivery(room,'first');
 drafts.reconcile(room,turns.observe(room,[accepted],true));
 drafts.fail(await retry,'迟到的网络错误',true);
 expect(drafts.get(room)).toMatchObject({text:'',attempt:null});
 expect(drafts.unsubmitted(room)).toEqual([]);
});

it('restores the exact managed send once on refusal without replacing the next draft',()=>{
 const drafts=new CodexDrafts();drafts.edit('room','你好');
 const sent=drafts.begin('room','first',{agent:'zcode',model:'local'});drafts.present(sent);
 drafts.edit('room','下一条');
 drafts.accept(sent,{...delivery('room','first'),status:'failed',turnId:null,error:'未连接'});
 expect(drafts.restoreUnsubmitted('room','first')).toBe(false);
 expect(drafts.get('room').text).toBe('下一条');
 drafts.edit('room','');
 expect(drafts.restoreUnsubmitted('room','first')).toBe(true);
 expect(drafts.get('room')).toMatchObject({text:'你好',attempt:{agent:'zcode',model:'local',requestId:'first'}});
 expect(drafts.restoreUnsubmitted('room','first')).toBe(false);
});

it('keeps an accepted managed turn busy across views and ignores old refusals during retry',()=>{
 const turns=new WorkspaceSubmissions();
 const row=delivery('daily','first');
 const input={threadId:row.threadId,requestId:row.requestId,text:row.text,revision:0,agent:'zcode' as const};
 turns.begin(input,true);
 expect(turns.stage('daily')).toBe('submitting');
 expect(turns.stage('other')).toBeUndefined();
 const failed={...row,status:'failed' as const,turnId:null};
 expect(turns.observe('daily',[failed],true)).toEqual([]);
 expect(turns.stage('daily')).toBe('submitting');
 turns.observe('daily',[row],true);
 turns.failed('daily','first');
 expect(turns.stage('daily')).toBe('accepted');
 turns.observe('daily',[{...row,status:'completed'}],true);
 expect(turns.stage('daily')).toBeUndefined();
 turns.begin(input,true);
 turns.observe('daily',[failed]);
 expect(turns.stage('daily')).toBeUndefined();
});
