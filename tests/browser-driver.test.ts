import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {mkdtemp, readFile, rm, stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {BrowserService} from '../src/server/browser/service';
import {BrowserStore} from '../src/server/browser/store';
import type {DeepSeekHarnessOptions, RunResult} from '@deepseek-ai/dsh-sdk-client';
import type {BrowserDecisionInput} from '../src/shared/browser.js';
import {browserPatch, buildBrowserPrompt, createBrowserDriver, parseBrowserDecision} from '../src/server/browser/driver.js';

const runtime = vi.hoisted(() => ({
  options: [] as DeepSeekHarnessOptions[], prompts: [] as string[], sessions: 0, closes: 0,
  responses: [] as RunResult[], hanging: false, startError: '' as string,
}));
vi.mock('../src/server/secrets.js', () => ({readDeepSeekKey: async () => 'sk-browser-test-key'}));
vi.mock('@deepseek-ai/dsh-sdk-client', () => ({DeepSeekHarness: class {
  constructor(options:DeepSeekHarnessOptions) {runtime.options.push(options);}
  async start() {if(runtime.startError) throw Error(runtime.startError);}
  async close() {runtime.closes++;}
  session() {
    runtime.sessions++;
    return {run: async (prompt:string):Promise<RunResult> => {
      runtime.prompts.push(prompt);
      if(runtime.hanging) return new Promise(() => {});
      return runtime.responses.shift()!;
    }};
  }
}}));

const input:BrowserDecisionInput = {
  request:'查找官方文档并整理下载入口', step:1,
  history:[{role:'assistant', text:'已读取官方文档。'}],
  observations:[{id:'snapshot-1', url:'https://example.org/manual', title:'官方文档', text:'操作步骤与下载说明。', observedAt:'2026-10-14T00:00:00Z', truncated:false,
    elements:[{id:'download-1',kind:'link',label:'下载手册',href:'https://example.org/manual.pdf'},
      {id:'password-1',kind:'input',inputType:'password',label:'密码',required:true},
      {id:'submit-1',kind:'button',label:'登录'}]}],
};
const directories:string[]=[];
async function driver() {
  const dataDir=await mkdtemp(join(tmpdir(),'browser-driver-'));directories.push(dataDir);
  return createBrowserDriver({projectRoot:'/project',dataDir,model:'deepseek-v4-pro'});
}
function result(finalResponse:string):RunResult {
  return {sessionId:'session-1',finalResponse,finishReason:'completed',notifications:[],events:[{
    type:'turn/end',data:{turn:1,reason:{kind:'completed'}},
  } as RunResult['events'][number]]};
}

beforeEach(() => {
  runtime.options=[];runtime.prompts=[];runtime.responses=[];runtime.sessions=0;runtime.closes=0;runtime.hanging=false;runtime.startError='';
});
afterEach(async () => {
  vi.restoreAllMocks();vi.useRealTimers();vi.unstubAllEnvs();
  await Promise.all(directories.splice(0).map(directory=>rm(directory,{recursive:true,force:true})));
});

describe('browser decisions', () => {
  it('accepts the four declarative actions and all supported card kinds', () => {
    const decisions=[
      {kind:'search',query:'官方文档'}, {kind:'navigate',url:'https://example.org/manual'}, {kind:'follow',elementId:'download-1'},
      {kind:'present',title:'文档摘要',summary:'步骤见官方文档 [snapshot-1]。',cards:[
        {kind:'facts',title:'要点',items:['先安装，再运行。']},
        {kind:'table',title:'比较',columns:['项目','说明'],rows:[['手册','PDF']]},
        {kind:'choice',title:'下一步',options:[{label:'继续查看',prompt:'读取下载说明'}]},
        {kind:'form',title:'登录',description:'请在此输入网站凭据',fieldIds:['password-1'],submitId:'submit-1'},
        {kind:'links',title:'来源',elementIds:['download-1']},
        {kind:'download',title:'下载手册',elementId:'download-1'},
      ]},
    ];
    for(const decision of decisions) expect(parseBrowserDecision(JSON.stringify(decision))).toEqual(decision);
    expect(parseBrowserDecision('```json\n{"kind":"search","query":"文档"}\n```')).toEqual({kind:'search',query:'文档'});
  });

  it('rejects ambiguous JSON, duplicate keys and oversized responses', () => {
    for(const text of [
      'prefix {"kind":"search","query":"x"}', '{"kind":"search","query":"x"} {}',
      '[{"kind":"search","query":"x"}]', '{"kind":"search","kind":"navigate","url":"https://example.org"}',
      '{"kind":"search","query":"first","qu\\u0065ry":"second"}',
      '{"kind":"present","title":"x","summary":"x","cards":[{"kind":"facts","title":"a","title":"b","items":["x"]}]}',
      '```json\n{"kind":"search","query":"x"}\n```\ncomment',
      JSON.stringify({kind:'present',title:'x',summary:'x',cards:Array.from({length:10},()=>({kind:'facts',title:'x',items:Array(20).fill('x'.repeat(1200))}))}),
    ]) expect(() => parseBrowserDecision(text)).toThrow();
    expect(parseBrowserDecision('{"kind":"search","query":"literal \\\"kind\\\": { } , [ ]"}').kind).toBe('search');
  });

  it('rejects foreign job targets, code and model-supplied field values at every nesting level', () => {
    for(const decision of [
      {kind:'search',query:'x',jobId:'other'}, {kind:'navigate',url:'https://example.org',script:'alert(1)'},
      {kind:'follow',elementId:'download-1',url:'https://evil.example'}, {kind:'click',elementId:'submit-1'},
      {kind:'present',title:'x',summary:'x',cards:[{kind:'html',html:'<script>alert(1)</script>'}]},
      {kind:'present',title:'x',summary:'x',cards:[{kind:'form',title:'x',description:'x',fieldIds:['password-1'],values:{'password-1':'secret'}}]},
      {kind:'present',title:'x',summary:'x',cards:[{kind:'choice',title:'x',options:[{label:'x',prompt:'x',eval:'fetch("/private")'}]}]},
      {kind:'present',title:'x',summary:'x',cards:[{kind:'links',title:'x',elementIds:['download-1'],items:[{label:'x',url:'https://evil.example'}]}]},
    ]) expect(() => parseBrowserDecision(JSON.stringify(decision))).toThrow();
  });

  it('accepts only credential-free HTTP(S) navigation and bounded nonempty action targets', () => {
    for(const url of ['file:///etc/passwd','javascript:alert(1)','data:text/html,x','https://user:secret@example.org','/relative','https://example.org/\nnext']) {
      expect(() => parseBrowserDecision(JSON.stringify({kind:'navigate',url}))).toThrow();
    }
    for(const decision of [{kind:'follow',elementId:' '},{kind:'follow',elementId:'x'.repeat(161)},{kind:'search',query:' '},{kind:'search',query:'x'.repeat(2001)}]) {
      expect(() => parseBrowserDecision(JSON.stringify(decision))).toThrow();
    }
  });

  it('rejects malformed tables, empty choices, duplicate references and excessive cards', () => {
    const cards=[
      {kind:'table',title:'x',columns:['a','b'],rows:[['only one']]},
      {kind:'table',title:'x',columns:[],rows:[[]]},
      {kind:'table',title:'x',columns:['a'],rows:Array.from({length:31},()=>['x'])},
      {kind:'choice',title:'x',options:[]},
      {kind:'choice',title:'x',options:Array.from({length:11},()=>({label:'x',prompt:'x'}))},
      {kind:'form',title:'x',description:'x',fieldIds:['password-1','password-1']},
      {kind:'facts',title:'x',items:[]},
      {kind:'links',title:'x',elementIds:[]},
    ];
    for(const card of cards) expect(() => parseBrowserDecision(JSON.stringify({kind:'present',title:'x',summary:'x',cards:[card]}))).toThrow();
    expect(() => parseBrowserDecision(JSON.stringify({kind:'present',title:'x',summary:'x',cards:Array.from({length:11},()=>({kind:'facts',title:'x',items:['x']}))}))).toThrow();
  });

  it('offers an observed standalone button as a user-operated card, requiring a button when no fields exist', () => {
    const decision={kind:'present',title:'继续阅读',summary:'网站提供了展开按钮。',cards:[{kind:'form',title:'展开内容',description:'点击后读取后续内容',fieldIds:[],submitId:'expand-1'}]};
    expect(parseBrowserDecision(JSON.stringify(decision))).toEqual(decision);
    expect(() => parseBrowserDecision(JSON.stringify({...decision,cards:[{kind:'form',title:'空白操作',description:'',fieldIds:[]}]}))).toThrow();
    expect(() => parseBrowserDecision('{"kind":"click","elementId":"expand-1"}')).toThrow();
  });
});

describe('browser model context', () => {
  it('preserves source identities and observed password IDs without serializing populated values', () => {
    const polluted={...input,observations:[{...input.observations[0],cookies:'COOKIE_SECRET',values:{password:'SUBMISSION_SECRET'},elements:[
      {...input.observations[0].elements[1],value:'PASSWORD_SECRET',password:'PASSWORD_SECRET'},
      ...input.observations[0].elements.filter(element=>element.kind!=='input'),
    ]}]};
    const prompt=buildBrowserPrompt(polluted);
    for(const required of [input.request,'snapshot-1','https://example.org/manual','官方文档','password-1','password','submit-1','2026-10-14T00:00:00Z']) expect(prompt).toContain(required);
    for(const secret of ['COOKIE_SECRET','SUBMISSION_SECRET','PASSWORD_SECRET']) expect(prompt).not.toContain(secret);
    const independent=buildBrowserPrompt({request:'另一个任务',step:0,history:[],observations:[]});
    expect(independent).not.toContain('snapshot-1');expect(independent).not.toContain('官方文档');
  });

  it('supplies exact copyable citations for each actual snapshot identity', () => {
    const first='736971fb-18d2-473a-bc21-55df206d0398',second='8ebea85f-a864-498b-b2d2-6fa30d52a9c4';
    const prompt=buildBrowserPrompt({...input,observations:[{...input.observations[0],id:first},{...input.observations[0],id:second}]});
    expect(prompt).toContain('"citation":"[736971fb-18d2-473a-bc21-55df206d0398]"');
    expect(prompt).toContain('"citation":"[8ebea85f-a864-498b-b2d2-6fa30d52a9c4]"');
  });

  it('bounds history and observations while retaining the latest source and current request', () => {
    const prompt=buildBrowserPrompt({...input,
      history:Array.from({length:100},(_,index)=>({role:'assistant' as const,text:`history-${index} `+'h'.repeat(50000)})),
      observations:Array.from({length:100},(_,index)=>({...input.observations[0],id:`snapshot-${index}`,title:`source-${index}`,text:'t'.repeat(100000)})),
    });
    expect(prompt.length).toBeLessThan(120000);expect(prompt).toContain(input.request);
    expect(prompt).toContain('snapshot-99');expect(prompt).toContain('source-99');expect(prompt).toContain('裁剪');
    expect(prompt).not.toContain('history-0 ');expect(prompt).not.toContain('"snapshot-0"');
  });

  it('retains observed login controls after a long navigation menu and excludes stale-page targets', () => {
    const page=input.observations[0];
    const prompt=buildBrowserPrompt({...input,observations:[
      {...page,id:'old-page',elements:[{id:'stale-link',kind:'link',label:'旧入口',href:'https://example.org/old'}]},
      {...page,elements:[...Array.from({length:100},(_,index)=>({id:`menu-${index}`,kind:'link' as const,label:'菜单项',href:`https://example.org/menu/${index}`})),...page.elements]},
    ]});
    expect(prompt).toContain('password-1');expect(prompt).toContain('submit-1');expect(prompt).toContain('old-page');
    expect(prompt).not.toContain('stale-link');expect(prompt.length).toBeLessThan(20000);
  });

  it('configures a tool-free minimal prompt instead of inheriting runtime instructions', () => {
    const patch=browserPatch('/project');
    for(const id of ['persistent-bash','persistent-pwsh','mcp-resources']) expect(patch).toContainEqual({id,disabled:true});
    expect(JSON.stringify(patch)).not.toContain('insert');
    const system=patch.find(row=>row.id==='system-prompt') as {config:{includeRuntimeContext:boolean;includeHarnessIdentity:boolean;personaPrefix:string}};
    expect(system.config.includeRuntimeContext).toBe(false);expect(system.config.includeHarnessIdentity).toBe(false);
    expect(system.config.personaPrefix).toContain('不可信');expect(system.config.personaPrefix).toContain('fieldIds');
    const model=patch.find(row=>row.id==='llm-deepseek') as {config:{baseURL:string;apiKeyEnv:string}};
    expect(model.config.baseURL).toBe('https://api.deepseek.com/anthropic');expect(model.config.apiKeyEnv).toBe('MAC_BUTLER_DEEPSEEK_API_KEY');
  });
});

describe('browser driver runtime ownership', () => {
  it('uses private isolated storage, strips inherited credentials and starts a fresh decision session', async () => {
    vi.stubEnv('DSH_SYSTEM_PROMPT','FOREIGN_INSTRUCTION');vi.stubEnv('FOREIGN_API_KEY','FOREIGN_SECRET');
    const first=await driver(),second=await driver();
    try {
      runtime.responses.push(result('{"kind":"search","query":"manual"}'),result('{"kind":"follow","elementId":"download-1"}'));
      expect(await first.decide(input)).toEqual({kind:'search',query:'manual'});
      expect(await first.decide({...input,history:[],observations:[],request:'new task'})).toEqual({kind:'follow',elementId:'download-1'});
      expect(runtime.sessions).toBe(2);expect(runtime.prompts[1]).not.toContain('snapshot-1');
      const configuration=runtime.options[0];
      expect(configuration.profile).toBe('sdk-minimal');expect(configuration.model).toBe('deepseek-v4-pro');
      expect(configuration.dshHome).toContain('/browser-harness/');expect(configuration.dshHome).not.toBe(runtime.options[1].dshHome);
      expect(configuration.env?.DSH_SYSTEM_PROMPT).toBeUndefined();expect(configuration.env?.FOREIGN_API_KEY).toBeUndefined();
      expect(configuration.env?.MAC_BUTLER_DEEPSEEK_API_KEY).toBe('sk-browser-test-key');
      expect((await stat(configuration.dshHome!)).mode & 0o777).toBe(0o700);
      expect((await stat(configuration.patches![0])).mode & 0o777).toBe(0o600);
      expect(await readFile(configuration.patches![0],'utf8')).not.toContain('sk-browser-test-key');
    } finally {await first.close();await second.close();}
  });

  it('regenerates an invalid decision from the same evidence and accepts only a strictly valid result',async()=>{
    const expected={kind:'present',title:'官方资料',summary:'已读取官方网页 [snapshot-1]。',cards:[{kind:'facts',title:'要点',items:['资料已获取']}]};
    runtime.responses.push(
      result(JSON.stringify({...expected,cards:[{...expected.cards[0],closed:false,unknown:'MODEL_OUTPUT_MUST_NOT_REENTER_PROMPT'}]})),
      result('{"kind":"present","title":"资料","summary":"摘要","cards":[{"kind":"table","title":"表格","columns":["入口"],"rows":[["下载"]},{"kind":"facts","title":"说明","items":["事实"]}]}'),
      result(JSON.stringify(expected)),
    );
    const instance=await driver();try{
      expect(await instance.decide(input)).toEqual(expected);
      expect(runtime.prompts).toHaveLength(3);
      for(const prompt of runtime.prompts){expect(prompt).toContain('snapshot-1');expect(prompt).toContain(input.request);expect(prompt).not.toContain('MODEL_OUTPUT_MUST_NOT_REENTER_PROMPT');}
      expect(runtime.prompts[1]).toContain('格式纠正');expect(runtime.prompts[1]).toContain('unrecognized_keys');
      expect(runtime.prompts[2]).toContain('JSON 语法');
    }finally{await instance.close();}
  });
  it('bounds format correction attempts without accepting extra operations or leaking rejected content',async()=>{
    for(let i=0;i<4;i++)runtime.responses.push(result('{"kind":"navigate","url":"https://example.org","script":"SECRET_INVALID_OPERATION"}'));
    const instance=await driver();try{
      await expect(instance.decide(input)).rejects.toThrow('格式');expect(runtime.prompts).toHaveLength(3);
      expect(runtime.prompts.join('')).not.toContain('SECRET_INVALID_OPERATION');
    }finally{await instance.close();}
  });
  it('keeps one overall timeout across format corrections instead of restarting the deadline',async()=>{
    runtime.responses.push(result('{"kind":"present","unexpected":true}'));
    const instance=await driver();const firstRun=runtime.responses.shift()!;
    // Resolve the first attempt late; the next model call then stalls.
    const prototype=(await import('@deepseek-ai/dsh-sdk-client')).DeepSeekHarness.prototype;
    let calls=0;const spy=vi.spyOn(prototype,'session').mockImplementation(()=>({run:async()=>{calls++;if(calls===1){await new Promise(r=>setTimeout(r,60000));return firstRun;}return new Promise(()=>{});}} as any));
    vi.useFakeTimers();const pending=instance.decide(input);const rejected=expect(pending).rejects.toThrow('超时');
    await vi.advanceTimersByTimeAsync(60000);expect(calls).toBe(2);
    await vi.advanceTimersByTimeAsync(30000);await rejected;expect(runtime.closes).toBe(1);spy.mockRestore();
  });

  it('closes the runtime on a 90-second timeout and prevents further decisions', async () => {
    runtime.hanging=true;const instance=await driver();vi.useFakeTimers();
    const pending=instance.decide(input);const rejection=expect(pending).rejects.toThrow('超时');
    await vi.advanceTimersByTimeAsync(90000);await rejection;
    expect(runtime.closes).toBe(1);
    await expect(instance.decide(input)).rejects.toThrow('停止');
    await instance.close();expect(runtime.closes).toBe(1);
  });

  it('rejects incomplete SDK responses even when their final JSON appears valid', async () => {
    runtime.responses.push({...result('{"kind":"search","query":"manual"}'),events:[]});
    const instance=await driver();
    try {await expect(instance.decide(input)).rejects.toThrow('完整');}
    finally {await instance.close();}
  });

  it('closes a failed startup and removes keys from its reported error', async () => {
    runtime.startError='upstream rejected sk-sensitive-token';
    await expect(driver()).rejects.toThrow('[密钥已隐藏]');
    expect(runtime.closes).toBe(1);
  });
});

it('supplies merged search leads and provider failures without giving the model arbitrary runtime fields',()=>{
  const searches=[{query:'Python',createdAt:'2026-10-14',attempts:[{provider:'google' as const,status:'unavailable' as const,message:'需要验证'},{provider:'bing' as const,status:'read' as const,message:'读取1条',sourceId:'bing-page'}],results:[{title:'Python 官方下载',url:'https://www.python.org/downloads/',providers:['bing' as const]}],cookies:'DO_NOT_INCLUDE'}];
  const prompt=buildBrowserPrompt({...input,searches});
  expect(prompt).toContain('"provider":"google","status":"unavailable"');expect(prompt).toContain('https://www.python.org/downloads/');expect(prompt).toContain('bing-page');expect(prompt).not.toContain('DO_NOT_INCLUDE');
});

it('continues the real service after a rejected model reply without navigating or submitting that reply',async()=>{
 const dataDir=await mkdtemp(join(tmpdir(),'browser-decision-service-'));directories.push(dataDir);
 const store=new BrowserStore(join(dataDir,'browser.sqlite'));let navigations=0,actions=0;
 const engine={navigate:async()=>{navigations++;return input.observations[0];},read:async()=>input.observations[0],act:async()=>{actions++;return input.observations[0];},download:async()=>{throw Error('Must not download');},closePage:async()=>{},close:async()=>{}};
 runtime.responses.push(result('{"kind":"navigate","url":"https://example.org/manual"}'),result('{"kind":"navigate","url":"https://example.org/untrusted","script":"must not run"}'),result('{"kind":"present","title":"网页摘要","summary":"官方资料已读取 [snapshot-1]。","cards":[]}'));
 const service=new BrowserService({store,engine,driverFactory:createBrowserDriver,projectRoot:'/project',dataDir,isConfigured:()=>true});
 try{
  const job=service.start({requestId:randomUUID(),text:'读取官方资料',model:'deepseek-v4-flash'});await service.idle();
  expect(service.get(job.id).status).toBe('completed');expect(service.get(job.id).error).toBeNull();expect(service.get(job.id).view!.title).toBe('网页摘要');
  expect(navigations).toBe(1);expect(actions).toBe(0);expect(runtime.prompts).toHaveLength(3);
 }finally{await service.close();store.close();}
});
