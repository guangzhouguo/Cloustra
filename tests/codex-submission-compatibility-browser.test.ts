import {it,expect} from 'vitest';
import {createServer} from 'vite';
import {chromium} from 'playwright-core';
import type {CodexInteraction} from '../src/shared/codex-interactions';

it.each([false,true])('negotiates submission IDs before one answer and one ignore (modern host: %s)',async modern=>{
 const vite=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await vite.listen();
 const browser=await chromium.launch({channel:'chrome',headless:true});
 const threadId='11111111-1111-4111-8111-111111111111';
 const questions:CodexInteraction[]=[1,2].map(n=>({id:`async:${n}`,threadId,turnId:'turn',sourceItemId:`q-${n}`,state:'unanswered',kind:'question',title:'选择',blocking:false,canIgnore:true,questions:[{id:`q-${n}`,header:'',question:`问题 ${n}？`,isOther:false,isSecret:false,options:[{label:'本机',description:''}]}]}));
 const posts:Array<{path:string;body:Record<string,unknown>;envelope:string|undefined}>=[];let reads=0,recoveries=0;
 try{
  const page=await browser.newPage();page.setDefaultTimeout(6000);
  await page.route('**/api/**',route=>{
   const request=route.request(),url=new URL(request.url()),path=url.pathname;
   if(path==='/api/workspace/directory')return route.fulfill({status:404,json:{}});
   if(path.endsWith('/interactions')){reads++;return route.fulfill({json:{threadId,items:[],questionHistory:questions,...modern?{submissionReceipts:'question-uuid-v1'}:{}}});}
   if(path.endsWith('/interactions/answer')||path.endsWith('/interactions/dismiss')){
    const body=request.postDataJSON();posts.push({path,body,envelope:request.headers()['x-butler-request-id']});
    // An old host strictly rejects the newly introduced property.
    if(!modern&&Object.hasOwn(body,'clientRequestId'))return route.fulfill({status:400,json:{error:'Unknown clientRequestId'}});
    if(path.endsWith('/answer'))return route.fulfill({json:{threadId,requestId:body.requestId,status:'resolved'}});
    return route.fulfill({json:{threadId,nativePanel:'unsupported',items:body.requestIds.map((requestId:string)=>({requestId,status:'ignored'}))}});
   }
   if(path.includes('/submissions/')||path.includes('/mutation-receipts/')){recoveries++;return route.fulfill({status:404,json:{}});}
   return route.fulfill({json:{threadId,activeTurnId:null,canSteer:false,items:[],messages:[],tasks:[],canSend:false}});
  });
  await page.goto(`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}/tests/fixtures/uw-pending.html?public-question`);
  const interactions=page.getByRole('button',{name:'会话交互 · 2 项待处理',exact:true});
  await interactions.waitFor();
  expect(await page.getByRole('button',{name:'打开 Mspace',exact:true}).innerText()).toBe('Mspace');
  await interactions.click();
  const before=reads,dialog=page.getByRole('dialog',{name:'会话交互 · 互动测试',exact:true});
  const panel=dialog.getByRole('region',{name:'当前会话待处理事项',exact:true});
  await panel.waitFor();
  expect(await dialog.getByRole('button',{name:/^(?:ChatGPT|待处理)/}).count()).toBe(0);
  await panel.locator('.codex-interaction-card').filter({hasText:'问题 1？'}).getByRole('button',{name:'本机',exact:true}).click();
  await expect.poll(()=>posts.length).toBe(1);
  if(modern)expect(posts[0].body.clientRequestId).toEqual(expect.any(String));else expect(posts[0].body).not.toHaveProperty('clientRequestId');
  await panel.locator('.codex-interaction-card').filter({hasText:'问题 2？'}).getByRole('button',{name:'忽略此项',exact:true}).click();
  await expect.poll(()=>posts.length).toBe(2);
  await page.getByRole('button',{name:'会话交互',exact:true}).waitFor({state:'attached'});
  for(const post of posts){if(modern){expect(post.body.clientRequestId).toEqual(expect.any(String));expect(post.envelope).toBeUndefined();}else{expect(post.body).not.toHaveProperty('clientRequestId');expect(post.envelope).toEqual(expect.any(String));}}
  expect(reads).toBe(before);expect(recoveries).toBe(0);
 }finally{await browser.close();await vite.close();}
},30000);
