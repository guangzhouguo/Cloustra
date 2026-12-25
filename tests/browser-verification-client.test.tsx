import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { BrowserJobView, dispatchBrowserResponse, validateBrowserJob } from '../src/client/BrowserWorkspace';
import type { BrowserJob } from '../src/shared/browser';
import { BrowserVerificationDialog, createBrowserVerificationSession, validateVerificationFrame, verificationCoordinates } from '../src/client/BrowserVerification';
import {ApiResponseError} from '../src/client/api';

const waitingJob = (extra: Partial<BrowserJob> = {}): BrowserJob => ({
  id:'job-a',requestId:'request-a',request:'查找 Python 文档',model:'deepseek-v4-flash',status:'waiting',step:1,
  progress:'Google 需要你验证',view:{title:'查找文档',summary:'',cards:[{id:'choice',kind:'choice',title:'旧选择',options:[{id:'next',label:'旧操作',prompt:'继续'}]}]},
  sources:[],artifacts:[],error:null,createdAt:'2026-10-14',updatedAt:'2026-10-14',
  verification:{id:'verification-a',provider:'google',origin:'https://www.google.com'},...extra,
});

const frame = {id:'frame-a',verificationId:'verification-a',width:480,height:800,image:'data:image/jpeg;base64,/9j/2Q=='};
const deferred = <T,>() => {let resolve!:(value:T)=>void;const promise=new Promise<T>(done=>{resolve=done;});return {promise,resolve};};

afterEach(()=>vi.useRealTimers());

