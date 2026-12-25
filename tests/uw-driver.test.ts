import { describe, expect, it } from 'vitest';
import { buildUwPrompt, parseUwDecision, uwPatch } from '../src/server/uw/driver.js';
import type { UwDecisionInput } from '../src/shared/uw.js';

const input: UwDecisionInput = {
  task: { id:'task-a',requestId:'request-a',threadId:'thread-a',text:'让 Codex 检查报告，缺项就继续补齐',attachmentIds:['image-a'],model:'deepseek-v4-flash',status:'thinking',round:1,deliveryRequestId:null,turnId:null,error:null,createdAt:'2026-10-10',updatedAt:'2026-10-10' },
  history: [{role:'user',text:'本会话之前要求'}],
  original: {title:'日常',cwd:'/project/a',text:'原会话参考',coverageNote:'只读最近部分'},
  results: [{round:1,turnId:'turn-a',status:'completed',text:'缺少一个检查项'}],
};

describe('UW control decisions', () => {
  it('accepts only one scoped action without a model-selected thread or command', () => {
    expect(parseUwDecision('{"kind":"send","message":"请补上遗漏检查项"}')).toEqual({kind:'send',message:'请补上遗漏检查项'});
    expect(parseUwDecision('{"kind":"open","message":"/project/report.pdf"}')).toEqual({kind:'open',message:'/project/report.pdf'});
    expect(parseUwDecision('```json\n{"kind":"finish","message":"已整理结果"}\n```')).toEqual({kind:'finish',message:'已整理结果'});
    for (const value of ['{"kind":"send","message":"x","threadId":"another"}', '{"kind":"shell","message":"rm -rf x"}', '{"kind":"finish","message":""}', 'prefix {"kind":"send","message":"x"}', '{"kind":"ask","message":"x"} {}']) {
      expect(() => parseUwDecision(value)).toThrow();
    }
  });
  it('keeps task, native evidence and image provenance in the selected task prompt', () => {
    const prompt=buildUwPrompt(input);
    expect(prompt).toContain(input.task.text);
    expect(prompt).toContain('缺少一个检查项');
    expect(prompt).toContain('thread-a');
    expect(prompt).toContain('图片');
    expect(prompt).toContain('参考');
    expect(prompt).not.toContain('base64');
    const changed=buildUwPrompt({...input,history:[],results:[],original:{...input.original,text:'另一个独立输入'}});
    expect(changed).not.toContain('缺少一个检查项');
    expect(changed).not.toContain('本会话之前要求');
  });
  it('bounds evidence size without dropping the current user goal', () => {
    const prompt=buildUwPrompt({...input,history:Array.from({length:100},()=>({role:'assistant' as const,text:'h'.repeat(50000)})),original:{...input.original,text:'o'.repeat(100000)},results:Array.from({length:40},(_,i)=>({round:i,turnId:`t${i}`,status:'completed',text:'r'.repeat(100000)}))});
    expect(prompt.length).toBeLessThan(125000);
    expect(prompt).toContain(input.task.text);
    expect(prompt).toContain('裁剪');
  });
  it('uses the full tool runtime with the correct configured model route', () => {
    const patch=uwPatch('/project');
    expect(patch.filter(row=>'disabled'in row&&row.disabled===true)).toEqual([]);
    expect(patch.find(row=>row.id==='sandbox-policy')?.config).toMatchObject({mode:'danger-full-access'});
    expect(JSON.stringify(patch)).not.toContain('insert');
    const model=patch.find(row=>row.id==='llm-deepseek') as {config:{baseURL:string;maxTokens?:number;apiKeyEnv:string}};
    expect(model.config.baseURL).toBe('https://api.deepseek.com/anthropic');
    expect(model.config.maxTokens).toBeUndefined();
    expect(model.config.apiKeyEnv).toBe('MAC_BUTLER_DEEPSEEK_API_KEY');
  });
  it('retains a verified final answer surrounded by long tool records in both history and results',()=>{
    const evidence='[tool] '+'before'.repeat(1600)+'\n\n[assistant/final] VERIFIED FINAL ANSWER\n\n[tool] '+'after'.repeat(6000);
    const prompt=buildUwPrompt({...input,original:{...input.original,text:evidence},results:[{round:1,turnId:'turn-a',status:'completed',text:evidence}]});
    expect(prompt.split('VERIFIED FINAL ANSWER')).toHaveLength(3);
    expect(()=>parseUwDecision(JSON.stringify({kind:'send',message:'x'.repeat(16001)}))).toThrow();
  });
});
