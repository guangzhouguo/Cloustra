import { expect, it } from 'vitest';
import { createServer } from 'vite';
import { chromium } from 'playwright-core';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentCapabilities, AgentView, AgentHandoff } from '../src/shared/agents';
it('requires preview and approval; restores reads without posting on reload at phone and iPad sizes',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'agents-browser-')),vite=await createServer({cacheDir:dir,server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();const browser=await chromium.launch({channel:'chrome',headless:true});
 try{for(const size of [{width:390,height:844},{width:768,height:1024},{width:1024,height:768}]){
 const page=await browser.newPage({viewport:size});page.setDefaultTimeout(5000);const writes:string[]=[],sid='11111111-1111-4111-8111-111111111111',mid='22222222-2222-4222-8222-222222222222';
 const cap:AgentCapabilities={version:1,enabled:true,experimental:true,canRead:true,canWrite:true,canApprove:true,configured:true,model:'deepseek-v4-flash',streamMode:'assistant-message',automaticRouting:false,replyRouting:'manual',attachments:false,maxText:16000,maxSteps:12,runTimeoutMs:180000,maxQueued:16,codex:{canSend:true,state:'ready',reason:''}};
 const view:AgentView={session:{id:sid,requestId:sid,owner:'local',title:'测试会话',model:'deepseek-v4-flash',createdAt:'now'},runs:[],messages:[{id:mid,sessionId:sid,runId:mid,role:'assistant',text:'需要用户批准的最终回答',final:true,createdAt:'now'}],handoffs:[],replies:[],cursor:1};
 await page.route('**/api/**',async route=>{const req=route.request(),url=new URL(req.url()),path=url.pathname;if(req.method()==='POST')writes.push(path);
 if(path==='/api/agents/capabilities')return route.fulfill({json:cap});
 if(path==='/api/harness/sessions')return route.fulfill({json:[view.session]});
 if(path===`/api/harness/sessions/${sid}`)return route.fulfill({json:view});
 if(path.endsWith('/events'))return route.fulfill({json:{cursor:1,events:[],reset:false}});
 if(path==='/api/apps/codex/sessions')return route.fulfill({json:{items:[{id:'target',title:'空闲测试目标',archived:false}],total:1}});
 if(path==='/api/handoffs'){const body=req.postDataJSON();const h={id:'handoff',sessionId:sid,actor:'local',status:'pending_approval',hop:1,deadline:Date.now()+180000,envelope:{...body,from:{agent:'harness',sessionId:sid,messageId:mid},to:{agent:'codex',sessionId:'target'},correlationId:'correlation'}} as AgentHandoff;view.handoffs=[h];return route.fulfill({json:h});}
 if(path==='/api/handoffs/handoff/reply/approve'){view.replies[0].status='forwarded';return route.fulfill({json:view.replies[0]});}
 if(path==='/api/handoffs/handoff/approve'){view.handoffs[0].status='delivered';return route.fulfill({json:view.handoffs[0]});}
 return route.fulfill({status:404,json:{error:'fixture missing'}});});
 await page.goto(`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}/tests/fixtures/agents.html`);
 await page.getByRole('button',{name:'交给 Codex 处理',exact:true}).waitFor();expect(writes).toEqual([]);
 await page.getByRole('button',{name:'交给 Codex 处理',exact:true}).click();await page.getByLabel('目标原会话').selectOption('target');expect(writes).toEqual([]);
 await page.getByRole('button',{name:'创建待审批交接',exact:true}).click();await page.getByRole('button',{name:'批准并发送一次',exact:true}).waitFor();expect(writes).toEqual(['/api/handoffs']);
 const button=page.getByRole('button',{name:'批准并发送一次',exact:true});expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);await button.click();await expect.poll(()=>writes.length).toBe(2);
 await page.reload();await page.getByText('Codex 已接收或排队',{exact:true}).waitFor();expect(writes).toHaveLength(2);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);expect(await page.locator('.handoff-card').count()).toBe(1);
 view.handoffs[0].status='completed';view.replies=[{id:'handoff',sessionId:sid,source:{handoffId:'handoff',threadId:'target',turnId:'exact-turn',messageId:'exact-final',correlationId:'correlation'},revision:'a'.repeat(64),text:'需要确认才能交回 DSH 的 Codex 最终回复',status:'pending_approval',createdAt:'now',deadline:Date.now()+180000}];
 await page.reload();await page.getByRole('button',{name:'预览交回 DSH',exact:true}).waitFor();expect(writes).toHaveLength(2);
 await page.getByRole('button',{name:'预览交回 DSH',exact:true}).click();expect(writes).toHaveLength(2);await page.getByRole('button',{name:'关闭回流预览',exact:true}).click();expect(writes).toHaveLength(2);
 await page.getByRole('button',{name:'预览交回 DSH',exact:true}).click();const approveReply=page.getByRole('button',{name:'确认并交回 DSH 一次',exact:true});expect((await approveReply.boundingBox())!.height).toBeGreaterThanOrEqual(44);await approveReply.click();await expect.poll(()=>writes.length).toBe(3);
 expect(writes[2]).toBe('/api/handoffs/handoff/reply/approve');await page.reload();await page.getByText('已交回 DSH',{exact:true}).waitFor();expect(writes).toHaveLength(3);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);await page.close();
 }}finally{await browser.close();await vite.close();await rm(dir,{recursive:true,force:true});}
},45000);
