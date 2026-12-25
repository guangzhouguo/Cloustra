import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { BrowserJobView, BrowserWorkspace, browserFormValues, browserStartAttempt, createBrowserJobsReader, dispatchBrowserResponse, dispatchBrowserStart, safeBrowserUrl, validateBrowserJob } from '../src/client/BrowserWorkspace';
import type { BrowserCard, BrowserJob } from '../src/shared/browser';

const form:Extract<BrowserCard,{kind:'form'}>={id:'form-a',kind:'form',title:'网站登录',description:'登录后继续',snapshotId:'snapshot-a',fields:[{id:'user',kind:'input',label:'电子邮箱',inputType:'email',required:true},{id:'secret',kind:'input',label:'登录密码',inputType:'password',required:true},{id:'region',kind:'select',label:'地区',options:[{value:'cn',label:'中国'},{value:'sg',label:'新加坡'}]}],submitId:'login',submitLabel:'登录'};
const job=(extra:Partial<BrowserJob>={}):BrowserJob=>({id:'job-a',requestId:'request-a',request:'比较这两款产品',model:'deepseek-v4-flash',status:'waiting',step:3,progress:'已读取产品说明，等待选择',view:{title:'产品对比',summary:'从官网整理的差异。',cards:[{id:'facts',kind:'facts',title:'要点',items:['轻便']},{id:'table',kind:'table',title:'参数',columns:['产品','重量'],rows:[['A','1 kg']]},{id:'choice',kind:'choice',title:'下一步',options:[{id:'details',label:'了解 A',prompt:'进一步阅读 A'}]},form,{id:'links',kind:'links',title:'原始资料',items:[{label:'产品官网',url:'https://example.org/products'},{label:'不可执行',url:'javascript:alert(1)'}]},{id:'download',kind:'download',title:'资料',snapshotId:'snapshot-a',elementId:'manual',label:'下载说明书'}]},sources:[{id:'source',title:'官方说明',url:'https://example.org/products',observedAt:'2026-10-14T08:00:00Z'}],artifacts:[{id:'file-a',name:'说明书.pdf',size:1024,url:'https://untrusted.example/file'}],error:null,createdAt:'2026-10-14T08:00:00Z',updatedAt:'2026-10-14T08:01:00Z',...extra});
const renderJob=(extra:Partial<Parameters<typeof BrowserJobView>[0]>={})=>renderToStaticMarkup(<BrowserJobView job={job()} online fresh busy={false} lockedCardIds={[]} onRespond={()=>{}} onStop={()=>{}} onRefresh={()=>{}} {...extra}/>);

