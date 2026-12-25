import {it,expect} from 'vitest';
import {acknowledgedMainCursor,nativePrompt} from '../src/server/uw-chatgpt/native-history';
import type {SessionDialogueSnapshot,DialogueMessage} from '../src/shared/session-dialogue';
const row=(id:string,text=id):DialogueMessage=>({id,role:'user',text,timestamp:null});
const snapshot=(messages:DialogueMessage[]):SessionDialogueSnapshot=>({sessionId:'app-session',messages,complete:true,note:'',revision:'r',observedAt:'now'});
it('continues one discussion with only the main dialogue delta and then no main context when unchanged',()=>{
 const first=nativePrompt(snapshot([row('old','OLD_FACT')]),[],'r1','question1');
 const second=nativePrompt(snapshot([{...row('old','OLD_FACT'),timestamp:'new',revision:9},row('new','NEW_FACT')]),first.hashes,'r2','question2',null,first.cursor);
 expect(second.prompt).toContain('NEW_FACT');expect(second.prompt).not.toContain('OLD_FACT');
 const third=nativePrompt(snapshot([row('old','OLD_FACT'),row('new','NEW_FACT')]),second.hashes,'r3','question3',null,second.cursor);
 expect(third.prompt).not.toContain('OLD_FACT');expect(third.prompt).not.toContain('NEW_FACT');
 expect(third.prompt).not.toContain('主会话的');expect(third.prompt).toContain('question3');
 expect(first.prompt).toContain('【UW 会话 app-session】');expect(second.prompt).toContain('【UW 会话 app-session】');
 expect(third.prompt).toContain('【UW 消息回执 r3】');expect(third.prompt).not.toContain('【UW 讨论 r3】');
 expect(second.includedCount).toBe(1);expect(third.includedCount).toBe(0);
});
it('does not replay known rows after backfill or a temporarily shorter snapshot, but sends edited content',()=>{
 const first=nativePrompt(snapshot([row('one'),row('two')]),[],'r1','q');
 const next=nativePrompt(snapshot([row('older'),row('one'),row('two')]),first.hashes,'r2','q',null,first.cursor);
 expect(next.includedCount).toBe(1);
 const short=nativePrompt(snapshot([row('two')]),next.hashes,'r3','q',null,next.cursor);
 expect(short.includedCount).toBe(0);
 const edited=nativePrompt(snapshot([row('older'),row('one'),row('two','CORRECTION')]),short.hashes,'r4','q',null,short.cursor);
 expect(edited.includedCount).toBe(1);expect(edited.prompt).toContain('CORRECTION');
});
it('summarizes only a large new range, preserving recent original messages within the transport budget',()=>{
 const first=nativePrompt(snapshot([row('old','DO_NOT_REPEAT')]),[],'r1','q');
 const added=Array.from({length:99},(_,i)=>row('added-'+i,`NEW_${i} `+'细节'.repeat(150)));
 const next=nativePrompt(snapshot([row('old','DO_NOT_REPEAT'),...added]),first.hashes,'r2','CURRENT_QUESTION',null,first.cursor);
 expect(next.prompt).not.toContain('DO_NOT_REPEAT');expect(next.prompt).toContain('新增对话摘要');
 expect(next.prompt).toContain('NEW_0');expect(next.prompt).toContain('NEW_98');
 expect(next.includedCount).toBe(99);expect(Buffer.byteLength(next.prompt)).toBeLessThan(55000);
});
it('migrates old acknowledged hashes using the saved snapshot before read metadata changes',()=>{
 const old=snapshot([row('old','ALREADY_SENT')]),legacy=nativePrompt(old,[],'r1','q');
 const migrated=acknowledgedMainCursor(old,legacy.hashes);
 const next=nativePrompt(snapshot([{...row('old','ALREADY_SENT'),timestamp:'new',revision:3},row('new','ONLY_NEW')]),legacy.hashes,'r2','q',null,migrated);
 expect(next.prompt).not.toContain('ALREADY_SENT');expect(next.prompt).toContain('ONLY_NEW');expect(next.includedCount).toBe(1);
});
it('counts only represented messages when a large history requires sampled excerpts',()=>{
 const result=nativePrompt(snapshot(Array.from({length:500},(_,i)=>row('row-'+i))),[],'first','question');
 expect(result.includedCount).toBe(210);expect(result.changedCount).toBe(500);
 expect(result.prompt).toContain('490 条中摘录 200 条');expect(result.partial).toBe(true);
});
