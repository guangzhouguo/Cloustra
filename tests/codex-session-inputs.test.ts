import {it,expect} from 'vitest';import {CodexDrafts,isCodexRetry,codexSendFailure} from '../src/client/codex-sync';import {ApiTransportError} from '../src/client/api';
const thread='11111111-1111-4111-8111-111111111111',docId='22222222-2222-4222-8222-222222222222',requestId='33333333-3333-4333-8333-333333333333';
function draft(sourcePath='/session/chat-files/file.docx'){const drafts=new CodexDrafts();drafts.edit(thread,'修改文件');drafts.beginFileUpload(thread,{id:'draft',name:'file.docx'});drafts.completeFileUpload(thread,'draft',{id:docId,threadId:thread,name:'file.docx',kind:'file',pageCount:0,revision:0,sourcePath,downloadUrl:''});return drafts;}

function prepareFile(drafts: CodexDrafts, path: string) {
  return drafts.prepare(thread, requestId, async body => ({
    requestId: body.requestId, messageRequestId: body.messageRequestId, attachmentIds: [],
    files: [{documentId: docId, name: 'file.docx', path, digest: 'a'.repeat(64)}],
  }));
}

it.each([
  ['C:\\会话文件\\物理 竞赛.docx', 'D:\\附件快照\\file-0.docx'],
  ['d:/会话文件/物理 竞赛.docx', 'c:/附件快照/file-0.docx'],
])('accepts a Windows upload and sends its exact prepared path (%s)', async (source, frozen) => {
  const drafts = draft(source);
  expect(drafts.get(thread).files[0].state).toBe('ready');
  const submission = await prepareFile(drafts, frozen);
  expect(submission.text).toContain('[file.docx](<' + frozen + '>)');
  expect(submission.text).not.toContain(source);
});

it.each(['', 'relative/file.docx', 'D:file.docx', 'C:\\file.docx:stream', 'C:\\bad>name.docx', '/bad\nname.docx'])(
  'rejects an invalid path at both attachment checks (%j)', async path => {
    expect(() => draft(path)).toThrow('文件上传路径无效');
    const drafts = draft();
    await expect(prepareFile(drafts, path)).rejects.toThrow('附件准备结果与原会话不匹配');
    expect(drafts.get(thread).files[0].state).toBe('ready');
  },
);
it('freezes prepared paths and preserves the exact prepared submission on explicit retry',async()=>{
 const drafts=draft();const submission=(await drafts.prepare(thread,requestId,async body=>({requestId:body.requestId,messageRequestId:body.messageRequestId,attachmentIds:[],files:[{documentId:docId,name:'file.docx',path:'/inputs/frozen.docx',digest:'a'.repeat(64)}]})))!;
 expect(submission.text).toContain('/inputs/frozen.docx');expect(submission.text).not.toContain('/session/chat-files/');drafts.fail(submission,'offline',true);expect(isCodexRetry(drafts.get(thread))).toBe(true);
 const retry=await drafts.prepare(thread,'44444444-4444-4444-8444-444444444444',async()=>{throw Error('Must not prepare again');});expect(retry).toBe(submission);
});
it('abandons a send intent if text changes during preparation',async()=>{
 const drafts=draft();let finish!:(v:any)=>void;const work=drafts.prepare(thread,requestId,body=>new Promise(resolve=>{finish=()=>resolve({requestId:body.requestId,messageRequestId:body.messageRequestId,attachmentIds:[],files:[{documentId:docId,name:'file.docx',path:'/inputs/frozen.docx',digest:'a'.repeat(64)}]});}));
 drafts.edit(thread,'updated text');finish(undefined);await expect(work).rejects.toThrow(/草稿/);expect(drafts.get(thread).text).toBe('updated text');expect(drafts.get(thread).attempt).toBeNull();expect(drafts.get(thread).pending).toBe(false);
});
it('queries the original preparation after an uncertain response instead of posting it again',async()=>{
 const drafts=draft();let original:any;await expect(drafts.prepare(thread,requestId,async body=>{original=body;throw new ApiTransportError('network');})).rejects.toThrow();
 await expect(drafts.prepare(thread,'44444444-4444-4444-8444-444444444444',async(body,lookup)=>{expect(lookup).toBe(true);expect(body).toEqual(original);throw Error('not found yet');})).rejects.toThrow('not found yet');expect(drafts.get(thread).attempt).toBeNull();
});
it('presents an attachment send immediately and preserves a new draft while preparation is pending',async()=>{
 const drafts=draft();let finish!:()=>void,preview:any;
 const work=drafts.prepare(thread,requestId,body=>new Promise(resolve=>{finish=()=>resolve({requestId:body.requestId,messageRequestId:body.messageRequestId,attachmentIds:[],files:[{documentId:docId,name:'file.docx',path:'/inputs/frozen.docx',digest:'a'.repeat(64)}]});}),value=>{preview=value;});
 expect(preview?.requestId).toBe(requestId);expect(drafts.get(thread).text).toBe('');expect(drafts.get(thread).files).toEqual([]);
 drafts.edit(thread,'下一条草稿');finish();const sent=await work;
 expect(sent.text).toContain('/inputs/frozen.docx');expect(drafts.get(thread).text).toBe('下一条草稿');
 drafts.fail(sent,'connection lost',true);expect(drafts.get(thread).text).toBe('下一条草稿');
});
it('restores an immediately presented draft after preparation fails and queries the same preparation on retry',async()=>{
 const drafts=draft();let original:any,preview:any;
 await expect(drafts.prepare(thread,requestId,async body=>{original=body;throw new ApiTransportError('network');},value=>{preview=value;})).rejects.toThrow();
 expect(preview?.requestId).toBe(requestId);expect(drafts.get(thread).text).toBe('修改文件');expect(drafts.get(thread).files).toHaveLength(1);expect(drafts.get(thread).attempt).toBeNull();
 await expect(drafts.prepare(thread,'44444444-4444-4444-8444-444444444444',async(body,lookup)=>{expect(lookup).toBe(true);expect(body).toEqual(original);throw Error('not ready');},value=>{expect(value.requestId).toBe(requestId);})).rejects.toThrow('not ready');
});
it('retains the original unsubmitted preparation separately when a new draft is already being edited',async()=>{
 const drafts=draft();let reject!:(error:Error)=>void,original:any;
 const work=drafts.prepare(thread,requestId,body=>{original=body;return new Promise((_r,no)=>reject=no);},()=>{});const failed=expect(work).rejects.toThrow('network');
 drafts.edit(thread,'下一条草稿');reject(new ApiTransportError('network'));await failed;
 expect(drafts.get(thread).text).toBe('下一条草稿');expect(drafts.unsubmitted(thread)).toHaveLength(1);expect(drafts.restoreUnsubmitted(thread,requestId)).toBe(false);
 drafts.edit(thread,'');expect(drafts.restoreUnsubmitted(thread,requestId)).toBe(true);expect(drafts.get(thread).files).toHaveLength(1);
 await expect(drafts.prepare(thread,'44444444-4444-4444-8444-444444444444',async(body,lookup)=>{expect(lookup).toBe(true);expect(body).toEqual(original);throw Error('not ready');},()=>{})).rejects.toThrow('not ready');
});

