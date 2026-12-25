import {it,expect} from 'vitest';
import {createServer as createViteServer} from 'vite';
import {chromium} from 'playwright-core';
import {randomUUID} from 'node:crypto';

it('shows only the current session’s page shortcut and passes only the directory ID',async()=>{
 const vite=await createViteServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});
 await vite.listen();
 const browser=await chromium.launch();
 try{
  const page=await browser.newPage(),calls:string[]=[],opened:string[]=[];
  const a=randomUUID(),b=randomUUID();
  await page.exposeFunction('showPage',(id:string)=>opened.push(id));
  await page.addInitScript(()=>{(window as any).cloustraPages={show:(window as any).showPage};});
  page.on('request',r=>{if(r.url().includes('/api/browser/human'))calls.push(r.method());});
  await page.route('**/api/browser/human',r=>r.fulfill({json:{requests:[
   {id:a,sessionId:'session-a',label:'网页 A'},{id:b,sessionId:'session-b',label:'网页 B'}
  ]}}));
  await page.goto('http://127.0.0.1:'+(vite.httpServer!.address() as any).port+'/tests/fixtures/human-handoff.html');
  for(const label of ['A','B']){
   await page.getByRole('button',{name:'Agent '+label}).click();
   await page.getByRole('button',{name:'打开网页 · 网页 '+label}).click({timeout:5000});
   await page.locator('main .session-page-prompt').waitFor({state:'detached',timeout:1500});
  }
  await page.getByRole('button',{name:'Agent A'}).click();
  await Promise.all([page.waitForResponse(r=>r.url().endsWith('/api/browser/human')),page.reload()]);
  expect(await page.locator('main button:visible').count()).toBe(0);
  await page.getByRole('button',{name:'其他页面'}).click();
  expect(await page.locator('main button:visible').count()).toBe(0);
  expect(opened).toEqual([a,b]);expect(new Set(calls)).toEqual(new Set(['GET']));
 }finally{await browser.close();await vite.close();}
},30000);

it('never turns old login history into links and drops closed pages without reloading',async()=>{
 const vite=await createViteServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});
 await vite.listen();
 const browser=await chromium.launch();
 try{
  const page=await browser.newPage({viewport:{width:390,height:760}}),opened:string[]=[];
  await page.exposeFunction('showPage',(id:string)=>opened.push(id));
  await page.addInitScript(()=>{(window as any).cloustraPages={show:(window as any).showPage};});
  const legacy=['handed-back','cancelled','page-lost','waiting-human'].map(status=>({
   id:randomUUID(),taskId:randomUUID(),sessionId:'session-a',label:'阿里云',status
  }));
  const links=['财务'.repeat(80),'日报','地图'].map(label=>({id:randomUUID(),label,sessionId:'session-a'}));
  let requests:unknown[]=[...legacy,...links,{id:randomUUID(),sessionId:'session-b',label:'其他会话'}];
  await page.route('**/api/browser/human',r=>r.fulfill({json:{requests}}));
  await page.goto('http://127.0.0.1:'+(vite.httpServer!.address() as any).port+'/tests/fixtures/human-handoff.html');
  await page.locator('main button').first().waitFor({timeout:5000});
  expect(await page.getByText(/阿里云|其他会话/).count()).toBe(0);
  const menu=page.getByRole('group',{name:'会话网页'});
  expect(await menu.getByRole('button',{name:/^打开网页/}).count()).toBe(3);
  const box=(await menu.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);expect(box.x+box.width).toBeLessThanOrEqual(390);
  expect(await menu.evaluate(e=>e.scrollWidth<=e.clientWidth)).toBe(true);
  await page.evaluate(()=>{(window as any).cloustraPages.show=async()=>{throw Error('接管未完成');};});
  await menu.getByRole('button',{name:'打开网页 · 日报'}).click();
  await menu.getByText('接管未完成').waitFor({timeout:1500});
  expect(await menu.getByRole('button',{name:/^打开网页/}).count()).toBe(3);
  await menu.getByRole('button',{name:'关闭提示 · 日报'}).click({timeout:1500});
  expect(await menu.getByText('接管未完成').count()).toBe(0);
  expect(await menu.getByText('地图').count()).toBe(1);
  expect(opened).toEqual([]);
  await page.reload();
  await menu.getByText('地图').waitFor({timeout:4000});
  expect(await menu.getByText('日报',{exact:true}).count()).toBe(0);
  requests=[...links,{...links[1],promptId:randomUUID()}];
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await menu.getByText('日报',{exact:true}).waitFor({timeout:2500});
  await page.evaluate(()=>{(window as any).cloustraPages.show=(window as any).showPage;});
  await menu.getByRole('button',{name:'打开网页 · 日报'}).click();
  await menu.getByText('日报',{exact:true}).waitFor({state:'detached',timeout:1500});
  expect(opened).toEqual([links[1].id]);
  expect(await menu.getByRole('button',{name:/^打开网页/}).count()).toBe(2);
  requests=[{...links[1],promptId:randomUUID()}];
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await menu.getByText('日报',{exact:true}).waitFor({timeout:1500});
  expect(await menu.getByRole('button',{name:/^打开网页/}).count()).toBe(1);
  requests=legacy;
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await page.locator('main button').first().waitFor({state:'detached',timeout:1500});
  expect(await page.getByText(/阿里云/).count()).toBe(0);
 }finally{await browser.close();await vite.close();}
},30000);

it('dismisses a slow shortcut immediately without blocking another or resurrecting the old prompt',async()=>{
 const vite=await createViteServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});
 await vite.listen();
 const browser=await chromium.launch();
 try{
  const context=await browser.newContext({viewport:{width:390,height:760}});
  const page=await context.newPage();
  const requests=['旧任务','新任务'].map(label=>({id:randomUUID(),promptId:randomUUID(),sessionId:'session-a',label}));
  await page.addInitScript(old=>{
   (window as any).cloustraPages={show:(id:string)=>id===old?new Promise((_,reject)=>{(window as any).finish=()=>reject(Error('late'));}):Promise.resolve()};
  },requests[0].id);
  await page.route('**/api/browser/human',r=>r.fulfill({json:{requests}}));
  const url='http://127.0.0.1:'+(vite.httpServer!.address() as any).port+'/tests/fixtures/human-handoff.html';
  await page.goto(url);
  const action=(name:string)=>page.getByRole('button',{name});
  await action('打开网页 · 旧任务').click({timeout:5000});
  await action('关闭提示 · 旧任务').click({timeout:1500});
  expect(await action('打开网页 · 新任务').isEnabled()).toBe(true);
  await action('打开网页 · 新任务').click({timeout:1500});
  await page.evaluate(()=>(window as any).finish());
  await page.locator('main .session-page-prompt').waitFor({state:'detached',timeout:1500});
  const next=await context.newPage();
  await next.route('**/api/browser/human',r=>r.fulfill({json:{requests}}));
  await next.addInitScript(()=>{(window as any).cloustraPages={show:async()=>{}};});
  await next.goto(url);
  await next.getByText('新任务',{exact:true}).waitFor({timeout:4000});
  expect(await next.getByText('旧任务',{exact:true}).count()).toBe(0);
 }finally{await browser.close();await vite.close();}
},30000);
