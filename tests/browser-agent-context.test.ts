import {expect,it} from 'vitest';
import {buildBrowserPrompt,parseBrowserDecision} from '../src/server/browser/driver';
it('accepts a bounded public plan and a plain clarification, rejecting arbitrary extra actions',()=>{
 expect(parseBrowserDecision('{"kind":"plan","steps":["查官网规格","核对两家报价"]}')).toMatchObject({kind:'plan'});
 expect(parseBrowserDecision('{"kind":"present","intent":"clarify","title":"补充信息","summary":"你说的是哪一款？","cards":[]}')).toMatchObject({intent:'clarify'});
 expect(()=>parseBrowserDecision('{"kind":"plan","steps":["a"],"execute":"shell"}')).toThrow();
});
it('retrieves older relevant page evidence while keeping the current page action handles isolated',()=>{
 const observations=Array.from({length:8},(_,i)=>({id:'page-'+i,title:i===0?'100ZZ original specifications':'Other page',url:'https://example.org/'+i,text:i===0?'100ZZ has 4U weight':'Unrelated contents',observedAt:'2026-10-14',truncated:false,elements:[{id:'link-'+i,kind:'link' as const,label:'Open',href:'https://example.org/'+i}]}));
 const prompt=buildBrowserPrompt({request:'100ZZ 的重量是多少？',history:[],observations,step:0});
 expect(prompt).toContain('100ZZ has 4U weight');expect(prompt).toContain('link-7');expect(prompt).not.toContain('link-0');
});
it('retains first-turn product context, the actual followup and failed-tool feedback in bounded prompts',()=>{
 const prompt=buildBrowserPrompt({request:'它们在京东的最低价呢？',conversationRequest:'比较 Astrox 100ZZ 和 99 Pro',history:[{role:'user',text:'比较 Astrox 100ZZ 和 99 Pro'},...Array.from({length:20},(_,n)=>({role:'assistant' as const,text:'中间回复 '+n})),{role:'user',text:'它们在京东的最低价呢？'}],observations:[],step:3,activity:[{id:'x',kind:'error',text:'读取官网失败，请尝试其他来源',createdAt:'2026-10-14'}],plan:['搜索报价','核对商品规格']});
 expect(prompt).toContain('100ZZ');expect(prompt).toContain('99 Pro');expect(prompt).toContain('它们在京东的最低价');expect(prompt).toContain('读取官网失败');expect(prompt.length).toBeLessThan(90000);
});