describe('verification screenshot interaction',()=>{
  it('keeps the last picture during uncertain input and reconnection, but blocks further input until a fresh frame',async()=>{
    let posts=0;
    const session=createBrowserVerificationSession('job-a','verification-a',{
      read:async()=>frame,post:async()=>{posts++;throw Error('temporary timeout');},
    });
    await session.refresh();
    await session.input({kind:'click',x:10,y:20});
    expect(session.getSnapshot().frame?.image===frame.image).toBe(true);
    expect(session.getSnapshot().requiresRefresh).toBe(true);
    await session.input({kind:'click',x:10,y:20});expect(posts).toBe(1);
    session.setEnabled(false);
    expect(session.getSnapshot().frame?.image===frame.image).toBe(true);
    session.setEnabled(true);await session.refresh();
    expect(session.getSnapshot().requiresRefresh).toBe(false);
    session.close();expect(session.getSnapshot().frame).toBeNull();
  });
  it('uses an unchanged response without replacing the visible frame or revoking its receipt',async()=>{
    vi.useFakeTimers();let reads=0;let nextPath='';
    const session=createBrowserVerificationSession('job-a','verification-a',{
      read:async(path)=>{nextPath=path;return ++reads===1?frame:undefined;},post:async()=>frame,
    });
    await session.refresh();const visible=session.getSnapshot().frame;
    await vi.advanceTimersByTimeAsync(1000);
    expect(new URL(nextPath,'http://fixture').searchParams.get('frameId')).toBe('frame-a');
    expect(session.getSnapshot().frame===visible).toBe(true);
    expect(session.getSnapshot().requiresRefresh).toBe(false);
    session.close();
  });
  it('stops polling a lost page until explicit recovery and then resumes automatic frames',async()=>{
    vi.useFakeTimers();let reads=0;
    const session=createBrowserVerificationSession('job-a','verification-a',{
      read:async()=>{reads++;if(reads===1)throw new ApiResponseError('page unavailable',403);return frame;},
      post:async()=>frame,
    });
    await session.refresh();await vi.advanceTimersByTimeAsync(5000);
    expect(reads).toBe(1);expect(session.getSnapshot().requiresRefresh).toBe(true);
    await session.restart();await vi.advanceTimersByTimeAsync(1000);
    expect(reads).toBeGreaterThan(1);expect(session.getSnapshot().syncStatus).toBe('live');
    session.close();
  });
  it('automatically shows delayed page changes without blocking input or sending more input',async()=>{
    vi.useFakeTimers();let reads=0;const sent:unknown[]=[];
    const later=deferred<unknown>();
    const session=createBrowserVerificationSession('job-a','verification-a',{
      read:async()=>{reads++;return reads===1?frame:later.promise;},
      post:async(_path,body)=>{sent.push(body);return frame;},
    });
    await session.refresh();await session.input({kind:'click',x:10,y:20});
    await vi.advanceTimersByTimeAsync(400);
    expect(reads).toBe(2);expect(session.getSnapshot()).toMatchObject({busy:false,frame});
    await vi.advanceTimersByTimeAsync(3000);expect(reads).toBe(2);
    later.resolve({...frame,id:'next-challenge',image:'data:image/jpeg;base64,/9j/3Q=='});
    await vi.advanceTimersByTimeAsync(0);
    expect(session.getSnapshot().frame?.id).toBe('next-challenge');expect(sent).toHaveLength(1);
    session.close();
  });
  it.each([false,true])('prioritizes a click during passive reading and rejects changed coordinates: changed=%s',async(changed)=>{
    vi.useFakeTimers();const next=deferred<unknown>();let reads=0;const sent:unknown[]=[];
    const session=createBrowserVerificationSession('job-a','verification-a',{
      read:async()=>++reads===1?frame:next.promise,
      post:async(_path,body)=>{sent.push(body);return frame;},
    });
    await session.refresh();await vi.advanceTimersByTimeAsync(1000);
    expect(session.getSnapshot().busy).toBe(false);
    const clicking=session.input({kind:'click',x:10,y:20});
    expect(sent).toHaveLength(0);expect(session.getSnapshot().busy).toBe(true);
    next.resolve(changed?{...frame,id:'changed-frame'}:frame);await clicking;
    expect(sent).toHaveLength(changed?0:1);
    if(changed){expect(session.getSnapshot().frame?.id).toBe('changed-frame');expect(session.getSnapshot().error).toContain('重新');}
    else expect(sent[0]).toMatchObject({frameId:'frame-a',action:{kind:'click',x:10,y:20}});
    session.close();
  });
  it('suspends reads while hidden and rejects the in-flight result before resuming',async()=>{
    vi.useFakeTimers();const next=deferred<unknown>();let reads=0,signal:AbortSignal|undefined;
    const session=createBrowserVerificationSession('job-a','verification-a',{
      read:async(_path,active)=>{signal=active;return ++reads===1?frame:reads===2?next.promise:frame;},post:async()=>frame,
    });
    await session.refresh();await vi.advanceTimersByTimeAsync(1000);
    session.setVisible(false);expect(signal?.aborted).toBe(true);
    next.resolve({...frame,id:'late-frame'});await vi.advanceTimersByTimeAsync(5000);
    expect(reads).toBe(2);expect(session.getSnapshot().frame?.id).not.toBe('late-frame');
    expect(session.getSnapshot().syncStatus).toBe('paused');
    session.setVisible(true);await vi.advanceTimersByTimeAsync(0);
    expect(reads).toBe(3);expect(session.getSnapshot().requiresRefresh).toBe(false);
    session.close();await vi.advanceTimersByTimeAsync(5000);expect(reads).toBe(3);
  });
  it('restarts a failed page exactly once without requiring a screenshot or replaying input',async()=>{
    vi.useFakeTimers();const sent:Array<{path:string;body:unknown}>=[];const response=deferred<unknown>();
    const session=createBrowserVerificationSession('job-a','verification-a',{
      read:async()=>{throw Error('page failed');},post:async(path,body)=>{sent.push({path,body});return response.promise;},
    });
    await session.refresh();expect(session.getSnapshot().frame).toBeNull();
    const restarting=session.restart();await session.restart();
    expect(sent).toEqual([{path:'/api/browser/jobs/job-a/verification/restart',body:{requestId:expect.any(String),verificationId:'verification-a'}}]);
    response.resolve(frame);await restarting;await vi.advanceTimersByTimeAsync(4000);
    expect(sent).toHaveLength(1);session.close();
  });
  it('maps the displayed image position to viewport pixels at desktop, mobile, and zoom sizes',()=>{
    expect(verificationCoordinates(frame,{left:20,top:40,width:240,height:400},140,240)).toEqual({x:240,y:400});
    expect(verificationCoordinates(frame,{left:-100,top:10,width:960,height:1600},380,810)).toEqual({x:240,y:400});
    expect(verificationCoordinates(frame,{left:0,top:0,width:480,height:800},479.9,799.9)).toEqual({x:479,y:799});
    for(const [x,y] of [[-1,10],[240,401],[Number.NaN,20]])expect(verificationCoordinates(frame,{left:0,top:0,width:240,height:400},x,y)).toBeNull();
    expect(verificationCoordinates(frame,{left:0,top:0,width:0,height:400},0,0)).toBeNull();
  });
  it('rejects cross-verification screenshots, unsafe images, and invalid dimensions',()=>{
    expect(validateVerificationFrame('verification-a',frame)).toEqual(frame);
    for(const invalid of [{...frame,verificationId:'other'},{...frame,id:''},{...frame,width:0},{...frame,height:Number.NaN},{...frame,width:480.5},{...frame,height:99999},{...frame,image:'https://evil.example/track'},{...frame,image:'data:image/svg+xml;base64,PHN2Zz4='},{...frame,image:'data:image/jpeg;base64,invalid!'}])expect(()=>validateVerificationFrame('verification-a',invalid)).toThrow();
  });
  it('binds every human input to the last observed frame and never automatically repeats failed input',async()=>{
    const sent:Array<{path:string;body:unknown}>=[];
    const session=createBrowserVerificationSession('job-a','verification-a',{
      read:async()=>frame,
      post:async(path,body)=>{sent.push({path,body});throw Error('connection lost');},
    });
    await session.refresh();
    await session.input({kind:'click',x:240,y:400});
    expect(sent).toHaveLength(1);expect(sent[0].path).toBe('/api/browser/jobs/job-a/verification/input');
    expect(sent[0].body).toMatchObject({requestId:expect.any(String),verificationId:'verification-a',frameId:'frame-a',action:{kind:'click',x:240,y:400}});
    expect(session.getSnapshot()).toMatchObject({busy:false,requiresRefresh:true,error:expect.stringContaining('connection lost')});
    expect(session.getSnapshot().frame?.id).toBe('frame-a');
    await session.input({kind:'click',x:240,y:400});expect(sent).toHaveLength(1);
    await session.refresh();expect(session.getSnapshot().frame?.id).toBe('frame-a');
  });
  it('allows only bounded explicit click, scroll, text, and keyboard actions before posting',async()=>{
    const sent:unknown[]=[];
    const session=createBrowserVerificationSession('job-a','verification-a',{read:async()=>frame,post:async(_path,body)=>{sent.push(body);return {...frame,id:'frame-b'};}});
    await session.refresh();
    for(const action of [{kind:'click',x:480,y:0},{kind:'click',x:0,y:-1},{kind:'key',key:'Control+L'},{kind:'text',text:''},{kind:'text',text:'x'.repeat(2001)},{kind:'scroll',deltaY:Infinity},{kind:'scroll',deltaY:0}])await session.input(action as any);
    expect(sent).toHaveLength(0);
    await session.input({kind:'text',text:'human input'});
    await session.input({kind:'key',key:'Tab'});
    expect(sent).toHaveLength(2);expect(sent[1]).toMatchObject({frameId:'frame-b',action:{kind:'key',key:'Tab'}});
  });
  it('serializes inputs, aborts on close, and discards late transport results',async()=>{
    const response=deferred<unknown>();let signal:AbortSignal|undefined;let requests=0;
    const session=createBrowserVerificationSession('job-a','verification-a',{read:async()=>frame,post:async(_path,_body,active)=>{requests++;signal=active;return response.promise;}});
    await session.refresh();const sending=session.input({kind:'click',x:10,y:20});
    await session.input({kind:'click',x:30,y:40});expect(requests).toBe(1);
    session.close();expect(signal?.aborted).toBe(true);
    response.resolve({...frame,id:'late-frame'});await sending;
    expect(session.getSnapshot()).toMatchObject({frame:null,busy:false});
    await session.refresh();expect(session.getSnapshot().frame).toBeNull();
  });
  it('discards a screenshot read after close even if the transport ignores cancellation',async()=>{
    const response=deferred<unknown>();let signal:AbortSignal|undefined;
    const session=createBrowserVerificationSession('job-a','verification-a',{read:async(path,active)=>{expect(path).toBe('/api/browser/jobs/job-a/verification?verificationId=verification-a');signal=active;return response.promise;},post:async()=>frame});
    const reading=session.refresh();session.close();expect(signal?.aborted).toBe(true);
    response.resolve(frame);await reading;expect(session.getSnapshot().frame).toBeNull();
  });
  it('continues or skips only by explicit action and returns a validated updated task',async()=>{
    const sent:unknown[]=[];const queued=waitingJob({status:'queued',verification:undefined});
    const session=createBrowserVerificationSession('job-a','verification-a',{read:async()=>frame,post:async(path,body)=>{sent.push({path,body});return queued;}});
    expect(await session.complete('skip',value=>validateBrowserJob('job-a',value))).toEqual(queued);
    expect(sent).toEqual([{path:'/api/browser/jobs/job-a/verification/continue?pages=true',body:{requestId:expect.any(String),verificationId:'verification-a',action:'skip'}}]);
    expect(session.getSnapshot().frame).toBeNull();
  });
  it('keeps the Bing fallback available even when the screenshot cannot be loaded',async()=>{
    const queued=waitingJob({status:'queued',verification:undefined});
    const session=createBrowserVerificationSession('job-a','verification-a',{read:async()=>{throw Error('image unavailable');},post:async()=>queued});
    await session.refresh();expect(session.getSnapshot().requiresRefresh).toBe(true);
    expect(await session.complete('skip',value=>validateBrowserJob('job-a',value))).toEqual(queued);
  });
  it('locks input while disabled and discards an in-flight screenshot until manual refresh',async()=>{
    const response=deferred<unknown>();let count=0;
    const session=createBrowserVerificationSession('job-a','verification-a',{read:async()=>{count++;return count===1?response.promise:frame;},post:async()=>frame});
    const reading=session.refresh();session.setEnabled(false);response.resolve(frame);await reading;
    expect(session.getSnapshot().frame).toBeNull();session.setEnabled(true);
    expect(session.getSnapshot().requiresRefresh).toBe(true);expect(count).toBe(1);
    await session.refresh();expect(session.getSnapshot().frame?.id).toBe('frame-a');
  });
  it('renders a named modal with human controls and the exact origin, without embedding another session',()=>{
    const html=renderToStaticMarkup(<BrowserVerificationDialog job={waitingJob()} disabled={false} onClose={()=>{}} onJobUpdated={()=>{}} validateJob={value=>validateBrowserJob('job-a',value)}/>);
    expect(html).toContain('<dialog');expect(html).toContain('aria-modal="true"');expect(html).toContain('aria-labelledby=');
    for(const text of ['https://www.google.com','直接轻点或滑动网页','键盘','更多','验证后继续','改用 Bing','关闭验证窗口'])expect(html).toContain(text);
    expect(html).not.toContain('<iframe');expect(html).not.toContain('target="_blank"');
  });
});
const renderJob = (extra: Partial<Parameters<typeof BrowserJobView>[0]> = {}) => renderToStaticMarkup(<BrowserJobView job={waitingJob()} online fresh busy={false} lockedCardIds={[]} onRespond={()=>{}} onStop={()=>{}} onRefresh={()=>{}} {...extra}/>);

