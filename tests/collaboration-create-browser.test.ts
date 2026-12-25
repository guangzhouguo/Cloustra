import {it,expect} from 'vitest';
import {createServer} from 'vite';
import {chromium} from 'playwright-core';
it('selects native or Server on desktop and phone, and preserves the legacy host request',async()=>{
 const vite=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await vite.listen();const browser=await chromium.launch({channel:'chrome',headless:true});
 try{for(const [width,legacy] of [[1440,false],[390,false],[390,true]] as const){
  const page=await browser.newPage({viewport:{width,height:900}});page.setDefaultTimeout(5000);const bodies:any[]=[];
  await page.route('**/api/workspace/sessions',async route=>{const body=route.request().postDataJSON();bodies.push(body);await route.fulfill({json:{session:{id:crypto.randomUUID(),projectId:body.projectId,title:body.title,cwd:'/fixture',nativeThreadId:null,agent:'codex',collaboration:'no_execute',archived:false,updatedAt:'now',summary:null},connected:false,note:''}});});
  await page.goto(`http://127.0.0.1:${(vite.httpServer!.address() as any).port}/tests/fixtures/collaboration-create.html${legacy?'?legacy=1':''}`);
  const dialog=page.getByRole('dialog',{name:'新建会话'});await dialog.getByLabel('会话名称').fill('测试原会话');
  expect(await dialog.getByLabel('会话模式').inputValue()).toBe(legacy?'server':'native');
  await dialog.getByRole('button',{name:'创建会话',exact:true}).click();await expect.poll(()=>bodies.length).toBe(1);
  expect(bodies[0].mode).toBe(legacy?undefined:'native');
  if(!legacy){await dialog.getByLabel('会话模式').selectOption('server');await dialog.getByRole('button',{name:'创建会话',exact:true}).click();await expect.poll(()=>bodies.length).toBe(2);expect(bodies[1].mode).toBe('server');expect(bodies[1].requestId).not.toBe(bodies[0].requestId);}
  await page.close();
 }}finally{await browser.close();await vite.close();}
},30000);

it('refreshes stale settings without resubmitting or carrying permissions to another mode',async()=>{
 const vite=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await vite.listen();
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844}});page.setDefaultTimeout(5000);
  let reads=0,posts=0;
  await page.route('**/api/workspace/projects/*/session-options?mode=*',route=>{
   const permissions=++reads===1?[{id:'workspace',label:'工作区',description:''}]:[{id:'read-only',label:'只读',description:''}];
   return route.fulfill({json:{models:[],permissions,defaults:{}}});
  });
  await page.route('**/api/workspace/sessions',route=>{posts++;return route.fulfill({status:400,json:{error:'权限已变更'}});});
  await page.goto(`http://127.0.0.1:${(vite.httpServer!.address() as any).port}/tests/fixtures/collaboration-create.html`);
  const dialog=page.getByRole('dialog',{name:'新建会话'}),permission=dialog.getByLabel('权限模式');
  const create=dialog.getByRole('button',{name:'创建会话',exact:true});
  await dialog.getByLabel('会话名称').fill('更新设置');
  await permission.selectOption('workspace');await create.click();
  await dialog.getByText('权限已变更',{exact:true}).waitFor();
  await expect.poll(()=>reads).toBe(2);
  await permission.locator('option[value="read-only"]').waitFor({state:'attached'});
  expect(await create.isDisabled()).toBe(true);
  await permission.selectOption('read-only');
  expect(await create.isEnabled()).toBe(true);
  expect(await dialog.getByText('权限已变更',{exact:true}).count()).toBe(0);
  await dialog.getByLabel('会话模式').selectOption('server');
  await expect.poll(()=>permission.inputValue()).toBe('');
  expect(posts).toBe(1);
 }finally{await browser.close();await vite.close();}
},30000);
