import {it,expect} from 'vitest';import {createServer} from 'vite';import {chromium} from 'playwright-core';
it('automatically recovers a lost send response using the same request ID without a manual review action',async()=>{
 const vite=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await vite.listen();const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage();page.setDefaultTimeout(7000);const id='11111111-1111-4111-8111-111111111111',requests:any[]=[],lookups:string[]=[];
  const catalog={connected:true,source:'owner-brain',account:'chatgpt',models:[{id:'test',name:'Test',defaultEffort:'low',efforts:['low'],isDefault:true}],error:''};
  const session:any={id,title:'发送恢复',projectId:null,cwd:'/target',model:'test',effort:'low',state:'completed',messages:[],pending:[],nativeThreadId:'original',turnId:null,inferenceSource:'owner-brain',error:'',updatedAt:'now'};
  await page.route('**/api/**',async r=>{const path=new URL(r.request().url()).pathname;let value:any={};
   if(path==='/api/codex-server')value={catalog,projects:[],sessions:[session]};else if(path.endsWith('/connect'))value=catalog;else if(path.endsWith('/messages')){
    requests.push(r.request().postDataJSON());return r.abort('failed');
   }else if(path.endsWith('/deliveries')){
    const {requestId,text}=requests[0],stamp=new Date().toISOString();
    lookups.push(new URL(r.request().url()).searchParams.get('requestIds')??'');
    value=[{id:requestId,requestId,threadId:id,text,turnId:'turn-one',status:'completed',createdAt:stamp,updatedAt:stamp,error:null}];
   }else if(path.includes(id))value=session;
   await r.fulfill({json:value});
  });
  await page.goto('http://127.0.0.1:'+(vite.httpServer!.address() as any).port+'/tests/fixtures/collaboration-session.html');
  await page.getByLabel('发送给 Codex Server',{exact:true}).fill('原消息只执行一次');await page.getByRole('button',{name:'发送',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector<HTMLTextAreaElement>('textarea[aria-label="发送给 Codex Server"]')?.value==='');expect(requests).toHaveLength(1);expect(lookups).toEqual([requests[0].requestId]);expect(await page.getByRole('button',{name:/核对/}).count()).toBe(0);
 }finally{await browser.close();await vite.close();}
},15000);
it('embeds the original conversation, keeps older messages and disables offline sends without losing drafts',async()=>{const vite=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await vite.listen();const browser=await chromium.launch({channel:'chrome',headless:true});try{const page=await browser.newPage();page.setDefaultTimeout(6000);const id='11111111-1111-4111-8111-111111111111',catalog={connected:true,source:'owner-brain',account:'chatgpt',models:[{id:'test',name:'Test',defaultEffort:'low',efforts:['low'],isDefault:true}],error:''},session={id,title:'协作对话',projectId:null,cwd:'/target',model:'test',effort:'low',state:'completed',messages:[{id:'m2',role:'assistant',text:'最新原记录'}],pending:[],nativeThreadId:'original',turnId:null,history:{before:'m2',total:2},inferenceSource:'owner-brain',error:'',updatedAt:'now'};let sends=0;await page.route('**/api/**',async r=>{const path=new URL(r.request().url()).pathname;let value:any={};if(path==='/api/codex-server')value={catalog,projects:[],sessions:[session]};else if(path.endsWith('/connect'))value=catalog;else if(path.includes(id))value=path.endsWith('/history')?{...session,messages:[{id:'m1',role:'user',text:'更早原记录'}],history:{before:null,total:2}}:session;if(path.endsWith('/messages'))sends++;await r.fulfill({json:value});});await page.goto('http://127.0.0.1:'+(vite.httpServer!.address() as any).port+'/tests/fixtures/collaboration-session.html');await page.getByRole('button',{name:'读取更早记录'}).click();await page.getByText('更早原记录',{exact:true}).waitFor();await page.waitForTimeout(1500);expect(await page.getByText('更早原记录',{exact:true}).isVisible()).toBe(true);expect(await page.getByRole('button',{name:'新建会话',exact:true}).count()).toBe(0);expect(await page.getByRole('button',{name:'核对进度',exact:true}).count()).toBe(0);await page.getByLabel('发送给 Codex Server',{exact:true}).fill('保留草稿');await page.getByRole('button',{name:'测试连接'}).click();expect(await page.getByRole('button',{name:'发送',exact:true}).isDisabled()).toBe(true);expect(await page.getByLabel('发送给 Codex Server',{exact:true}).inputValue()).toBe('保留草稿');expect(sends).toBe(0);}finally{await browser.close();await vite.close();}},20000);