describe('human browser verification handoff',()=>{
  it('offers human verification and locks ordinary refresh and existing cards',()=>{
    const html=renderJob();
    expect(html).toContain('Google 需要你验证');expect(html).toContain('https://www.google.com');
    expect(html).toMatch(/<button(?![^>]*disabled)[^>]*>打开验证网页/);
    expect(html).toMatch(/<button[^>]*disabled[^>]*>更新网页信息/);
    expect(html).toMatch(/<button[^>]*disabled[^>]*>旧操作/);
    expect(html).not.toContain('<iframe');
  });
  it('keeps the handoff disabled while offline, stale, or busy',()=>{
    for(const state of [{online:false},{fresh:false},{busy:true}])expect(renderJob(state)).toMatch(/<button[^>]*disabled[^>]*>打开验证网页/);
  });
  it('accepts verification metadata retained during resume and hides the interactive handoff',()=>{
    for(const status of ['queued','running'] as const){
      const job=waitingJob({status});expect(validateBrowserJob(job.id,job).status).toBe(status);
      expect(renderJob({job})).not.toContain('打开验证网页');
    }
  });
  it('rejects invalid verification metadata and accepts the verification search state',()=>{
    expect(validateBrowserJob('job-a',waitingJob({searches:[{query:'Python',createdAt:'2026-10-14',attempts:[{provider:'google',status:'verification',message:'请验证'}],results:[]}]})).verification?.id).toBe('verification-a');
    for(const verification of [null,{id:'',provider:'google',origin:'https://www.google.com'},{id:'v',provider:'bing',origin:'https://www.google.com'},{id:'v',provider:'google',origin:'javascript:alert(1)'},{id:'v',provider:'google',origin:'https://www.google.com/sorry'},{id:'v',provider:'google',origin:'https://user:secret@www.google.com'},{id:'v',provider:'google',origin:'https://attacker.example'},{id:'v',provider:'google',origin:'https://www.google.com.attacker.example'}])expect(()=>validateBrowserJob('job-a',waitingJob({verification:verification as any}))).toThrow();
    expect(()=>validateBrowserJob('job-a',waitingJob({status:'completed'}))).toThrow();
  });
  it('rejects an old card dispatch before it reaches the server during verification',async()=>{
    let requests=0;
    await expect(dispatchBrowserResponse(waitingJob(),{requestId:'r',cardId:'choice',optionId:'next'},async()=>{requests++;return waitingJob();})).rejects.toThrow();
    expect(requests).toBe(0);
  });
});
