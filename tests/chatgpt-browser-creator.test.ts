import {afterAll,beforeAll,expect,it} from 'vitest';
import {createServer,type Server} from 'node:http';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {ChatGptBrowserHost} from '../src/server/browser/chatgpt/host.js';
import {ChatGptWebCreator} from '../src/server/browser/chatgpt/creator.js';
import {ChatGptBrowserService} from '../src/server/browser/chatgpt/service.js';
import {ChatGptBrowserStore} from '../src/server/browser/chatgpt/store.js';
import {observeChatGptPage} from '../src/server/browser/chatgpt/page.js';
let server:Server,host:ChatGptBrowserHost,creator:ChatGptWebCreator,store:ChatGptBrowserStore,service:ChatGptBrowserService,directory:string,origin:string,html:string,mode='Chat',lost=false;
let generation=randomUUID(),events:string[]=[],submissions:string[]=[],echo=false,redirectExisting=false;
beforeAll(async()=>{
 html=await readFile(new URL('./fixtures/chatgpt-create.html',import.meta.url),'utf8');
 server=createServer(async(q,r)=>{if(q.url==='/'&&redirectExisting){r.writeHead(302,{Location:'/c/11111111-1111-4111-8111-111111111111'});r.end();return;}if(q.url==='/submitted'){let text='';for await(const c of q)text+=c;submissions.push(text);events.push('one-submit');r.end();return;}const stored=q.url==='/c/11111111-1111-4111-8111-111111111111'?(submissions.at(-1)??'').replaceAll('&','&amp;').replaceAll('<','&lt;'):'';r.setHeader('Content-Type','text/html');r.end(html.replace('MODE',mode).replace('<section id="messages"></section>',`<section id="messages">${stored?`<div data-message-author-role="${echo?'assistant':'user'}">${stored}</div>`:''}</section>`).replace("if(!location.search.includes('lost'))",lost?'if(false)':'if(true)'));});
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));origin=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
 directory=await mkdtemp(join(tmpdir(),'butler-chat-creator-'));host=new ChatGptBrowserHost({dataDir:directory,allowTestOrigins:[origin]});creator=new ChatGptWebCreator({host,getGeneration:()=>generation});
 store=new ChatGptBrowserStore(join(directory,'browser/chatgpt/state.sqlite'));service=new ChatGptBrowserService({host,store});
});
afterAll(async()=>{await host?.close();store?.close();server?.closeAllConnections();await new Promise<void>(r=>server?.close(()=>r()));await rm(directory,{recursive:true,force:true});});
const send=(beforeDispatch=async()=>{events.push('persist-dispatch');})=>creator.dispatchNewChat({generation,prompt:'Exact private first message\n<xml>保持原文</xml>',signal:new AbortController().signal,beforeDispatch});
it('refuses Work, unknown controls, expired generation and failed persistence without submitting',async()=>{
 for(const m of ['Work','Unrecognized']){mode=m;expect((await send()).phase).toBe('not-sent');}
 mode='Chat';expect((await creator.dispatchNewChat({generation:randomUUID(),prompt:'wrong',signal:new AbortController().signal,beforeDispatch:async()=>{throw Error('must not persist');}})).phase).toBe('not-sent');
 expect((await send(async()=>{throw Error('disk failed');})).phase).toBe('not-sent');expect(submissions).toEqual([]);
});
it('persists first, dispatches once through the rich editor, and reads only the actual URL ID',async()=>{
 events=[];const result=await send();
 expect(result).toEqual({phase:'unconfirmed',threadId:'11111111-1111-4111-8111-111111111111'});expect(events).toEqual(['persist-dispatch','one-submit']);
 expect(submissions).toEqual(['Exact private first message\n<xml>保持原文</xml>']);
});
it('keeps a possibly sent outcome uncertain when navigation is lost, without retry',async()=>{
 lost=true;const count=submissions.length;const result=await send();lost=false;
 expect(result).toEqual({phase:'unconfirmed'});expect(submissions.length).toBe(count+1);
});
it('rechecks generation after persistence and never sends on abort',async()=>{
 const count=submissions.length;expect((await send(async()=>{generation=randomUUID();})).phase).toBe('not-sent');
 const abort=new AbortController();abort.abort();expect((await creator.dispatchNewChat({generation,prompt:'cancelled',signal:abort.signal,beforeDispatch:async()=>{}})).phase).toBe('not-sent');expect(submissions.length).toBe(count);
});
it('never submits into an existing conversation after an entry redirect or a pre-submit route change',async()=>{
 const count=submissions.length;redirectExisting=true;
 try{expect((await send()).phase).toBe('not-sent');}finally{redirectExisting=false;}
 expect(submissions.length).toBe(count);
 const page=await host.withPage(async p=>p);
 expect((await send(async()=>{await page.evaluate(()=>history.replaceState({},'', '/c/11111111-1111-4111-8111-111111111111'));})).phase).toBe('not-sent');
 expect(submissions.length).toBe(count);
});
it('excludes manual input during automatic dispatch',async()=>{
 const window=await service.open({kind:'local'},randomUUID()),frame=(await service.frame({kind:'local'},window.windowId))!;
 let release!:()=>void,entered!:()=>void;const wait=new Promise<void>(r=>release=r),ready=new Promise<void>(r=>entered=r);
 const creating=send(async()=>{entered();await wait;});await ready;
 await expect(service.input({kind:'local'},{...window,frameId:frame.id,requestId:randomUUID(),action:{kind:'text',text:'interfere'}})).rejects.toMatchObject({status:409});
 release();await creating;
});
it('requires the exact private user marker, ignoring assistant echoes and transcript mode chrome',async()=>{
 const id='11111111-1111-4111-8111-111111111111',marker=submissions.at(-1)!;
 expect(await creator.assertPrivateThread(id,marker)).toBe(true);
 expect(await creator.assertPrivateThread(id,marker,'A reply missing from this webpage')).toBe(false);
 expect(await creator.assertPrivateThread(id,marker.slice(0,5))).toBe(false);
 echo=true;expect(await creator.assertPrivateThread(id,marker)).toBe(false);echo=false;
 expect(await creator.assertPrivateThread(randomUUID(),marker)).toBe(false);
 await host.withPage(async p=>{await p.goto(origin);await p.locator('nav').evaluate(el=>document.querySelector('article')!.append(el));expect((await observeChatGptPage(p)).mode).toBe('unknown');});
});