it('keeps a connection failure visible while history polling succeeds, then recovers on retry',async()=>{
 const vite=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await vite.listen();const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage();page.setDefaultTimeout(6000);
  const id='11111111-1111-4111-8111-111111111111',reason='主机推理组件缺失，请更新主机。';
  const session={id,title:'连接验收',projectId:null,cwd:'/target',model:'test',effort:'low',state:'completed',messages:[],pending:[],nativeThreadId:'original',turnId:null,inferenceSource:'owner-brain',error:'',updatedAt:'now'};
  let connects=0,reads=0,catalog:any={connected:false,account:'unavailable',models:[],error:''};
  await page.route('**/api/**',async r=>{
   const path=new URL(r.request().url()).pathname;let value:any={};
   if(path==='/api/codex-server')value={catalog,projects:[],sessions:[session]};
   else if(path.endsWith('/connect')){connects++;catalog=connects===1?{...catalog,error:reason}:{connected:true,source:'owner-brain',account:'chatgpt',error:'',models:[{id:'test',name:'Test',defaultEffort:'low',efforts:['low'],isDefault:true}]};value=catalog;}
   else if(path.includes(id)){reads++;value=session;}
   await r.fulfill({json:value});
  });
  await page.goto('http://127.0.0.1:'+(vite.httpServer!.address() as any).port+'/tests/fixtures/collaboration-session.html');
  await page.getByText(reason,{exact:true}).waitFor();
  await page.waitForTimeout(2700);expect(reads).toBeGreaterThan(1);
  expect(await page.getByText(reason,{exact:true}).isVisible()).toBe(true);
  await page.getByRole('button',{name:'连接主机',exact:true}).click();
  await page.getByText('已连接',{exact:true}).waitFor();expect(await page.getByText(reason,{exact:true}).count()).toBe(0);
  await page.getByLabel('发送给 Codex Server',{exact:true}).fill('恢复后的草稿');
  expect(await page.getByRole('button',{name:'发送',exact:true}).isEnabled()).toBe(true);
 }finally{await browser.close();await vite.close();}
},20000);

it('steers the acknowledged turn while its first HTTP reply is still in flight and retries only the same follow-up',async()=>{
 const vite=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await vite.listen();
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage();page.setDefaultTimeout(6000);
  const id='11111111-1111-4111-8111-111111111111';
  const catalog={connected:true,account:'chatgpt',models:[{id:'m',name:'M',efforts:['low'],defaultEffort:'low',isDefault:true}],error:''};
  const session:any={id,title:'协作任务',projectId:null,cwd:'/fixture',model:'m',effort:'low',state:'completed',messages:[],pending:[],nativeThreadId:'thread',turnId:null,error:'',updatedAt:'now'};
  const posts:Array<Record<string,unknown>>=[];let finishFirst:()=>void=()=>{};
  await page.route('**/api/**',async route=>{
   const path=new URL(route.request().url()).pathname;let value:unknown={};
   if(path==='/api/codex-server')value={capabilities:{collaboration:1,history:true,steer:1},catalog,projects:[],sessions:[session]};
   else if(path.endsWith('/connect'))value=catalog;
   else if(path.endsWith('/messages')){
    const body=route.request().postDataJSON();posts.push(body);
    if(posts.length===2)return route.abort('failed');
    session.state='running';session.canSteer=true;session.turnId='turn-one';session.messages.push({id:body.requestId,text:body.text,role:'user',turnId:session.turnId});
    value=structuredClone(session);
    if(posts.length===1){value={...session,state:'sending',turnId:null};await new Promise<void>(r=>finishFirst=r);}
   }else if(path.endsWith('/deliveries'))value=[];
   else if(path.includes(id))value=session;
   await route.fulfill({json:value});
  });
  await page.goto('http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port+'/tests/fixtures/collaboration-session.html');
  const box=page.getByRole('textbox',{name:'发送给 Codex Server'});
  await box.fill('第一条');await page.getByRole('button',{name:'发送',exact:true}).click();
  await page.getByText('正在处理',{exact:true}).waitFor();
  await box.fill('补充同一个任务');await box.press('Enter');
  const retry=page.getByRole('button',{name:'主机尚无回执，重试原请求',exact:true});
  await retry.waitFor();
  expect(posts).toHaveLength(2);
  await retry.click();
  await expect.poll(()=>posts.length,{timeout:7000}).toBe(3);
  expect(posts[0]).not.toHaveProperty('expectedTurnId');
  expect(posts[1]).toMatchObject({text:'补充同一个任务',expectedTurnId:'turn-one',model:'m',effort:'low'});
  expect(posts[2]).toEqual(posts[1]);expect(posts[1].requestId).not.toBe(posts[0].requestId);
  await expect.poll(()=>box.inputValue()).toBe('');
  await box.fill('下一条草稿');
  const oldReply=page.waitForResponse(r=>r.url().endsWith('/messages')&&r.request().postDataJSON()?.text==='第一条');
  finishFirst();await (await oldReply).finished();
  await page.getByRole('button',{name:'追问当前任务'}).waitFor();expect(await box.inputValue()).toBe('下一条草稿');
 }finally{await browser.close();await vite.close();}
},20000);

