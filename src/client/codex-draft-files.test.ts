import {expect,it} from 'vitest';
import {CodexDrafts,canSubmitCodexDraft,dispatchCodexMessage} from './codex-sync';
import type {UwDocument} from '../shared/uw-documents';
const doc=(threadId='a',name='report.pdf'):UwDocument=>({id:'doc-1',threadId,name,kind:'pdf',pageCount:1,revision:0,sourcePath:'/private/uw-documents/doc-1/original.pdf',downloadUrl:'/api/documents/doc-1'});
const receipt=(submission:ReturnType<CodexDrafts['begin']>)=>({...submission,attachmentIds:submission.attachmentIds?[...submission.attachmentIds]:undefined,id:'delivery',status:'accepted' as const,turnId:'turn',createdAt:'2026-10-12T00:00:00Z',updatedAt:'2026-10-12T00:00:00Z',error:null});
it('keeps documents in their originating draft and sends actual uploaded paths with the message',async()=>{
  const drafts=new CodexDrafts();drafts.edit('a','帮我看看');drafts.beginFileUpload('a',{id:'one',name:'report.pdf'});
  expect(canSubmitCodexDraft(drafts.get('a'))).toBe(false);expect(()=>drafts.begin('a','early')).toThrow('上传');
  drafts.edit('b','另一条消息');drafts.completeFileUpload('a','one',doc());
  expect(drafts.get('b').files).toEqual([]);expect(canSubmitCodexDraft(drafts.get('a'))).toBe(true);
  const submission=drafts.begin('a','send');expect(submission.text).toContain('帮我看看');expect(submission.text).toContain('[report.pdf](</private/uw-documents/doc-1/original.pdf>)');
  expect(submission.attachmentIds).toBeUndefined();
  const result=await dispatchCodexMessage(submission,async(path,body)=>{expect(path).toContain('/a/messages');expect(body.text).toBe(submission.text);return receipt(submission);});
  drafts.accept(submission,result);expect(drafts.get('a').files).toEqual([]);expect(drafts.get('a').text).toBe('');expect(drafts.get('b').text).toBe('另一条消息');
});
it('allows document-only messages and reuses an uncertain request until its files change',()=>{
  const drafts=new CodexDrafts();drafts.beginFileUpload('a',{id:'one',name:'report.pdf'});drafts.completeFileUpload('a','one',doc());
  const first=drafts.begin('a','first');drafts.fail(first,'lost response',true);
  const retry=drafts.begin('a','retry');expect(retry.requestId).toBe('first');drafts.fail(retry,'failed');
  drafts.removeFile('a','one');expect(canSubmitCodexDraft(drafts.get('a'))).toBe(false);
});
it('ignores completion after removal and rejects cross-session upload results',()=>{
  const drafts=new CodexDrafts();drafts.beginFileUpload('a',{id:'one',name:'report.pdf'});
  expect(()=>drafts.completeFileUpload('a','one',doc('b'))).toThrow('会话');
  drafts.removeFile('a','one');drafts.completeFileUpload('a','one',doc());expect(drafts.get('a').files).toEqual([]);
});
it('blocks failed uploads and preserves changed drafts when an older send completes',()=>{
  const drafts=new CodexDrafts();drafts.beginFileUpload('a',{id:'one',name:'report.pdf'});drafts.failFileUpload('a','one','failed');
  expect(canSubmitCodexDraft(drafts.get('a'))).toBe(false);expect(()=>drafts.begin('a','bad')).toThrow('失败');
  drafts.removeFile('a','one');drafts.beginFileUpload('a',{id:'two',name:'report.pdf'});drafts.completeFileUpload('a','two',doc());
  const sent=drafts.begin('a','send');drafts.edit('a','新的要求');drafts.accept(sent,receipt(sent));
  expect(drafts.get('a').files).toHaveLength(1);expect(drafts.get('a').text).toBe('新的要求');
});

it('retries one failed upload in place, once, in its original session',()=>{
  const drafts=new CodexDrafts(),file=new File(['report'],'report.pdf');
  drafts.edit('a','keep this text');
  drafts.beginFileUpload('a',{id:'one',name:file.name,sourceFile:file});
  drafts.beginFileUpload('a',{id:'two',name:'second.pdf'});
  drafts.completeFileUpload('a','two',doc('a','second.pdf'));
  drafts.failFileUpload('a','one','offline');
  expect(drafts.retryUpload('b','one','file')).toBeUndefined();
  expect(drafts.retryUpload('a','one','image')).toBeUndefined();
  expect(drafts.retryUpload('a','one','file')).toBe(file);
  expect(drafts.retryUpload('a','one','file')).toBeUndefined();
  expect(drafts.get('a').files).toMatchObject([
    {id:'one',state:'uploading',progress:{phase:'queued',loaded:0,total:file.size}},
    {id:'two',state:'ready'}
  ]);
  expect(drafts.get('a').files[0].error).toBeUndefined();
  expect(canSubmitCodexDraft(drafts.get('a'))).toBe(false);
  drafts.failFileUpload('a','one','offline again');
  expect(drafts.retryUpload('a','one','file')).toBe(file);
  drafts.removeFile('a','one');
  drafts.completeFileUpload('a','one',doc());
  expect(drafts.retryUpload('a','one','file')).toBeUndefined();
  expect(drafts.get('a').files.map(f=>f.id)).toEqual(['two']);
  expect(drafts.get('a').text).toBe('keep this text');
});
