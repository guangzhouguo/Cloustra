import {expect,it,vi} from 'vitest';
import {ChatGptDrafts,dispatchChatGpt,validateChatGptView} from '../src/client/uw-chatgpt-client';
it('defaults old hosts to no ordinary creation',()=>{
 const view=validateChatGptView('a',{sessionId:'a',requests:[],native:{mode:'work'}} as any);expect(view.native?.canCreateChat).toBe(false);
});
it('retains an uncertain draft and its request identity through reload within one computer',()=>{
 const saved=new Map<string,string>(),storage={getItem:(key:string)=>saved.get(key)??null,setItem:(key:string,value:string)=>{saved.set(key,value);},removeItem:(key:string)=>{saved.delete(key);}};
 const drafts=new ChatGptDrafts(storage,'computer-a');drafts.edit('a','刷新后仍保留');const attempt=drafts.begin('a','stable-request');drafts.fail(attempt,'结果待核对');
 const reloaded=new ChatGptDrafts(storage,'computer-a');expect(reloaded.get('a').text).toBe('刷新后仍保留');expect(reloaded.begin('a','new-request').requestId).toBe('stable-request');
 expect(new ChatGptDrafts(storage,'computer-b').get('a').text).toBe('');
});
it('keeps request identities after uncertain sends and preserves drafts edited during send',()=>{
 const drafts=new ChatGptDrafts();drafts.edit('a','A');const first=drafts.begin('a','request-a');drafts.edit('b','B');drafts.edit('a','new A');
 drafts.accept(first,{id:'server',sessionId:'a',requestId:'request-a',text:'A'} as any);
 expect(drafts.get('a').text).toBe('new A');expect(drafts.get('b').text).toBe('B');
 const retry=drafts.begin('a','retry');drafts.fail(retry,'network');expect(drafts.begin('a','replacement').requestId).toBe('retry');
});
it('recovers an accepted request after a lost HTTP reply without posting again',async()=>{
 const request={sessionId:'a',requestId:'r',text:'hello'},post=vi.fn(async()=>{throw Error('timeout');}),get=vi.fn(async()=>({sessionId:'a',requests:[{id:'receipt',...request}]} as any));
 expect((await dispatchChatGpt(request,post,get)).id).toBe('receipt');expect(post).toHaveBeenCalledOnce();
});
it('rejects late replies for another session and keeps original draft',()=>{
 const drafts=new ChatGptDrafts();drafts.edit('a','private');const attempt=drafts.begin('a','r');
 expect(()=>drafts.accept(attempt,{sessionId:'b',requestId:'r',text:'private'} as any)).toThrow();expect(drafts.get('a').text).toBe('private');
 expect(()=>validateChatGptView('b',{sessionId:'b',requests:[{sessionId:'a'}]} as any)).toThrow();
});
it('preserves a proven-unsent native draft and uses a new request ID for the next explicit attempt',()=>{
 const drafts=new ChatGptDrafts();drafts.edit('a','保留这条问题');const attempt=drafts.begin('a','first');
 drafts.accept(attempt,{sessionId:'a',requestId:'first',text:attempt.text,status:'failed',source:'native-desktop',nativeDelivery:'not-sent',error:'发送前连接失败。'} as any);
 expect(drafts.get('a')).toMatchObject({text:attempt.text,pending:false,attempt:null,error:'发送前连接失败。'});
 expect(drafts.begin('a','second').requestId).toBe('second');
});
it.each(['not-sent','unknown'] as const)('keeps an unresolved %s delivery draft until a final receipt',delivery=>{
 const drafts=new ChatGptDrafts();drafts.edit('a','keep question');const attempt=drafts.begin('a','first');
 const receipt={sessionId:'a',requestId:'first',text:attempt.text,source:'native-desktop',nativeDelivery:delivery,status:delivery==='not-sent'?'queued':'running'};
 drafts.reconcile({sessionId:'a',requests:[receipt]} as any);
 expect(drafts.get('a')).toMatchObject({text:attempt.text,pending:true,attempt});
 drafts.accept(attempt,{...receipt,nativeDelivery:'not-sent',status:'failed',error:'not sent'} as any);
 expect(drafts.get('a')).toMatchObject({text:attempt.text,pending:false,attempt:null,error:'not sent'});
});
it('settles an interim native receipt only after acceptance and preserves a newer draft',()=>{
 const drafts=new ChatGptDrafts();drafts.edit('a','first question');const attempt=drafts.begin('a','first');
 const receipt={sessionId:'a',requestId:'first',text:attempt.text,source:'native-desktop',nativeDelivery:'unknown',status:'running'};
 drafts.accept(attempt,receipt as any);drafts.edit('a','next question');
 drafts.accept(attempt,{...receipt,nativeDelivery:'accepted'} as any);
 expect(drafts.get('a')).toMatchObject({text:'next question',pending:false,attempt:null});
});

it('places replies from the native app after earlier UW sends and uses refreshed native text',async()=>{
 const {nativeDiscussionRows}=await import('../src/client/uw-native-history');
 const view:any={sessionId:'app',requests:[{id:'r',requestId:'req',source:'native-desktop',text:'UW question',reply:'cached',status:'completed',createdAt:'2026-01-01T00:00:00.000Z'}],native:{history:[{id:'native1',text:'【UW 讨论 req】\nUW question',reply:'updated',status:'completed',startedAt:1767225600,truncated:false},{id:'native2',text:'later phone chat',reply:'later answer',status:'completed',startedAt:1767225601,truncated:false}]}};
 const rows=nativeDiscussionRows(view);expect(rows.map(r=>r.text)).toEqual(['UW question','later phone chat']);expect(rows.map(r=>r.reply)).toEqual(['updated','later answer']);
});
it('keeps interleaved independent-window drafts and request identities when either window closes',()=>{
 const values=new Map<string,string>(),storage={getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>{values.set(key,value);},removeItem:(key:string)=>{values.delete(key);}};
 const a=new ChatGptDrafts(storage,'two-windows'),b=new ChatGptDrafts(storage,'two-windows');a.edit('session-a','A 的草稿');const attempt=a.begin('session-a','request-a');a.fail(attempt,'回执待核对');b.edit('session-b','B 的草稿');
 const reopened=new ChatGptDrafts(storage,'two-windows');expect(reopened.get('session-a')).toMatchObject({text:'A 的草稿',attempt:{requestId:'request-a'}});expect(reopened.get('session-b').text).toBe('B 的草稿');
 a.edit('session-a','');expect(new ChatGptDrafts(storage,'two-windows').get('session-b').text).toBe('B 的草稿');
});