it('recovers a saved follow-up outside the latest history page without resending or polling settled receipts',async()=>{
 const vite=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await vite.listen();
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage(),id='11111111-1111-4111-8111-111111111111',requestId=crypto.randomUUID();
  const sent={requestId,text:'较早的追问',model:'m',effort:'low',expectedTurnId:'turn-one'};
  await page.addInitScript(({id,sent})=>{
   sessionStorage.setItem('codex-server:attempts',JSON.stringify([[id,sent]]));
   sessionStorage.setItem('codex-server:drafts',JSON.stringify({[id]:sent.text}));
  },{id,sent});
  const messages=Array.from({length:150},(_,i)=>({id:'reply-'+i,role:'assistant',ordinal:i+2,text:'记录 '+i}));
  const catalog={connected:true,account:'chatgpt',models:[{id:'m',name:'M',defaultEffort:'low',efforts:['low'],isDefault:true}],error:''};
  let settled=false,reads=0,posts=0;const lookups:string[]=[];
  const stamp=()=>settled?'2026-01-01T00:00:01Z':'2026-01-01T00:00:00Z';
  const session=()=>({id,title:'较长的协作会话',cwd:'/fixture',projectId:null,model:'m',effort:'low',state:'running',canSteer:true,
   pending:[],messages,turnId:'turn-one',nativeThreadId:'native',error:'',updatedAt:stamp(),history:{before:messages[0].id,total:152}});
  await page.route('**/api/**',async r=>{
   const url=new URL(r.request().url());
   if(url.pathname.endsWith('/deliveries')){
    lookups.push(url.searchParams.get('requestIds')??'');
    return r.fulfill({json:[{id:requestId,requestId,threadId:id,text:sent.text,turnId:settled?'turn-one':null,
     status:settled?'running':'submitting',createdAt:stamp(),updatedAt:stamp(),error:null}]});
   }
   if(url.pathname.endsWith('/messages'))posts++;
   if(url.pathname.endsWith('/sessions/'+id))reads++;
   const value=url.pathname==='/api/codex-server'?{capabilities:{steer:1},catalog,projects:[],sessions:[session()]}:
    url.pathname.endsWith('/connect')?catalog:session();
   await r.fulfill({json:value});
  });
  await page.goto('http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port+'/tests/fixtures/collaboration-session.html');
  const box=page.getByRole('textbox',{name:'发送给 Codex Server'});
  await expect.poll(()=>reads,{timeout:6000}).toBeGreaterThan(1);
  expect(lookups).toEqual([requestId]);expect(await box.isDisabled()).toBe(true);
  settled=true;await expect.poll(()=>box.isEnabled(),{timeout:6000}).toBe(true);
  expect(await box.inputValue()).toBe('');await box.fill('下一条');
  const previous=reads;await expect.poll(()=>reads,{timeout:6000}).toBeGreaterThan(previous);
  expect(lookups).toEqual([requestId,requestId]);expect(posts).toBe(0);expect(await box.inputValue()).toBe('下一条');
 }finally{await browser.close();await vite.close();}
},15000);

