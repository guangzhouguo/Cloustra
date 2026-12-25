import {it,expect} from 'vitest';
import {createServer as viteServer} from 'vite';
import {createServer} from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {chromium} from 'playwright-core';
import express from 'express';
import {createApp} from '../src/server/app';
import {Store} from '../src/server/store';
import {PublicAccess} from '../src/server/public-access';
import {createPublicServer} from '../src/server/public-routes';
import {FriendsService} from '../src/server/friends/service';
import {friendRoutes} from '../src/server/friends/routes';
import type {CodexAdapter} from '../src/server/adapters/codex';

it('generates and accepts permanent friend cards from a paired phone-sized browser',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'friends-phone-ui-')),origin='https://phone.example';
 const store=new Store(join(directory,'state.sqlite')),access=new PublicAccess({dataDir:directory,origin});
 const app=createApp({store,publicAccess:access,adapter:{} as CodexAdapter,projectRoot:process.cwd(),dataDir:directory,token:'local-owner',credentialConfigured:false,runtime:{send:async()=>{throw Error('No phone agent should run');},stop:async()=>{},close:async()=>{}}});
 const other=new FriendsService({directory:join(directory,'other'),name:'好友的 Mac',projectRoot:process.cwd()}),otherApp=express();otherApp.use('/friend-link',friendRoutes(other).peer);
 const local=createServer(app),remote=createPublicServer(app),peer=createServer(otherApp),servers=[local,remote,peer];
 for(const server of servers)await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 const base=(server:typeof local)=>'http://127.0.0.1:'+(server.address() as {port:number}).port;
 const vite=await viteServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const phone=access.pair(access.createInvite().token,'手机'),page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  await page.addInitScript(csrf=>sessionStorage.setItem('friend-test-token',csrf),phone.session.csrfToken);
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/api/friends**',async route=>{
   const req=route.request(),url=new URL(req.url());
   const response=await route.fetch({url:base(remote)+url.pathname+url.search,headers:{...req.headers(),Host:'phone.example',Origin:origin,Cookie:'__Host-butler-public='+phone.token}});
   await route.fulfill({response});
  });
  await page.goto(`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}/tests/fixtures/friends.html?public=1`);
  await page.getByLabel('我的云舱连接地址').fill(origin);
  await expect.poll(()=>page.getByRole('button',{name:'生成好友名片',exact:true}).isEnabled()).toBe(true);
  await page.getByRole('button',{name:'生成好友名片',exact:true}).click();
  await expect.poll(()=>page.getByLabel('我的好友名片').count()).toBe(1);
  const card=await page.getByLabel('我的好友名片').inputValue();expect(JSON.parse(card).baseUrl).toBe(origin);
  await page.getByRole('button',{name:'生成好友名片',exact:true}).click();expect(await page.getByLabel('我的好友名片').inputValue()).toBe(card);
  await page.getByLabel('我的云舱连接地址').fill(base(local));
  await page.getByLabel('粘贴好友名片').fill(other.contactCard(base(peer)));
  await page.getByRole('button',{name:'添加为好友',exact:true}).click();
  await expect.poll(()=>page.getByRole('heading',{name:'好友的 Mac',exact:true}).count()).toBe(1);
  await page.getByLabel('好友私信').fill('手机无需 agent 也能聊天');await page.getByRole('button',{name:'发送消息',exact:true}).click();
  await expect.poll(()=>other.view().messages[0]?.text).toBe('手机无需 agent 也能聊天');
  await page.reload();await expect.poll(()=>page.getByRole('heading',{name:'好友的 Mac',exact:true}).count()).toBe(1);
  expect(await page.locator('body').evaluate(n=>n.scrollWidth<=window.innerWidth)).toBe(true);
  expect(await page.locator('body').innerText()).not.toContain('24 小时');expect(errors).toEqual([]);
  // A newer preview may still be served by a legacy host. Its old response
  // must never be offered as a permanent card.
  await page.route('**/api/friends',async route=>{
   const response=await route.fetch({url:base(remote)+'/api/friends',headers:{Host:'phone.example',Origin:origin,Cookie:'__Host-butler-public='+phone.token}});
   const legacy=await response.json();delete legacy.contactCards;await route.fulfill({response,json:legacy});
  });
  await page.reload();await expect.poll(()=>page.getByRole('heading',{name:'好友的 Mac',exact:true}).count()).toBe(1);
  await page.locator('.friend-add summary').click();
  expect(await page.getByRole('button',{name:'生成好友名片',exact:true}).isEnabled()).toBe(false);
  expect(await page.locator('body').innerText()).toContain('当前主机尚不支持长期好友名片');
 }finally{
  await browser.close();await vite.close();for(const server of servers){server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));}
  await other.close();await app.locals.closeFriends?.();await app.locals.closeSponsoredAgents?.();app.locals.closeMspaceShares?.();app.locals.closeUploadTransfers?.();await app.locals.directManager?.close();app.locals.remoteReceipts?.close();store.close();await rm(directory,{recursive:true,force:true,maxRetries:3,retryDelay:100});
 }
},45000);
