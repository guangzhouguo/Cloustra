import {expect,it} from 'vitest';
import {sumTokenBreakdowns,tokenBreakdown} from '../src/shared/token-breakdown.js';
it('separates cached and uncached inputs without adding a subset twice',()=>{
  const codex=tokenBreakdown({inputTokens:629747,cachedInputTokens:580480,outputTokens:1676});
  const deepseek=tokenBreakdown({inputTokens:3194,cachedInputTokens:0,outputTokens:361});
  const sum=sumTokenBreakdowns([codex,deepseek]);
  expect(sum).toEqual({inputTokens:632941,cachedInputTokens:580480,uncachedInputTokens:52461,outputTokens:2037});
  expect(sum.uncachedInputTokens!+sum.cachedInputTokens!+sum.outputTokens!).toBe(634978);
});
it('keeps absent and invalid cache counters unknown while preserving recorded output',()=>{
  expect(tokenBreakdown({inputTokens:20,cachedInputTokens:null,outputTokens:3})).toEqual({inputTokens:20,cachedInputTokens:null,uncachedInputTokens:null,outputTokens:3});
  expect(tokenBreakdown({inputTokens:20,cachedInputTokens:30,outputTokens:3}).uncachedInputTokens).toBeNull();
  expect(sumTokenBreakdowns([undefined,tokenBreakdown({inputTokens:0,cachedInputTokens:0,outputTokens:0})]).uncachedInputTokens).toBeNull();
  expect(tokenBreakdown({inputTokens:0,cachedInputTokens:0,outputTokens:0}).uncachedInputTokens).toBe(0);
});
