import {it,expect} from 'vitest';
import {createServer as viteServer} from 'vite';
import {createServer} from 'node:http';
import {mkdtemp,mkdir,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import express from 'express';
import {chromium} from 'playwright-core';
import {FriendsService} from '../src/server/friends/service';
import {friendRoutes} from '../src/server/friends/routes';
it('pairs, chats, runs a remote task and preserves isolated session targets through the browser',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'friend-browser-'));const services:FriendsService[]=[],servers:ReturnType<typeof createServer>[]=[];
 const vite=await viteServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const endpoints=[];
  for(const name of ['笔记本测试端','Mac mini 测试端']){const service=new FriendsService({directory:join(directory,name),name,projectRoot:process.cwd(),factory:async cb=>({start:async()=>{},stop:async()=>{},close:async()=>{},text:async()=>{const r=await cb.execute('recipient_files',{operation:'list',path:''});cb.onEvent({type:'delta',id:'reply',text:r.success?'目录读取成功':'读取失败'});cb.onEvent({type:'complete',status:r.success?'completed':'failed'});}})});services.push(service);const routes=friendRoutes(service),app=express();app.use('/friend-link',routes.peer);app.use('/api/friends',(req,res,next)=>{res.locals.accessMode='local';if(req.method!=='GET'&&req.header('X-Butler-Token')!=='friend-browser-fixture')return res.sendStatus(403);next();},routes.owner);const server=createServer(app);servers.push(server);await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));endpoints.push('http://127.0.0.1:'+(server.address() as {port:number}).port);}
  const [a,b]=services,[ab,bb]=endpoints;const page=await browser.newPage({viewport:{width:1280,height:1000}});const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/api/friends**',async route=>{const req=route.request(),url=new URL(req.url());const response=await route.fetch({url:ab+url.pathname+url.search});await route.fulfill({response});});
  const url=`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}/tests/fixtures/friends.html`;
  await page.goto(url);await page.getByLabel('我的云舱连接地址').fill(ab);await page.getByLabel('粘贴好友名片').fill(b.invite(bb));await page.getByRole('button',{name:'添加为好友'}).click();
  await expect.poll(()=>page.getByRole('heading',{name:'Mac mini 测试端',exact:true}).count()).toBe(1);
  await page.getByLabel('好友私信').fill('这是浏览器双端消息测试');await page.getByRole('button',{name:'发送消息',exact:true}).click();await expect.poll(()=>b.view().messages.length).toBe(1);
  await page.getByRole('button',{name:'遥控这台电脑',exact:true}).click();await page.getByLabel('远程任务要求').fill('读取目录');await page.getByRole('button',{name:'交给 agent 执行'}).click();
  await expect.poll(()=>a.view().tasks[0]?.status).toBe('failed');await expect.poll(()=>page.getByRole('alert').innerText()).toContain('先在好友页授权');
  const folder=join(directory,'shared');await mkdir(folder);await b.grant(a.self.id,{root:folder,files:true,commands:false});await page.getByRole('button',{name:'交给 agent 执行'}).click();
  await expect.poll(()=>a.view().tasks[0]?.status).toBe('completed');expect(b.view().tasks[0].status).toBe('completed');await page.getByRole('button',{name:/操作记录/}).click();await expect.poll(()=>page.locator('.friend-task').count(),{timeout:8000}).toBe(2);
  // Task admission precedes the next 3 s workspace resource update.
  const completed=page.locator('.friend-task:has(.status-completed)');
  await completed.locator('summary').click({timeout:8000});
  await expect.poll(()=>completed.innerText()).toContain('执行回执');
  await page.screenshot({path:'.local/friends-records-browser.png',fullPage:true});
  await page.getByRole('button',{name:'session-a',exact:true}).click();await page.getByLabel('操作哪台电脑').selectOption(b.self.id);await page.getByLabel('远程任务要求').fill('A 的草稿');
  await page.getByRole('button',{name:'session-b',exact:true}).click();expect(await page.getByLabel('操作哪台电脑').inputValue()).toBe('');await page.getByLabel('操作哪台电脑').selectOption(b.self.id);expect(await page.getByLabel('远程任务要求').inputValue()).toBe('');
  await page.getByRole('button',{name:'session-a',exact:true}).click();await expect.poll(()=>page.getByLabel('操作哪台电脑').inputValue()).toBe(b.self.id);
  await page.getByRole('button',{name:'friends',exact:true}).click();await page.reload();await expect.poll(()=>page.locator('.friend-message').innerText()).toContain('这是浏览器双端消息测试');
  for(const width of [1280,768,390]){await page.setViewportSize({width,height:1000});expect(await page.locator('body').evaluate(n=>n.scrollWidth<=window.innerWidth)).toBe(true);}
  await page.screenshot({path:'.local/friends-mobile-browser.png',fullPage:true});expect(errors).toEqual([]);
 }finally{await browser.close();await vite.close();for(const service of services)await service.close();for(const server of servers){server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));}await rm(directory,{recursive:true,force:true});}
},45000);
