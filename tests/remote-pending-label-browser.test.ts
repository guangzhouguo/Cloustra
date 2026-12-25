import {it,expect} from 'vitest';
import {createServer} from 'vite';
import {chromium} from 'playwright-core';
import {directBusinessFixture} from './helpers/direct-business-fixture';
import {matchRemoteCall} from '../src/shared/remote/registry';

it('recovers ambiguous imports silently on reload without retiring or replaying them',async()=>{
 const f=await directBusinessFixture(),vite=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await vite.listen();
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844}});page.setDefaultTimeout(7000);
  await page.addInitScript(config=>(window as any).businessConfig=config,{thread:f.thread,csrfToken:f.csrfToken});
  await page.routeWebSocket('**/events',socket=>socket.close());
  const operations:string[]=[];
  await page.route('**/api/**',async route=>{
   const req=route.request(),url=new URL(req.url()),json=(body:unknown,status=200)=>route.fulfill({status,json:body});
   if(url.pathname==='/api/mobile/access')return json({mode:'public',paired:true,enabled:true,cloudInbox:false});
   const call=matchRemoteCall(req.method(),url.pathname+url.search,req.postData()?req.postDataJSON():undefined);if(!call)return json({error:'unmapped fixture'},404);
   operations.push(call.operation);
   const result=await f.app.locals.executeRemote(call,{accessMode:'public',principal:f.principal,csrfToken:f.csrfToken,signal:new AbortController().signal,assertAuthorized(){}});return json(result.body,result.status);
  });
  await page.goto(`http://127.0.0.1:${(vite.httpServer!.address()as {port:number}).port}/tests/fixtures/direct-business.html`);
  const id=await page.evaluate(async thread=>{const t=await(new Function('return import("/src/client/remote-transport.ts")'))();return(await t.prepareRemoteUpload({operation:'documents.postCodexSessionsByThreadIdDocumentsUpload',params:{threadId:thread},query:{}},new File(['pending native bytes'],'report.docx',{type:'application/octet-stream'}))).requestId;},f.thread);
  await page.reload();
  await expect.poll(()=>operations.includes('core.mutationReceipt'),{timeout:10000}).toBe(true);
  expect(await page.getByText(/待核对操作/).count()).toBe(0);
  expect(await page.getByLabel('我已核对实际状态').count()).toBe(0);
  const pending=await page.evaluate(async()=>{const t=await(new Function('return import("/src/client/remote-transport.ts")'))();return t.pendingRemoteMutations();});
  expect(pending).toContainEqual(expect.objectContaining({requestId:id,pending:true}));
  expect(operations).not.toContain('documents.postCodexSessionsByThreadIdDocumentsUpload');
 }finally{await browser.close();await vite.close();await f.close();}
},30000);
