import {afterAll,beforeAll,expect,it,vi} from 'vitest';
import {createServer,type Server} from 'node:http';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {ChatGptBrowserHost} from '../src/server/browser/chatgpt/host.js';
import {ChatGptBrowserStore} from '../src/server/browser/chatgpt/store.js';
import {ChatGptBrowserService} from '../src/server/browser/chatgpt/service.js';
let directory:string,server:Server,origin:string,host:ChatGptBrowserHost,store:ChatGptBrowserStore,service:ChatGptBrowserService;
const owner={kind:'paired' as const,computerId:randomUUID(),sessionId:randomUUID(),origin:'https://phone.test'};
beforeAll(async()=>{
 directory=await mkdtemp(join(tmpdir(),'butler-chat-login-'));
 server=createServer((_q,r)=>{r.setHeader('Content-Type','text/html');r.end('<style>*{caret-color:transparent}</style><input type="password" aria-label="Password" autofocus><p>Login</p>');});
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));origin=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
 host=new ChatGptBrowserHost({dataDir:directory,allowTestOrigins:[origin]});store=new ChatGptBrowserStore(join(directory,'browser/chatgpt/state.sqlite'));
 service=new ChatGptBrowserService({host,store});
});
afterAll(async()=>{await service?.close();store?.close();server?.closeAllConnections();await new Promise<void>(r=>server?.close(()=>r()));await rm(directory,{recursive:true,force:true});});
it('opens independently of model configuration and rejects other devices or revoked ownership',async()=>{
 const window=await service.open(owner,randomUUID());
 await expect(service.frame({...owner,sessionId:randomUUID()},window.windowId)).rejects.toMatchObject({status:403});
 await expect(service.frame(owner,window.windowId,undefined,()=>{throw Object.assign(Error('revoked'),{status:403});})).rejects.toMatchObject({status:403});
 const f=await service.frame(owner,window.windowId);expect(f).toMatchObject({windowId:window.windowId,origin,width:480,height:800});
 await service.closeWindow(owner,window.windowId,randomUUID());await expect(service.frame(owner,window.windowId)).rejects.toMatchObject({status:409});
});
it('consumes each frame/input once and never stores password payloads',async()=>{
 const window=await service.open(owner,randomUUID()),f=(await service.frame(owner,window.windowId))!;
 const input={...window,requestId:randomUUID(),frameId:f.id,action:{kind:'text' as const,text:'password-secret-987654'}};
 const result=await service.input(owner,input);expect(result.id).not.toBe(f.id);
 await expect(service.input(owner,input)).rejects.toMatchObject({status:409});
 expect(await host.withPage(p=>p.locator('input').inputValue())).toBe('password-secret-987654');
 expect((await readFile(join(directory,'browser/chatgpt/state.sqlite'))).includes(Buffer.from('password-secret'))).toBe(false);
 await expect(service.input(owner,{...input,requestId:randomUUID(),generation:randomUUID(),frameId:result.id})).rejects.toMatchObject({status:409});
});
it('rejects stale pixels and 30 second expired receipts before writing',async()=>{
 const window=await service.open(owner,randomUUID()),f=(await service.frame(owner,window.windowId))!;
 await host.withPage(p=>p.locator('p').evaluate(el=>{el.textContent='Changed page';}));
 await expect(service.input(owner,{...window,requestId:randomUUID(),frameId:f.id,action:{kind:'text',text:'bad'}})).rejects.toMatchObject({status:409});
 const next=(await service.frame(owner,window.windowId))!,now=Date.now();const clock=vi.spyOn(Date,'now').mockReturnValue(now+30001);
 try{await expect(service.input(owner,{...window,requestId:randomUUID(),frameId:next.id,action:{kind:'text',text:'expired'}})).rejects.toMatchObject({status:409});}finally{clock.mockRestore();}
 expect(await host.withPage(p=>p.locator('input').inputValue())).not.toContain('bad');
});
it('invalidates windows on generation rotation and does not delete the profile',async()=>{
 const window=await service.open(owner,randomUUID());store.rotateGeneration();
 await expect(service.frame(owner,window.windowId)).rejects.toMatchObject({status:409});
 expect((await service.status()).canCreateChat).toBe(false);
});
it('refuses an oversized capture before returning pixels or authorizing input',async()=>{
 const window=await service.open(owner,randomUUID());
 const context=await host.withPage(async p=>p.context());
 const spy=vi.spyOn(context,'newCDPSession').mockResolvedValue({send:async(method:string)=>method==='Page.getLayoutMetrics'?{cssVisualViewport:{pageX:0,pageY:0}}:{data:'A'.repeat(8*1024*1024)},detach:async()=>{}} as never);
 try{await expect(service.frame(owner,window.windowId)).rejects.toMatchObject({status:413});}finally{spy.mockRestore();}
});
it('deduplicates simultaneous opens and lets a new authorized device replace a revoked window',async()=>{
 let authorized=true;const guard=()=>{if(!authorized)throw Object.assign(Error('revoked'),{status:403});};
 const requestId=randomUUID(),[a,b]=await Promise.all([service.open(owner,requestId,guard),service.open(owner,requestId,guard)]);
 expect(a).toEqual(b);
 const previousPage=await host.withPage(async page=>{await page.locator('input').fill('previous-device-code');await page.context().addCookies([{name:'login-kept',value:'yes',url:origin}]);return page;});
 authorized=false;
 const nextOwner={...owner,sessionId:randomUUID()},next=await service.open(nextOwner,randomUUID());expect(next.windowId).not.toBe(a.windowId);
 await service.closeWindow(nextOwner,next.windowId,randomUUID());
 expect(previousPage.isClosed()).toBe(true);
 expect(await host.withPage(page=>page.locator('input').inputValue())).toBe('');
 expect(await host.withPage(page=>page.context().cookies(origin))).toEqual(expect.arrayContaining([expect.objectContaining({name:'login-kept',value:'yes'})]));
});
it('discards a closed window form when a different paired owner opens it',async()=>{
 const a={...owner,sessionId:randomUUID()},window=await service.open(a,randomUUID());
 const page=await host.withPage(async p=>{await p.locator('input').fill('unsubmitted-form');return p;});
 await service.closeWindow(a,window.windowId,randomUUID());
 await service.open({...owner,sessionId:randomUUID()},randomUUID());
 expect(page.isClosed()).toBe(true);expect(await host.withPage(p=>p.locator('input').inputValue())).toBe('');
});