it('does not claim an undelivered message is awaiting a send receipt when preparation fails',()=>{
 const error=new ApiTransportError('附件准备暂不可用');expect(codexSendFailure(error,false)).toMatchObject({uncertain:false,message:expect.stringContaining('尚未发送')});expect(codexSendFailure(error,true).uncertain).toBe(true);
});

it('clears prepared M Space files only when the managed session acknowledges the same draft',async()=>{
 const drafts=draft();
 const message=await prepareFile(drafts,'/fixture/frozen.docx');
 expect(()=>drafts.acceptStored(message,{requestId:thread,received:true})).toThrow();
 expect(drafts.get(thread).files).toHaveLength(1);
 drafts.acceptStored(message,{requestId:message.requestId,received:true});
 expect(drafts.get(thread)).toMatchObject({text:'',files:[],pending:false});
});

it.each([true,false])('binds managed retries to the original model and creates a new request for an edited model (files=%s)',async files=>{
 const drafts=files?draft():new CodexDrafts();
 if(!files)drafts.edit(thread,'你好');
 const send=(request:string,model?:string)=>drafts.prepare(thread,request,async body=>({
   requestId:body.requestId,messageRequestId:body.messageRequestId,attachmentIds:[],
   files:[{documentId:docId,name:'file.docx',path:'/inputs/frozen.docx',digest:'a'.repeat(64)}]
 }),undefined,{agent:'zcode',model});
 const first=await send(requestId,'A');
 expect(first).toMatchObject({agent:'zcode',model:'A',requestId});
 drafts.fail(first,'offline',true);
 const lookup=await send('ignored-after-transport-error','B');
 expect(lookup).toBe(first);
 drafts.fail(lookup,'not sent');
 const retry=await send('ignored-on-retry','A');
 expect(retry).toBe(first);
 drafts.fail(retry,'not sent');
 const next='44444444-4444-4444-8444-444444444444';
 const changed=await send(next);
 expect(changed).toMatchObject({agent:'zcode',requestId:next});
 expect(changed.model).toBeUndefined();
});
