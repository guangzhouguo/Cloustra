import {afterEach,expect,it,vi} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {UwChatGptStore} from '../src/server/uw-chatgpt/store';
import {prepareChatContext} from '../src/server/uw-chatgpt/memory';
import type {SessionDialogueSnapshot} from '../src/shared/session-dialogue';

const cleanup:Array<()=>void>=[];afterEach(()=>cleanup.splice(0).forEach(f=>f()));
function fixture(){
 const dir=mkdtempSync(join(tmpdir(),'gpt-memory-')),store=new UwChatGptStore(join(dir,'chat.sqlite'));
 cleanup.push(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
 const main:SessionDialogueSnapshot={sessionId:'a',complete:true,note:'完整',revision:'r1',observedAt:'now',messages:Array.from({length:30},(_,i)=>({id:`m${i}`,role:'user',text:`FACT_${i} ${'中文内容🙂'.repeat(100)}`,timestamp:null}))};
 const complete=vi.fn(async(args:any)=>({text:`SUMMARY_${complete.mock.calls.length}`,model:'test',inputTokens:1,outputTokens:1}));
 const options={main,requests:[],current:'CURRENT_QUESTION',instructions:'DISCUSS_ONLY',store,complete,signal:new AbortController().signal,maxBytes:6000,chunkBytes:2500,summaryBytes:500,recentMain:2,recentChat:2};
 return {store,main,complete,options};
}
it('does not create a discussion when inspecting an unused Session and persists its stable identity when started',()=>{
 const f=fixture();expect(f.store.conversation('a')).toBeNull();expect(f.store.memory('a','main')).toBeNull();
 const first=f.store.ensureConversation('a','Project / Session');
 expect(f.store.ensureConversation('a','Renamed').id).toBe(first.id);
 expect(f.store.conversation('a')?.title).toBe('Renamed');expect(f.store.conversation('b')).toBeNull();
});
it('summarizes all older content in bounded chunks, retains recent originals and reuses a verified checkpoint',async()=>{
 const f=fixture(),before=JSON.stringify(f.main);
 const result=await prepareChatContext(f.options);
 expect(Buffer.byteLength(JSON.stringify(result.input)+f.options.instructions)).toBeLessThanOrEqual(6000);
 expect(result.memory.mainSummarized).toBeGreaterThan(0);expect(result.input.at(-1)?.content).toBe('CURRENT_QUESTION');
 expect(JSON.stringify(result.input)).toContain('FACT_29');expect(JSON.stringify(f.main)).toBe(before);
 const transmitted=f.complete.mock.calls.map(c=>c[0].input.map((m:any)=>m.content).join('')).join('');
 for(let i=0;i<result.memory.mainSummarized;i++)expect(transmitted).toContain(`FACT_${i} `);
 for(const [call] of f.complete.mock.calls)expect(Buffer.byteLength(JSON.stringify(call.input)+call.instructions)).toBeLessThanOrEqual(2500);
 const calls=f.complete.mock.calls.length;await prepareChatContext(f.options);expect(f.complete).toHaveBeenCalledTimes(calls);
});
it('invalidates edited/deleted main history without losing the separately scoped discussion memory',async()=>{
 const f=fixture();await prepareChatContext(f.options);const first=f.store.memory('a','main')!;
 f.main.messages[0]!.text='CORRECTED_RECORD '+ 'new '.repeat(800);
 await prepareChatContext(f.options);expect(f.store.memory('a','main')!.hash).not.toBe(first.hash);
 expect(f.complete.mock.calls.some(c=>JSON.stringify(c[0].input).includes('CORRECTED_RECORD'))).toBe(true);
 f.main.messages=[];const small=await prepareChatContext(f.options);
 expect(small.memory.mainSummarized).toBe(0);expect(JSON.stringify(small.input)).not.toContain('SUMMARY_');
});
it('does not retain overlong or failed summaries, and never truncates the current user message',async()=>{
 const f=fixture();f.complete.mockResolvedValue({text:'X'.repeat(600),model:'test',inputTokens:1,outputTokens:1});
 await expect(prepareChatContext(f.options)).rejects.toThrow('摘要');expect(f.store.memory('a','main')).toBeNull();
 const count=f.complete.mock.calls.length;
 await expect(prepareChatContext({...f.options,current:'Z'.repeat(7000)})).rejects.toThrow('当前问题');
 expect(f.complete).toHaveBeenCalledTimes(count);
});
it('separates Chat history from main summaries and excludes unfinished assistant text',async()=>{
 const f=fixture();f.main.messages=[];
 for(let i=0;i<20;i++){
  const r=f.store.create('a',{requestId:String(i),text:`CHAT_${i} ${'q'.repeat(500)}`},'test');
  f.store.update('a',r.id,{status:i===0?'failed':'completed',reply:i===0?'UNFINISHED_SECRET':'ANSWER_'+i});
 }
 const result=await prepareChatContext({...f.options,requests:f.store.list('a')});
 expect(result.memory.chatSummarized).toBeGreaterThan(0);expect(f.store.memory('a','main')).toBeNull();
 expect(JSON.stringify(f.complete.mock.calls)+JSON.stringify(result.input)).not.toContain('UNFINISHED_SECRET');
 expect(f.store.list('a')).toHaveLength(20);
 const other=await prepareChatContext({...f.options,main:{...f.main,sessionId:'b'}});
 expect(JSON.stringify(other.input)).not.toContain('SUMMARY_');
});