it('requires a negotiated active turn with no outstanding prompt and retains a rejected follow-up as a draft',async()=>{
 const vite=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await vite.listen();
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage();page.setDefaultTimeout(5500);
  const id='11111111-1111-4111-8111-111111111111',posts:any[]=[];
  const uploaded=crypto.randomUUID(),prepared=crypto.randomUUID();
  let steer=false,canSteer=false,turnId:string|null='original',pending:any[]=[];const messages:any[]=[];
  const catalog={connected:false,account:'unavailable',models:[],error:'下一轮的目录不可用'};
  const session=()=>({id,title:'执行中',projectId:null,cwd:'/fixture',model:'admitted-model',effort:'medium',state:'running',messages,pending,canSteer,turnId,nativeThreadId:'native',error:'',updatedAt:'now'});
  await page.route('**/api/**',async r=>{
   const path=new URL(r.request().url()).pathname;
   if(path.endsWith('/inputs/capabilities'))return r.fulfill({json:{sessionFiles:true,preparedInputs:true}});
   if(path==='/api/upload-transfers')return r.fulfill({status:404,json:{error:'transfer route unavailable'}});
   if(path.endsWith('/codex-images'))return r.fulfill({json:{id:uploaded,name:'fixture.png',mimeType:'image/png',size:68,url:'/api/attachments/'+uploaded}});
   if(path.endsWith('/documents/inputs')){
    const {requestId,messageRequestId,imageIds}=r.request().postDataJSON();
    expect(imageIds).toEqual([uploaded]);return r.fulfill({json:{requestId,messageRequestId,attachmentIds:[prepared],files:[]}});
   }
   if(path.endsWith('/messages')){
    const body=r.request().postDataJSON();posts.push(body);
    if(posts.length===1)return r.fulfill({status:409,json:{error:'当前轮次已变更，请刷新。'}});
    if(posts.length===3){
     messages.push({id:body.requestId,role:'user',text:body.text,steerTurnId:turnId,turnId,delivery:{status:'failed',error:'模型执行中断。'}});
    }else{
     messages.push({id:body.requestId,role:'user',text:body.text,steerTurnId:turnId,delivery:{status:'delivery_unknown',error:'原生送达待核实。'}});
    }
    return r.fulfill({json:session()});
   }
   const value=path==='/api/codex-server'?{catalog,projects:[],sessions:[session()],capabilities:{collaboration:1,history:true,...steer&&{steer:1}}}:path.endsWith('/connect')?catalog:path.includes(id)?session():{};
   await r.fulfill({json:value});
  });
  await page.goto('http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port+'/tests/fixtures/collaboration-session.html');
  const box=page.getByRole('textbox',{name:'发送给 Codex Server'}),send=page.getByRole('button',{name:'发送',exact:true}),follow=page.getByRole('button',{name:'追问当前任务'});
  await page.getByText('正在处理',{exact:true}).waitFor();await box.fill('保留追问');expect(await send.isDisabled()).toBe(true);await box.press('Enter');
  steer=true;await page.reload();await page.getByText('正在处理',{exact:true}).waitFor();
  expect(await send.isDisabled()).toBe(true);await box.press('Enter');
  canSteer=true;pending=[{id:'p',kind:'approval',title:'确认',detail:''}];await page.reload();await page.getByText('等待你的回答',{exact:true}).waitFor();
  expect(await send.isDisabled()).toBe(true);await box.press('Enter');
  turnId=null;pending=[];await page.reload();await page.getByText('正在处理',{exact:true}).waitFor();expect(await send.isDisabled()).toBe(true);await box.press('Enter');expect(posts).toHaveLength(0);
  turnId='original';await page.reload();await follow.waitFor();
  const choosing=page.waitForEvent('filechooser');await page.getByRole('button',{name:'添加图片或文件'}).click();await page.getByRole('button',{name:'从本机选择',exact:true}).click();
  await (await choosing).setFiles({name:'fixture.png',mimeType:'image/png',
   buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aSxkAAAAASUVORK5CYII=','base64')});
  await expect.poll(()=>page.locator('.codex-draft-image.ready').count()).toBe(1);
  await follow.click();
  await page.getByText('当前轮次已变更，请刷新。',{exact:true}).waitFor();
  expect(await box.inputValue()).toBe('保留追问');
  expect(posts).toEqual([{requestId:expect.any(String),text:'保留追问',model:'admitted-model',effort:'medium',attachmentIds:[prepared],expectedTurnId:'original'}]);
  await follow.click();await expect.poll(()=>posts.length).toBe(2);
  expect(posts[1]).toEqual({...posts[0],requestId:expect.any(String)});
  expect(posts[1].requestId).not.toEqual(posts[0].requestId);
  await page.getByRole('alert').filter({hasText:'原生送达待核实'}).waitFor();
  await expect.poll(()=>box.inputValue()).toBe('');
  await box.fill('另一个补充');await follow.click();
  await expect.poll(()=>posts.length).toBe(3);
  await expect.poll(()=>box.inputValue()).toBe('');
 }finally{await browser.close();await vite.close();}
},20000);