describe('agent web workspace',()=>{
  it('renders grounded cards and sources without an executable webpage or external file target',()=>{
    const html=renderJob();
    for(const text of ['从官网整理的差异。','轻便','1 kg','了解 A','电子邮箱','中国','新加坡','官方说明','下载说明书'])expect(html).toContain(text);
    expect(html).toContain('type="password"');expect(html).toContain('登录信息直接填入网站，不交给模型');
    expect(html).toContain('rel="noreferrer noopener"');expect(html).toMatch(/<button[^>]*class="browser-file"[^>]*>/);expect(html).toContain('说明书.pdf');expect(html).not.toContain('href="/api/');
    expect(html).not.toContain('javascript:');expect(html).not.toContain('untrusted.example');expect(html).not.toContain('<iframe');
  });
  it('identifies the latest observed target origin beside website forms and never invents a destination',()=>{
    const html=renderJob({job:job({sources:[...job().sources,{id:'login-source',title:'登录',url:'https://account.example.org/login',observedAt:'2026-10-14T08:02:00Z'}]})});
    expect(html).toMatch(/browser-form-target[^>]*>目标网站：.*>https:\/\/account\.example\.org<\/a>/);
    expect(renderJob({job:job({sources:[]})})).not.toContain('目标网站：');
    expect(renderJob({job:job({sources:[{id:'bad',title:'登录',url:'javascript:alert(1)',observedAt:'2026-10-14T08:02:00Z'}]})})).not.toContain('目标网站：');
  });
  it('renders a natural language task entry and disables submission until configuration is known',()=>{
    const html=renderToStaticMarkup(<BrowserWorkspace active online model="deepseek-v4-pro"/>);
    expect(html).toContain('告诉我想从网页了解或完成什么');expect(html).toContain('发送');
    expect(html).toMatch(/<button[^>]*disabled[^>]*>[^<]*发送/);expect(html).not.toContain('type="url"');
  });
  it('disables all website actions while stale, offline, busy or running, and permits completed followups',()=>{
    for(const state of [{fresh:false},{online:false},{busy:true},{job:job({status:'running'})}]){
      const html=renderJob(state);expect(html).toMatch(/<button[^>]*disabled[^>]*>了解 A/);expect(html).toMatch(/<fieldset[^>]*disabled/);
    }
    expect(renderJob({job:job({status:'completed'})})).toMatch(/<button(?![^>]*disabled)[^>]*>了解 A/);
    expect(renderJob({lockedCardIds:['choice']})).toMatch(/<button[^>]*disabled[^>]*>了解 A/);
  });
  it('shows cancellation only for queued/running jobs and keeps failures visible',()=>{
    expect(renderJob({job:job({status:'queued'})})).toContain('停止任务');
    expect(renderJob({job:job({status:'running'})})).toContain('停止任务');
    const html=renderJob({job:job({status:'failed',error:'网站无法访问'})});expect(html).toContain('网站无法访问');expect(html).not.toContain('停止任务');
  });
  it('rejects non-web and credential-bearing source links',()=>{
    for(const url of ['javascript:alert(1)','data:text/html,test','file:///etc/passwd','//evil.test','https://user:secret@example.org','https://example.org\n/path'])expect(safeBrowserUrl(url)).toBeNull();
    expect(safeBrowserUrl('https://example.org/a?q=b')).toBe('https://example.org/a?q=b');
  });
  it('uses only observed field ids and exact select options for submitted forms',()=>{
    expect(browserFormValues(form,{user:'a@example.org',secret:'private',region:'cn',injected:'bad'})).toEqual({user:'a@example.org',secret:'private',region:'cn'});
    expect(()=>browserFormValues(form,{user:'a@example.org',secret:'private',region:'invented'})).toThrow();
    expect(()=>browserFormValues(form,{user:'',secret:'private',region:'cn'})).toThrow();
  });
  it('requires explicit checkbox consent and sends observed checkbox fields as booleans',()=>{
    const checkForm:Extract<BrowserCard,{kind:'form'}>={...form,fields:[{id:'terms',kind:'input',inputType:'checkbox',label:'我同意条款',required:true},{id:'newsletter',kind:'input',inputType:'checkbox',label:'订阅邮件'}]};
    expect(()=>browserFormValues(checkForm,{})).toThrow();
    expect(browserFormValues(checkForm,{terms:'true'})).toEqual({terms:'true',newsletter:'false'});
    expect(renderJob({job:job({view:{title:'注册',summary:'',cards:[checkForm]}})})).toContain('type="checkbox"');
  });
  it('keeps file actions behind the facade in computer scope and ignores supplied external URLs',()=>{
    vi.stubGlobal('window',{location:{pathname:'/computers/11111111-1111-1111-1111-111111111111/'}});
    try {const html=renderJob();expect(html).toMatch(/<button[^>]*class="browser-file"[^>]*>/);expect(html).not.toContain('href="/computers/');expect(html).not.toContain('untrusted.example');}
    finally {vi.unstubAllGlobals();}
  });
  it('submits one selected radio per observed group and validates required groups as a whole',()=>{
    const radioForm:Extract<BrowserCard,{kind:'form'}>={...form,fields:[{id:'personal',kind:'input',inputType:'radio',label:'个人',group:'account',required:true},{id:'business',kind:'input',inputType:'radio',label:'企业',group:'account',required:true},{id:'monthly',kind:'input',inputType:'radio',label:'月付',group:'billing'}]};
    expect(browserFormValues(radioForm,{business:'true'})).toEqual({business:'true'});
    expect(()=>browserFormValues(radioForm,{})).toThrow();
    expect(()=>browserFormValues(radioForm,{personal:'true',business:'true'})).toThrow();
    const html=renderJob({job:job({view:{title:'订阅',summary:'',cards:[radioForm]}})});
    expect(html.match(/type="radio"/g)).toHaveLength(3);expect(html.match(/name="form-a:account"/g)).toHaveLength(2);
  });
  it('allows filling observed fields without inventing a submit action when the website has no submit button',()=>{
    const fillOnly={...form,submitId:undefined,submitLabel:undefined};
    expect(browserFormValues(fillOnly,{user:'a@example.org',secret:'private',region:'cn'})).toEqual({user:'a@example.org',secret:'private',region:'cn'});
    const html=renderJob({job:job({view:{title:'填写信息',summary:'',cards:[fillOnly]}})});
    expect(html).toContain('填写到网页');expect(html).not.toContain('此表单包含暂不支持');
  });
  it('binds responses to the observed job/card and rejects stale or forged actions before POST',async()=>{
    const sent:unknown[]=[];const post=async(path:string,body:unknown)=>{sent.push({path,body});return job({status:'running'});};
    await dispatchBrowserResponse(job(),{requestId:'response-a',cardId:'choice',optionId:'details'},post);
    expect(sent).toEqual([{path:'/api/browser/jobs/job-a/respond',body:{requestId:'response-a',cardId:'choice',optionId:'details'}}]);
    for(const body of [{requestId:'x',cardId:'other',optionId:'details'},{requestId:'x',cardId:'choice',optionId:'invented'},{requestId:'x',cardId:'facts',action:'download' as const}])await expect(dispatchBrowserResponse(job(),body,post)).rejects.toThrow();
    await expect(dispatchBrowserResponse(job({status:'running'}),{requestId:'x',cardId:'choice',optionId:'details'},post)).rejects.toThrow();expect(sent).toHaveLength(1);
    await expect(dispatchBrowserResponse(job(),{requestId:'x',cardId:'choice',optionId:'details'},async()=>job({id:'other'}))).rejects.toThrow();
  });
  it('never replays a website submission after a lost response',async()=>{
    const sent:unknown[]=[];
    await expect(dispatchBrowserResponse(job(),{requestId:'response-a',cardId:'form-a',values:{user:'a@example.org',secret:'private',region:'sg'}},async(path,body)=>{sent.push({path,body});throw Error('connection lost');})).rejects.toThrow('connection lost');
    expect(sent).toHaveLength(1);
  });
  it('reconciles an uncertain new task by request id without an automatic second POST',async()=>{
    const body={requestId:'request-a',text:'比较这两款产品',model:'deepseek-v4-flash' as const};const calls:string[]=[];
    const result=await dispatchBrowserStart(body,async path=>{calls.push(path);throw Error('timeout');},async path=>{calls.push(path);return {configured:true,jobs:[job()]};});
    expect(result.id).toBe('job-a');expect(calls).toEqual(['/api/browser/jobs','/api/browser/jobs']);
    expect(browserStartAttempt(body,body.text,body.model,'new-id').requestId).toBe('request-a');
    expect(browserStartAttempt(body,'另一项任务',body.model,'new-id').requestId).toBe('new-id');
  });
  it('discards a polling read begun before a user action instead of restoring old active cards',async()=>{
    let release!:(value:unknown)=>void;const reader=createBrowserJobsReader(async()=>new Promise(resolve=>{release=resolve;}));
    const reading=reader.read(new AbortController().signal);reader.invalidate();release({configured:true,jobs:[job()]});
    await expect(reading).rejects.toMatchObject({name:'AbortError'});
    expect(()=>validateBrowserJob('job-a',job({id:'other'}))).toThrow();
  });
});

it('shows both search engines and makes a partial outage visible without claiming both contributed',()=>{
 const searches=[{query:'Python',createdAt:'2026-10-14',attempts:[{provider:'google' as const,status:'unavailable' as const,message:'Google 需要验证'},{provider:'bing' as const,status:'read' as const,message:'读取 1 条结果',sourceId:'bing-page'}],results:[{title:'Python',url:'https://python.org/',providers:['bing' as const]}]}];
 const html=renderJob({job:job({searches})});expect(html).toContain('Google 暂不可用');expect(html).toContain('Bing 已读取');expect(html).toContain('Google 需要验证');expect(html).toContain('合并 1 条');
 expect(()=>validateBrowserJob('job-a',job({searches:[{...searches[0],attempts:[{provider:'unknown',status:'read',message:''} as any]}]}))).toThrow();
});
