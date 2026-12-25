import type {SessionDetail} from '../src/shared/types';
import {randomUUID} from 'node:crypto';
import type {CodexSendRequest} from '../src/shared/codex-sync';
import {afterAll,beforeAll,expect,it} from 'vitest';
import {createServer,type ViteDevServer} from 'vite';
import express from 'express';
import {chromium,webkit,type Browser,type Page} from 'playwright-core';
import {mkdtemp,mkdir,readFile,rm,realpath,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import {UwDocuments} from '../src/server/uw/documents';
import {SessionFileStore} from '../src/server/uw/session-files';
import {uwDocumentRoutes} from '../src/server/uw/document-routes';
import {OFFICE_WORKSPACE_ID} from '../src/shared/office-workspace';
import {fixturePython} from './helpers/python';

const thread='11111111-1111-4111-8111-111111111111';
const assistantSessions=new Map<string,{id:string;model:string;effort:string}>();
const wordRequests:CodexSendRequest[]=[];let wordSendHold:Promise<void>|undefined;
let home:string,origin:string,files:SessionFileStore,docs:UwDocuments,server:ViteDevServer,browser:Browser;
beforeAll(async()=>{
 home=await realpath(await mkdtemp(join(tmpdir(),'word-document-tabs-')));const project=join(home,'project');await mkdir(project);
 files=new SessionFileStore({dataDir:home,assertThread:()=>{},readContext:async()=>({sessionId:thread,cwd:project,projectRoots:[project]})});
 docs=new UwDocuments({directory:join(home,'documents'),python:resolve('.local/pdf-editor-venv/bin/python'),sessionFiles:files});
 const app=express();app.use(express.json({limit:'2mb'}));app.post('/api/codex-server/connect',(_req,res)=>res.json({connected:true,account:'chatgpt',models:[
  {id:'code-codex',name:'Coding',isDefault:true,efforts:['high'],defaultEffort:'high'},{id:'general-text',name:'General',isDefault:false,efforts:['medium'],defaultEffort:'medium'},
 ]}));
 app.post('/api/codex-server/sessions',(req,res)=>{const key=req.body.requestId;expect(req.body.projectId).toBeNull();if(!assistantSessions.has(key))assistantSessions.set(key,{id:randomUUID(),model:'',effort:''});res.json(assistantSessions.get(key));});
 app.post('/api/codex-server/sessions/:id/settings',(req,res)=>{const session=[...assistantSessions.values()].find(s=>s.id===req.params.id)!;Object.assign(session,req.body);res.json(session);});
 app.get('/api/workspace/directory',(_req,res)=>res.json({projects:[{id:thread,name:'Word',roots:[],nativeProjectId:null}],sessions:[{id:thread,projectId:thread,nativeThreadId:thread,title:'Word 回归',cwd:project,agent:'codex',collaboration:'no_execute',archived:false,updatedAt:'',summary:null}],observedAt:'',sync:{available:true,note:''}}));app.use('/api/uw',uwDocumentRoutes({documents:docs,officeDocuments:docs,readSession:async id=>({session:{id,provider:'codex',archived:false},items:[]} as unknown as SessionDetail),send:async(id,request)=>{expect([...assistantSessions.values()].find(s=>s.id===id)).toMatchObject({model:'general-text',effort:'medium'});wordRequests.push(request);await wordSendHold;return {id:'delivery-'+request.requestId,requestId:request.requestId,threadId:id,text:request.text,status:'accepted',turnId:null,error:null};}}));
 server=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent',plugins:[{name:'word-tabs-api',configureServer(vite){vite.middlewares.use(app);}}]});await server.listen();origin=`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}`;
 browser=await chromium.launch({channel:'chrome',headless:true});
},30000);
afterAll(async()=>{await browser?.close();await server?.close();await docs?.close();files?.close();if(home)await rm(home,{recursive:true,force:true});});

async function createDocumentFixture(name:string,owner=thread){
 const source=join(home,name+'.docx');execFileSync(fixturePython,['-c','from docx import Document\nimport sys\nd=Document();d.add_paragraph("Original text");d.save(sys.argv[1])',source]);
 return {doc:await docs.open(owner,source),source,original:await readFile(source)};
}
async function fixture(name:string,second?:string,native=false,workbench=false,owner=thread,phone=false,engine=browser){
 const data=await createDocumentFixture(name,owner),other=second?await createDocumentFixture(second):undefined,context=await engine.newContext(phone?{viewport:{width:390,height:844},isMobile:true,hasTouch:true}:{viewport:{width:1440,height:1000}}),page=await context.newPage();page.setDefaultTimeout(15000);
 const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
 if(native)await page.addInitScript(()=>{(window as any).cloustraDocumentTabs={version:1,report:async(value:unknown)=>{(window as any).nativeTabs=value;return true;},onCommand:(callback:unknown)=>{(window as any).nativeCommand=callback;return()=>{};}};});
 await page.goto(`${origin}/tests/fixtures/session-office.html?thread=${owner}&id=${data.doc.id}${other?'&second='+other.doc.id:''}${workbench?'&workbench=1':''}${phone?'&phoneShell=1':''}`);
 await page.getByRole('button',{name:'打开 Word',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'Magic Space 文件编辑器',exact:true});
 if(native)await expect.poll(()=>page.evaluate(()=>(window as any).nativeTabs?.tabs.length)).toBe(1);else await page.getByRole('tab',{name:data.doc.name,exact:true}).waitFor();await dialog.getByRole('button',{name:'编辑内容',exact:true}).click();
 const surface=page.frameLocator('iframe[title="Word 可视化编辑"]').first();await surface.getByText('Original text',{exact:true}).waitFor({timeout:45000});
 return {...data,other,context,page,dialog,surface,errors};
}
async function edit(page:Page,text:string){
 await page.frameLocator('iframe[title="Word 可视化编辑"]').first().getByText('Original text',{exact:true}).click();await page.keyboard.press('ControlOrMeta+End');await page.keyboard.insertText(text);
 await expect.poll(()=>page.getByRole('button',{name:'保存 Word',exact:true}).isEnabled()).toBe(true);
}

it('applies an explicit open-with choice to the existing tab and preserves its dirty Office editor',async()=>{
 const {context,page,dialog,doc,surface}=await fixture('打开方式');
 try{
  await edit(page,' 插件草稿');
  const frame=page.frames().find(frame=>frame.url().includes('office.html'))!;
  const openWith=async(name:string)=>{
   await page.getByRole('tab',{name:'工作区',exact:true}).click();
   await page.getByRole('button',{name,exact:true}).click();
  };
  await openWith('用分页批注打开');
  await dialog.getByText('原文修改尚未保存，已暂停新批注',{exact:true}).waitFor();
  expect(await dialog.locator('iframe[title="Word 可视化编辑"]').isVisible()).toBe(false);
  await openWith('用正文编辑打开');
  await surface.getByText('Original text 插件草稿',{exact:true}).waitFor();
  expect(page.frames().find(frame=>frame.url().includes('office.html'))).toBe(frame);
  expect(await page.locator('[data-tool-window-frame][data-tool-kind=document]').count()).toBe(1);
  expect((await docs.get(thread,doc.id)).revision).toBe(0);
  await page.getByRole('button',{name:`关闭 ${doc.name}`,exact:true}).click();
  await dialog.getByRole('button',{name:'保存并退出',exact:true}).click();
  await dialog.waitFor({state:'detached',timeout:30000});
  expect((await docs.get(thread,doc.id)).revision).toBe(1);
 }finally{await context.close();}
},60000);

it('lets the desktop own the tabs without losing editing space, the live editor or the save-before-close flow',async()=>{
 const {context,page,dialog,doc,surface,errors}=await fixture('桌面顶栏',undefined,true);
 try{
  expect(await page.locator('.document-tab-strip').count()).toBe(0);expect(await dialog.boundingBox()).toMatchObject({x:0,y:0,width:1440,height:1000});
  const frame=page.frames().find(frame=>frame.url().includes('office.html'))!;await frame.evaluate(()=>{(window as any).retainedEditor='same-editor';});
  await edit(page,' 顶栏保留');await expect.poll(()=>page.evaluate(()=>(window as any).nativeTabs.tabs[0].dirty)).toBe(true);
  const command=(action:'select'|'close',id:string|null)=>page.evaluate(({action,id})=>(window as any).nativeCommand({action,id}),{action,id});
  const id=await page.evaluate(()=>(window as any).nativeTabs.tabs[0].id);
  await command('select',null);expect(await dialog.isVisible()).toBe(false);expect(await page.locator('.workspace-shell').evaluate(node=>(node as HTMLElement).inert)).toBe(false);
  await command('select',id);await surface.getByText('Original text 顶栏保留',{exact:true}).waitFor();expect(await frame.evaluate(()=>(window as any).retainedEditor)).toBe('same-editor');
  await command('close',id);await dialog.getByRole('button',{name:'继续编辑',exact:true}).click();expect((await docs.get(thread,doc.id)).revision).toBe(0);
  await command('close',id);await dialog.getByRole('button',{name:'保存并退出',exact:true}).click();await dialog.waitFor({state:'detached',timeout:30000});expect((await docs.get(thread,doc.id)).revision).toBe(1);
  await expect.poll(()=>page.evaluate(()=>(window as any).nativeTabs.tabs.length)).toBe(0);expect(errors).toEqual([]);
 }finally{await context.close();}
},60000);

it('embeds Word below a compact tab bar and retains the editor, undo history and drafts across tabs',async()=>{
 const {context,page,dialog,doc,other,surface,errors}=await fixture('标签一','标签二');
 try{
  const bounds=(await dialog.boundingBox())!,frame=(await page.locator('iframe[title="Word 可视化编辑"]').boundingBox())!;
  expect(bounds).toMatchObject({x:0,y:40,width:1440,height:960});expect(frame.y).toBeLessThan(140);expect(frame.height).toBeGreaterThan(800);
  expect(await dialog.locator('.tool-window-header').count()).toBe(0);expect(await dialog.locator('.uw-document-mode-bar').isVisible()).toBe(false);
  await edit(page,' 草稿保留');await surface.locator('body').evaluate(node=>node.dataset.tabProbe='same-editor');
  await page.getByRole('tab',{name:'工作区',exact:true}).click();expect(await dialog.isVisible()).toBe(false);
  await page.getByRole('button',{name:'打开第二份 Word',exact:true}).click();await page.getByRole('tab',{name:other!.doc.name,exact:true}).waitFor();
  await page.getByRole('tab',{name:doc.name,exact:false}).click();await surface.getByText('Original text 草稿保留',{exact:true}).waitFor();expect(await surface.locator('body').getAttribute('data-tab-probe')).toBe('same-editor');
  await surface.getByText('Original text 草稿保留',{exact:true}).click();await page.keyboard.press('ControlOrMeta+Z');await surface.getByText('Original text',{exact:true}).waitFor();await page.keyboard.press('ControlOrMeta+Shift+Z');await surface.getByText('Original text 草稿保留',{exact:true}).waitFor();
  for(const width of [390,1440]){await page.setViewportSize({width,height:1000});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);expect((await dialog.boundingBox())!.height).toBeCloseTo(960,0);}
  await surface.locator('.docx-editor__scroll-container').evaluate(node=>node.scrollTop=0);
  await mkdir('.local/word-tabs-verification',{recursive:true});await page.screenshot({path:'.local/word-tabs-verification/desktop.png'});await page.setViewportSize({width:390,height:850});await page.screenshot({path:'.local/word-tabs-verification/mobile.png'});
  await page.evaluate(()=>{document.documentElement.style.setProperty('--mobile-viewport-height','360px');document.documentElement.style.setProperty('--mobile-viewport-top','24px');});
  expect(await dialog.boundingBox()).toMatchObject({x:0,y:64,width:390,height:320});expect((await page.getByRole('tab',{name:'工作区',exact:true}).boundingBox())!.y).toBeGreaterThanOrEqual(24);
  expect((await docs.get(thread,doc.id)).revision).toBe(0);expect(errors).toEqual([]);
 }finally{await context.close();}
},60000);

it('waits for a successful Word save before closing and reopens the saved Chinese text',async()=>{
 const {context,page,dialog,doc,source,original,errors}=await fixture('保存退出');let release=()=>{};
 try{
  await edit(page,' 保存并退出');let pending=false;const gate=new Promise<void>(done=>release=done);
  await page.route('**/documents/*/native?*',async route=>{if(route.request().method()!=='POST')return route.continue();pending=true;await gate;await route.continue();});
  await page.getByRole('button',{name:`关闭 ${doc.name}`,exact:true}).click();await dialog.getByRole('button',{name:'继续编辑',exact:true}).waitFor();expect(await dialog.getByRole('button',{name:'放弃修改并关闭',exact:true}).isEnabled()).toBe(true);
  await dialog.getByRole('button',{name:'保存并退出',exact:true}).click();await expect.poll(()=>pending).toBe(true);
  expect(await dialog.isVisible()).toBe(true);expect(await dialog.getByRole('button',{name:'放弃修改并关闭',exact:true}).isDisabled()).toBe(true);expect((await docs.get(thread,doc.id)).revision).toBe(0);
  release();await dialog.waitFor({state:'detached',timeout:25000});expect((await docs.get(thread,doc.id)).revision).toBe(1);
  await page.getByRole('button',{name:'打开 Word',exact:true}).click();await page.getByRole('button',{name:'编辑内容',exact:true}).click();await page.frameLocator('iframe[title="Word 可视化编辑"]').getByText('Original text 保存并退出',{exact:true}).waitFor();expect(await readFile(source)).toEqual(original);expect(errors).toEqual([]);
 }finally{release();await context.close();}
},60000);

it('keeps a failed save open and reconciles the same operation after a committed reply is lost',async()=>{
 const {context,page,dialog,doc}=await fixture('核对退出');const requests:{url:string;bytes:Buffer}[]=[];
 try{
  await edit(page,' 不丢失');await page.route('**/documents/*/native?*',async route=>{
   if(route.request().method()!=='POST')return route.continue();requests.push({url:route.request().url(),bytes:route.request().postDataBuffer()!});
   if(requests.length===1){await route.fetch();await route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'模拟保存回执丢失'})});}else await route.continue();
  });
  await page.getByRole('button',{name:`关闭 ${doc.name}`,exact:true}).click();await dialog.getByRole('button',{name:'保存并退出',exact:true}).click();
  await dialog.getByRole('alert').filter({hasText:'模拟保存回执丢失'}).waitFor({timeout:25000});expect(await dialog.isVisible()).toBe(true);expect((await docs.get(thread,doc.id)).revision).toBe(1);
  await dialog.getByRole('button',{name:'保存并退出',exact:true}).click();await dialog.waitFor({state:'detached',timeout:25000});expect(requests).toHaveLength(2);expect(requests[1]).toEqual(requests[0]);expect((await docs.get(thread,doc.id)).revision).toBe(1);
 }finally{await context.close();}
},60000);

it('retains edits on a version conflict and still allows continuing or explicitly discarding',async()=>{
 const {context,page,dialog,doc,surface}=await fixture('冲突保留');
 try{
  await edit(page,' 冲突草稿');await page.route('**/documents/*/native?*',route=>route.request().method()==='POST'?route.fulfill({status:409,contentType:'application/json',body:JSON.stringify({error:'文件版本冲突'})}):route.continue());
  await page.getByRole('button',{name:`关闭 ${doc.name}`,exact:true}).click();await dialog.getByRole('button',{name:'保存并退出',exact:true}).click();await dialog.getByRole('alert').filter({hasText:'文件版本冲突'}).waitFor();
  await dialog.getByRole('button',{name:'继续编辑',exact:true}).click();await surface.getByText('Original text 冲突草稿',{exact:true}).waitFor();expect((await docs.get(thread,doc.id)).revision).toBe(0);
  await page.getByRole('button',{name:`关闭 ${doc.name}`,exact:true}).click();await dialog.getByRole('button',{name:'放弃修改并关闭',exact:true}).click();await dialog.waitFor({state:'detached'});expect((await docs.get(thread,doc.id)).revision).toBe(0);
 }finally{await context.close();}
},60000);

it('also saves and exits through the lightweight Word editor',async()=>{
 const {context,page,dialog,doc}=await fixture('轻量退出');
 try{
  await dialog.locator('.office-rich-note summary').click();await dialog.getByRole('button',{name:'切换轻量模式',exact:true}).click();
  await dialog.getByRole('textbox',{name:'段落 1',exact:true}).fill('轻量模式修改');await page.getByRole('button',{name:`关闭 ${doc.name}`,exact:true}).click();await dialog.getByRole('button',{name:'保存并退出',exact:true}).click();await dialog.waitFor({state:'detached',timeout:25000});expect((await docs.get(thread,doc.id)).revision).toBe(1);
 }finally{await context.close();}
},60000);

it('saves unfinished Word page comments before exiting the annotation view',async()=>{
 const {context,page,dialog,doc,source,original}=await fixture('批注退出');
 try{
  await dialog.getByRole('button',{name:'浏览与批注',exact:true}).click();await dialog.getByRole('button',{name:'高亮',exact:true}).click();
  const paper=page.locator('.uw-document-page').first();await paper.waitFor();await expect.poll(()=>paper.locator('.uw-document-preview-image').evaluateAll(images=>images.some(image=>(image as HTMLImageElement).naturalWidth>0))).toBe(true);const rect=(await paper.boundingBox())!;
  await page.mouse.move(rect.x+rect.width*.15,rect.y+rect.height*.2);await page.mouse.down();await page.mouse.move(rect.x+rect.width*.3,rect.y+rect.height*.25,{steps:8});await page.mouse.up();
  await dialog.getByRole('button',{name:/^添加批注/}).click();await dialog.getByRole('textbox',{name:'批注意见',exact:true}).fill('退出时保留的批注');
  await page.getByRole('button',{name:`关闭 ${doc.name}`,exact:true}).click();await dialog.getByRole('button',{name:'保存并退出',exact:true}).click();await dialog.waitFor({state:'detached',timeout:25000});
  const saved=await docs.get(thread,doc.id);expect(saved.revision).toBe(1);expect(saved.comments?.map(comment=>comment.text)).toContain('退出时保留的批注');expect(await readFile(source)).toEqual(original);
 }finally{await context.close();}
},60000);


it('shares one live dirty Word editor across all four workbench entries and opens its existing assistant',async()=>{
 const {context,page,doc,surface,errors}=await fixture('统一工作台',undefined,false,true);
 try{
  await edit(page,' 保留工作台草稿');
  const frame=page.frames().find(frame=>frame.url().includes('office.html'))!;
  const token=await frame.evaluate(()=>{const value=crypto.randomUUID();(window as unknown as {workbenchInstance:string}).workbenchInstance=value;return value;});
  expect(await page.locator('.workspace-shell').evaluate(node=>(node as HTMLElement).inert)).toBe(false);
  for(const name of ['文件','项目','任务','应用']){
   await page.getByRole('button',{name:name+'入口',exact:true}).click();
   await page.getByRole('region',{name:name+'入口内容',exact:true}).waitFor();
   await page.getByRole('button',{name:'打开 Word',exact:true}).click();
   await surface.getByText(/保留工作台草稿/).waitFor();
   expect(await frame.evaluate(()=>(window as unknown as {workbenchInstance:string}).workbenchInstance)).toBe(token);
   expect(await page.locator('[data-tool-window-mount][data-document-tab=true]').count()).toBe(1);
  }
  const bar=page.getByRole('form',{name:'快捷 AI 任务',exact:true});
  await bar.getByLabel('快捷任务要求',{exact:true}).fill('请润色当前文件中的任务分工。');await bar.getByRole('button',{name:'交给文件 AI',exact:true}).click();
  const assistant=page.getByRole('complementary',{name:'会话辅助',exact:true});await assistant.waitFor();
  expect(await assistant.getByLabel('修改要求',{exact:true}).inputValue()).toBe('请润色当前文件中的任务分工。');
  expect(await assistant.getByRole('button',{name:'发送修改建议',exact:true}).isEnabled()).toBe(true);
  await page.getByRole('button',{name:'保存 Word',exact:true}).click();await expect.poll(()=>page.getByRole('button',{name:'保存 Word',exact:true}).isDisabled(),{timeout:15000}).toBe(true);
  await expect.poll(()=>assistant.getByRole('button',{name:'发送修改建议',exact:true}).isEnabled()).toBe(true);
  await mkdir('.local/workbench-verification',{recursive:true});
  await page.screenshot({path:'.local/workbench-verification/document-desktop.png'});
  for(const width of [390,1440]){
   await page.setViewportSize({width,height:900});
   const bounds=(await assistant.boundingBox())!;expect(bounds.y+bounds.height).toBeLessThanOrEqual(900);
   expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
   expect((await page.locator('iframe[title="Word 可视化编辑"]').boundingBox())!.height).toBeGreaterThan(450);
   if(width===1440){const editor=(await page.locator('iframe[title="Word 可视化编辑"]').boundingBox())!;expect(editor.x+editor.width).toBeLessThanOrEqual(bounds.x+1);}
   if(width===390)await page.screenshot({path:'.local/workbench-verification/document-phone.png'});
  }
  expect(await frame.evaluate(()=>(window as unknown as {workbenchInstance:string}).workbenchInstance)).toBe(token);
  let sends=0;await page.route('**/api/uw/codex/sessions/'+thread+'/documents/'+doc.id+'/word-assistance',route=>{if(route.request().method()!=='POST')return route.continue();sends++;return route.abort('failed');});
  await assistant.getByRole('button',{name:'发送修改建议',exact:true}).click();await assistant.getByRole('button',{name:'核对同一次修改请求',exact:true}).waitFor();
  expect(await bar.isVisible()).toBe(false);expect(await assistant.getByRole('textbox').count()).toBe(1);
  expect(await assistant.getByLabel('修改要求',{exact:true}).inputValue()).toBe('请润色当前文件中的任务分工。');expect(sends).toBe(1);
  expect(errors).toEqual([]);expect((await docs.list(thread)).items.filter(item=>item.id===doc.id)).toHaveLength(1);
 }finally{await context.close();}
},90000);


it('opens the same recent document from application and file entries and queues AI assistance for a cold editor',async()=>{
 const owner='00000000-0000-4000-8000-00000000000f';
 const {context,page,doc,surface}=await fixture('最近文件统一入口',undefined,false,true,owner);
 try{
  await edit(page,' 跨入口草稿');const frame=page.frames().find(frame=>frame.url().includes('office.html'))!;
  const token=await frame.evaluate(()=>{(window as unknown as {recentInstance:string}).recentInstance='retained';return 'retained';});
  for(const name of ['应用','文件']){
   await page.getByRole('button',{name:name+'入口',exact:true}).click();
   const recent=page.getByRole('region',{name:'文档空间最近文件',exact:true});await recent.getByRole('button',{name:'打开 '+doc.name,exact:true}).click();
   await surface.getByText(/跨入口草稿/).waitFor();expect(await frame.evaluate(()=>(window as unknown as {recentInstance:string}).recentInstance)).toBe(token);
  }
  await page.getByRole('button',{name:'保存 Word',exact:true}).click();await expect.poll(()=>page.getByRole('button',{name:'保存 Word',exact:true}).isDisabled(),{timeout:15000}).toBe(true);
  await page.getByRole('button',{name:'关闭 '+doc.name,exact:true}).click();
  const recent=page.getByRole('region',{name:'文档空间最近文件',exact:true});await recent.getByRole('button',{name:'AI 协作 '+doc.name,exact:true}).click();
  const assistant=page.getByRole('complementary',{name:'会话辅助',exact:true});await assistant.waitFor();
  expect(await assistant.getByRole('combobox').count()).toBe(0);expect(await assistant.getByLabel('修改要求').isVisible()).toBe(true);
  expect((await docs.list(owner)).items.filter(item=>item.id===doc.id)).toHaveLength(1);
 }finally{await context.close();}
},90000);

it('uses the live unsaved Word snapshot, keeps typing during AI work, and merges suggestions with undo and conflict checks',async()=>{
 const {context,page,doc,surface,source,original,errors}=await fixture('边写边改',undefined,false,true);
 try{
  await edit(page,' 用户起始草稿');await page.getByRole('form',{name:'快捷 AI 任务',exact:true}).getByRole('button',{name:'AI 协作',exact:true}).click();
  const assistant=page.getByRole('complementary',{name:'会话辅助',exact:true});
  const panel=assistant.getByRole('region',{name:'Word 修改建议',exact:true}),note=panel.getByLabel('修改要求',{exact:true});
  await note.fill('请润色，保留原意。');let release!:()=>void;wordSendHold=new Promise<void>(resolve=>release=resolve);const count=wordRequests.length;
  await panel.getByRole('button',{name:'发送修改建议',exact:true}).click();await expect.poll(()=>wordRequests.length).toBe(count+1);
  await surface.getByText('Original text 用户起始草稿',{exact:true}).click();await page.keyboard.press('ControlOrMeta+End');await page.keyboard.insertText(' 同时继续输入');release();wordSendHold=undefined;
  await panel.getByText('正在等待 AI 修改，你可以继续编辑；收到结果后直接应用到当前草稿。',{exact:true}).waitFor();
  const request=wordRequests[count],snapshotPath=/\[snapshot.json\]\(<([^>]+)>\)/.exec(request.text)![1],output=/结果路径：([^\n]+)/.exec(request.text)![1];
  const snapshot=JSON.parse(await readFile(snapshotPath,'utf8'));expect(snapshot.paragraphs).toEqual(expect.arrayContaining([expect.objectContaining({text:'Original text 用户起始草稿'})]));expect(snapshot.paragraphs.some((p:{text:string})=>p.text.includes('同时继续输入'))).toBe(false);
  const roots=await docs.wordAssistanceDirectory(thread,doc.id,request.requestId,snapshot.targetThreadId);expect(snapshot.targetThreadId).not.toBe(thread);expect(roots).toEqual([join(snapshotPath.replace(/snapshot.json$/,''),'output')]);await expect(docs.wordAssistanceDirectory(thread,doc.id,request.requestId,'22222222-2222-4222-8222-222222222222')).rejects.toMatchObject({status:403});
  await expect(docs.buildWordAssistance(thread,doc.id,{...snapshot,note:'changed'})).rejects.toMatchObject({status:409});expect((await docs.get(thread,doc.id)).revision).toBe(0);expect(await readFile(source)).toEqual(original);
  const base=snapshot.paragraphs.find((p:{text:string})=>p.text.startsWith('Original text'));
  await writeFile(output,JSON.stringify({suggestions:[{id:'one',paragraphId:base.id,before:base.text,after:base.text.replace('Original','Improved')}]}));
  await surface.getByText('Improved text 用户起始草稿 同时继续输入',{exact:true}).waitFor();
  await surface.getByText('Improved text 用户起始草稿 同时继续输入',{exact:true}).click();await page.keyboard.press('ControlOrMeta+Z');await surface.getByText('Original text 用户起始草稿 同时继续输入',{exact:true}).waitFor();await page.keyboard.press('ControlOrMeta+Shift+Z');await surface.getByText('Improved text 用户起始草稿 同时继续输入',{exact:true}).waitFor();
  await note.fill('再次润色首个词');await panel.getByRole('button',{name:'发送修改建议',exact:true}).click();await expect.poll(()=>wordRequests.length).toBe(count+2);
  const second=wordRequests[count+1],secondInput=JSON.parse(await readFile(/\[snapshot.json\]\(<([^>]+)>\)/.exec(second.text)![1],'utf8')),paragraph=secondInput.paragraphs.find((p:{text:string})=>p.text.startsWith('Improved'));
  expect(secondInput.targetThreadId).toBe(snapshot.targetThreadId);
  await surface.getByText('Improved text 用户起始草稿 同时继续输入',{exact:true}).click();
  await page.keyboard.press('ControlOrMeta+Home');
  for(let index=0;index<'Improved'.length;index++)await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.insertText('User');
  await writeFile(/结果路径：([^\n]+)/.exec(second.text)![1],JSON.stringify({suggestions:[{id:'two',paragraphId:paragraph.id,before:paragraph.text,after:paragraph.text.replace('Improved','Excellent')}]}));
  await panel.getByRole('alert').filter({hasText:'同一处文字'}).waitFor();await surface.getByText('User text 用户起始草稿 同时继续输入',{exact:true}).waitFor();
  await panel.getByRole('button',{name:'忽略建议',exact:true}).click();
  let expectedText='User text 用户起始草稿 同时继续输入';
  for(const [label,transform] of [['补充文字',(text:string)=>text+' AI补充'],['删除英文前缀',(text:string)=>text.replace('User ','')]] as const){
   const beforeCount=wordRequests.length;await note.fill(label);await panel.getByRole('button',{name:'发送修改建议',exact:true}).click();await expect.poll(()=>wordRequests.length).toBe(beforeCount+1);
   const next=wordRequests[beforeCount],basis=JSON.parse(await readFile(/\[snapshot.json\]\(<([^>]+)>\)/.exec(next.text)![1],'utf8')).paragraphs.find((p:{text:string})=>p.text===expectedText);expectedText=transform(expectedText);
   await writeFile(/结果路径：([^\n]+)/.exec(next.text)![1],JSON.stringify({suggestions:[{id:label,paragraphId:basis.id,before:basis.text,after:expectedText}]}));await surface.getByText(expectedText,{exact:true}).waitFor();
  }
  await page.getByRole('button',{name:'保存 Word',exact:true}).click();await expect.poll(()=>page.getByRole('button',{name:'保存 Word',exact:true}).isDisabled(),{timeout:process.platform==='win32'?60000:15000}).toBe(true);expect((await docs.get(thread,doc.id)).revision).toBe(1);
  await mkdir('.local/word-assistance-verification',{recursive:true});await page.screenshot({path:'.local/word-assistance-verification/desktop.png'});await page.setViewportSize({width:390,height:900});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await page.screenshot({path:'.local/word-assistance-verification/mobile.png'});expect(errors).toEqual([]);
  await page.setViewportSize({width:1440,height:1000});await page.getByRole('button',{name:'关闭 '+doc.name,exact:true}).click();await page.getByRole('button',{name:'打开 Word',exact:true}).click();await page.getByRole('button',{name:'编辑内容',exact:true}).click();await page.getByRole('button',{name:'会话辅助',exact:true}).click();await panel.getByRole('button',{name:'应用修改',exact:true}).click();await panel.getByRole('alert').filter({hasText:'重新打开'}).waitFor();expect((await docs.get(thread,doc.id)).revision).toBe(1);
 }finally{wordSendHold=undefined;await context.close();}
},90000);

it('reconciles the same Word suggestion request after a lost reply without recapturing or freezing a newer saved draft',async()=>{
 const {context,page,doc,surface}=await fixture('文字建议重试',undefined,false,true);
 try{
  await edit(page,' 首次草稿');const bar=page.getByRole('form',{name:'快捷 AI 任务',exact:true});await bar.getByRole('button',{name:'AI 协作',exact:true}).click();const assistant=page.getByRole('complementary',{name:'会话辅助',exact:true});const panel=assistant.getByRole('region',{name:'Word 修改建议',exact:true});await panel.getByLabel('修改要求',{exact:true}).fill('润色这段文字');
  const count=wordRequests.length,url='**/api/uw/codex/sessions/'+thread+'/documents/'+doc.id+'/word-assistance';let dropped=false;
  await page.route(url,async route=>{if(route.request().method()==='POST'&&!dropped){dropped=true;await route.fetch();return route.abort('failed');}return route.continue();});
  await panel.getByRole('button',{name:'发送修改建议',exact:true}).click();await panel.getByRole('button',{name:'核对同一次修改请求',exact:true}).waitFor();expect(await panel.getByLabel('修改要求',{exact:true}).isDisabled()).toBe(true);
  await surface.getByText('Original text 首次草稿',{exact:true}).click();await page.keyboard.press('ControlOrMeta+End');await page.keyboard.insertText(' 新保存内容');await page.getByRole('button',{name:'保存 Word',exact:true}).click();await expect.poll(()=>page.getByRole('button',{name:'保存 Word',exact:true}).isDisabled(),{timeout:15000}).toBe(true);
  expect(await bar.isVisible()).toBe(false);expect(await panel.getByLabel('修改要求').inputValue()).toBe('润色这段文字');
  await assistant.getByRole('button',{name:'收起',exact:true}).click();await bar.getByRole('button',{name:'AI 协作',exact:true}).click();await panel.getByRole('button',{name:'核对同一次修改请求',exact:true}).click();await expect.poll(()=>wordRequests.length).toBe(count+2);expect(wordRequests[count+1]).toEqual(wordRequests[count]);expect((await docs.get(thread,doc.id)).revision).toBe(1);
  const first=wordRequests[count],input=JSON.parse(await readFile(/\[snapshot.json\]\(<([^>]+)>\)/.exec(first.text)![1],'utf8'));expect(input.paragraphs.some((p:{text:string})=>p.text.includes('新保存内容'))).toBe(false);
  await expect(docs.wordAssistance('22222222-2222-4222-8222-222222222222',doc.id,first.requestId)).rejects.toMatchObject({status:404});
  await surface.getByText('Original text 首次草稿 新保存内容',{exact:true}).waitFor();
 }finally{await context.close();}
},90000);

async function startDocumentSuggestion(page:Page,note:string){
 const assistant=page.getByRole('complementary',{name:'会话辅助',exact:true});if(!await assistant.isVisible())await page.getByRole('form',{name:'快捷 AI 任务',exact:true}).getByRole('button',{name:'AI 协作',exact:true}).click();
 const panel=assistant.getByRole('region',{name:'Word 修改建议',exact:true});await panel.getByLabel('修改要求',{exact:true}).fill(note);const index=wordRequests.length;
 await panel.getByRole('button',{name:'发送修改建议',exact:true}).click();await expect.poll(()=>wordRequests.length).toBe(index+1);
 const request=wordRequests[index],input=JSON.parse(await readFile(/\[snapshot.json\]\(<([^>]+)>\)/.exec(request.text)![1],'utf8')),output=/结果路径：([^\n]+)/.exec(request.text)![1];
 return {panel,request,input,output};
}
async function expectDocumentApplied(panel:ReturnType<Page['locator']>,title:string){
 const card=panel.getByRole('listitem').filter({hasText:title});await card.getByText('已修改，可在 Word 中撤销',{exact:true}).waitFor();expect(await panel.getByRole('button',{name:'预览当前修改',exact:true}).count()).toBe(0);expect(await panel.locator('pre').count()).toBe(0);return card;
}
async function saveNativeWord(page:Page){await page.getByRole('button',{name:'保存 Word',exact:true}).click();await expect.poll(()=>page.getByRole('button',{name:'保存 Word',exact:true}).isDisabled(),{timeout:15000}).toBe(true);}
function inspectWord(bytes:Buffer){return JSON.parse(execFileSync(fixturePython,['-c','import sys,json,io\nfrom docx import Document\nd=Document(io.BytesIO(sys.stdin.buffer.read()))\nprint(json.dumps({"text":"\\n".join(p.text for p in d.paragraphs),"colors":[str(r.font.color.rgb) for p in d.paragraphs for r in p.runs if r.text],"tables":[[list(c.text for c in row.cells) for row in t.rows] for t in d.tables],"alignment":int(d.paragraphs[0].alignment) if d.paragraphs[0].alignment is not None else None,"orientation":int(d.sections[0].orientation),"left":round(d.sections[0].left_margin.pt),"pictures":len(d.inline_shapes),"footer":d.sections[0].footer.paragraphs[0].text},ensure_ascii=False))'],{input:bytes,encoding:'utf8'}));}

it('automatically applies red font without a preview, preserves new typing, refuses stale replacements, and supports saved undo/redo',async()=>{
 const {context,page,doc,surface,source,original}=await fixture('红色字体协作',undefined,false,true);
 try{
  await edit(page,' 我的草稿');const {panel,input,output}=await startDocumentSuggestion(page,'把全文字体颜色改成红色');expect(input.context.version).toBe(2);
  await surface.getByText('Original text 我的草稿',{exact:true}).click();await page.keyboard.press('ControlOrMeta+End');await page.keyboard.insertText(' AI等待期间输入');
  await writeFile(output,JSON.stringify({summary:'将当前正文设为红色',suggestions:[{id:'red',type:'operation',snapshotId:input.context.id,title:'正文字体改为红色',operations:[{op:'setFont',span:{body:input.context.body},font:{color:'#FF0000'}}]},{id:'stale-body',type:'operation',snapshotId:input.context.id,title:'旧正文整段替换',operations:[{op:'replaceSpan',span:{body:input.context.body},text:'旧快照生成的正文'}]}]}));
  await expectDocumentApplied(panel,'正文字体改为红色');await panel.getByRole('alert').filter({hasText:'替换或删除内容'}).waitFor();await surface.getByText('Original text 我的草稿 AI等待期间输入',{exact:true}).waitFor();
  expect((await docs.get(thread,doc.id)).revision).toBe(0);expect(await readFile(source)).toEqual(original);await saveNativeWord(page);
  const saved=inspectWord((await docs.downloadNative(thread,doc.id)).bytes);expect(saved.text).toBe('Original text 我的草稿 AI等待期间输入');expect(saved.colors.every((color:string)=>color==='FF0000')).toBe(true);
  await surface.getByText(saved.text,{exact:true}).click();await page.keyboard.press('ControlOrMeta+Z');await saveNativeWord(page);expect(inspectWord((await docs.downloadNative(thread,doc.id)).bytes).colors.every((color:string)=>color==='None')).toBe(true);
  const refresh=page.waitForResponse(r=>r.url().includes('/word-assistance')&&r.request().method()==='GET');await panel.getByRole('button',{name:'检查修改建议',exact:true}).click();await refresh;expect(inspectWord((await docs.downloadNative(thread,doc.id)).bytes).colors.every((color:string)=>color==='None')).toBe(true);
  await surface.getByText(saved.text,{exact:true}).click();await page.keyboard.press('ControlOrMeta+Shift+Z');await saveNativeWord(page);expect(inspectWord((await docs.downloadNative(thread,doc.id)).bytes).colors.every((color:string)=>color==='FF0000')).toBe(true);
  await mkdir('.local/word-direct-verification',{recursive:true});await page.screenshot({path:'.local/word-direct-verification/automatic-red-font.png'});
 }finally{await context.close();}
},120000);

it('automatically inserts a real table and changes page setup while refusing an invalid batch atomically',async()=>{
 const {context,page,doc}=await fixture('文档结构协作',undefined,false,true);
 try{
  const first=await startDocumentSuggestion(page,'无效批次不得写入');const section1=first.input.context.records.find((r:any)=>r.query.op==='getSections').result.value.handles[0];
  await writeFile(first.output,JSON.stringify({suggestions:[{id:'invalid',type:'operation',snapshotId:first.input.context.id,title:'无效边距应阻止整批修改',operations:[{op:'setFont',span:{body:first.input.context.body},font:{color:'#FF0000'}},{op:'setPageSetup',section:section1,setup:{leftMargin:-500}}]}]}));
  await first.panel.getByRole('alert').waitFor();expect((await docs.get(thread,doc.id)).revision).toBe(0);expect(await page.getByRole('button',{name:'保存 Word',exact:true}).isDisabled()).toBe(true);
  const {panel,input,output}=await startDocumentSuggestion(page,'插入两行两列表格，并改为横向页面，左边距为36磅');
  const records=input.context.records,section=records.find((r:any)=>r.query.op==='getSections').result.value.handles[0],paragraph=records.find((r:any)=>r.query.op==='getParagraphs'&&r.query.body.ref===input.context.body.ref).result.value.handles[0];
  await writeFile(output,JSON.stringify({suggestions:[
   {id:'table',type:'operation',snapshotId:input.context.id,title:'插入两行两列表格',operations:[{op:'insertTable',span:{body:input.context.body},location:'After',rowCount:2,columnCount:2,values:[['A','B'],['C','D']]}]},
   {id:'spacing',type:'editor-command',snapshotId:input.context.id,title:'原生段落对齐',target:{span:{paragraph},at:'whole'},command:{type:'setAlignment',align:'center'}},
   {id:'layout',type:'operation',snapshotId:input.context.id,title:'横向页面与左边距',operations:[{op:'setPageSetup',section,setup:{orientation:'landscape',leftMargin:36}}]}
  ]}));
  await expectDocumentApplied(panel,'插入两行两列表格');await expectDocumentApplied(panel,'横向页面与左边距');await expectDocumentApplied(panel,'原生段落对齐');await saveNativeWord(page);
  const value=inspectWord((await docs.downloadNative(thread,doc.id)).bytes);expect(value.tables).toEqual([[['A','B'],['C','D']]]);expect(value.alignment).toBe(1);expect(value.orientation).toBe(1);expect(value.left).toBe(36);expect(value.colors.every((color:string)=>color==='None')).toBe(true);
 }finally{await context.close();}
},120000);

it('adds footer text, an inline image, a native watermark, and explicit unsupported feedback through the same review flow',async()=>{
 const {context,page,doc}=await fixture('图文页面协作',undefined,false,true);
 try{
  const {panel,input,output}=await startDocumentSuggestion(page,'添加页脚、图片及草稿水印');
  const footer=input.context.records.find((r:any)=>r.query.op==='getFurniture'&&r.query.kind==='footer'&&r.query.variant==='default').result.value.handle;
  await writeFile(output,JSON.stringify({suggestions:[
   {id:'footer',type:'operation',snapshotId:input.context.id,title:'插入页脚文字',operations:[{op:'insertText',at:{body:footer,at:'start'},text:'协作页脚'}]},
   {id:'picture',type:'operation',snapshotId:input.context.id,title:'插入图片',operations:[{op:'insertInlinePicture',span:{body:input.context.body},location:'End',base64:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='}]},
   {id:'watermark',type:'editor-command',snapshotId:input.context.id,title:'添加草稿水印',command:{type:'setWatermark',watermark:{text:'DRAFT',color:'FF0000'}}},
   {id:'unsupported',type:'unsupported',title:'当前文档无法执行的操作',reason:'此操作需要编辑器未启用的扩展，未修改文档。'}
  ]}));
  await expectDocumentApplied(panel,'插入页脚文字');await expectDocumentApplied(panel,'插入图片');await expectDocumentApplied(panel,'添加草稿水印');
  const unsupported=panel.getByRole('listitem').filter({hasText:'当前文档无法执行的操作'});await unsupported.getByText('此操作需要编辑器未启用的扩展，未修改文档。',{exact:true}).waitFor();expect(await unsupported.getByRole('button',{name:'应用修改',exact:true}).count()).toBe(0);
  await saveNativeWord(page);const bytes=(await docs.downloadNative(thread,doc.id)).bytes,value=inspectWord(bytes);expect(value.pictures).toBe(1);expect(value.footer).toContain('协作页脚');
  const xml=execFileSync(fixturePython,['-c','import sys,io,zipfile\nz=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()))\nprint("\\n".join(z.read(n).decode() for n in z.namelist() if n.startswith("word/header") and n.endswith(".xml")))'],{input:bytes,encoding:'utf8'});expect(xml).toContain('DRAFT');
 }finally{await context.close();}
},120000);

it('explains an old empty text-only result and sends a fresh document request that applies actual font formatting',async()=>{
 const {context,page,doc}=await fixture('旧文字请求升级',undefined,false,true);
 try{
  const legacy=await docs.buildWordAssistance(thread,doc.id,{requestId:randomUUID(),revision:0,targetThreadId:thread,note:'改为红色',paragraphs:[{id:'old-paragraph',text:'Original text'}]});
  await writeFile(/结果路径：([^\n]+)/.exec(legacy.text)![1],JSON.stringify({suggestions:[]}));
  await page.getByRole('form',{name:'快捷 AI 任务',exact:true}).getByRole('button',{name:'AI 协作',exact:true}).click();
  const assistant=page.getByRole('complementary',{name:'会话辅助',exact:true});
  const panel=assistant.getByRole('region',{name:'Word 修改建议',exact:true});await panel.getByText('此前请求仅支持文字建议，未返回文字修改。字体、颜色、表格或排版修改，请重新发送要求。',{exact:true}).waitFor();
  await panel.getByLabel('修改要求',{exact:true}).fill('把全文字体颜色改成红色');const index=wordRequests.length;
  await panel.getByRole('button',{name:'发送修改建议',exact:true}).click();await expect.poll(()=>wordRequests.length).toBe(index+1);
  const request=wordRequests[index],input=JSON.parse(await readFile(/\[snapshot.json\]\(<([^>]+)>\)/.exec(request.text)![1],'utf8'));expect(input.requestId).not.toBe(legacy.requestId);expect(input.context.version).toBe(2);
  await writeFile(/结果路径：([^\n]+)/.exec(request.text)![1],JSON.stringify({suggestions:[{id:'font',type:'operation',snapshotId:input.context.id,title:'全文改红',operations:[{op:'setFont',span:{body:input.context.body},font:{color:'#FF0000'}}]}]}));
  await expectDocumentApplied(panel,'全文改红');await saveNativeWord(page);expect(inspectWord((await docs.downloadNative(thread,doc.id)).bytes).colors.every((color:string)=>color==='FF0000')).toBe(true);
 }finally{await context.close();}
},90000);

it('continues automatic native formatting with the assistant collapsed and preserves the typing caret',async()=>{
 const {context,page,doc,surface}=await fixture('后台自动修改',undefined,false,true);
 try{
  await edit(page,' 正在输入');const {panel,input,output}=await startDocumentSuggestion(page,'将第一段居中');
  const paragraph=input.context.records.find((r:any)=>r.query.op==='getParagraphs'&&r.query.body.ref===input.context.body.ref).result.value.handles[0];
  await page.getByRole('complementary',{name:'会话辅助',exact:true}).getByRole('button',{name:'收起',exact:true}).click();
  await surface.getByText('Original text 正在输入',{exact:true}).click();await page.keyboard.press('ControlOrMeta+End');
  await writeFile(output,JSON.stringify({suggestions:[{id:'center',type:'editor-command',snapshotId:input.context.id,title:'段落居中',target:{span:{paragraph},at:'whole'},command:{type:'setAlignment',align:'center'}}]}));
  await page.locator('.word-assistance').getByText('已修改，可在 Word 中撤销',{exact:true}).waitFor({state:'attached'});await page.keyboard.insertText(' 连续输入');await surface.getByText('Original text 正在输入 连续输入',{exact:true}).waitFor();
  await saveNativeWord(page);const value=inspectWord((await docs.downloadNative(thread,doc.id)).bytes);expect(value.text).toBe('Original text 正在输入 连续输入');expect(value.alignment).toBe(1);
 }finally{await context.close();}
},90000);

it('can stop automatic editing, apply a pending change in one click, and does not replay it after undo',async()=>{
 const {context,page,doc,surface}=await fixture('停止自动修改',undefined,false,true);
 try{
  const {panel,input,output}=await startDocumentSuggestion(page,'润色首词');await panel.getByRole('button',{name:'停止自动修改',exact:true}).click();
  const p=input.paragraphs[0];await writeFile(output,JSON.stringify({suggestions:[{id:'text',paragraphId:p.id,before:p.text,after:'Improved text'}]}));
  await panel.getByRole('button',{name:'应用修改',exact:true}).waitFor();await surface.getByText('Original text',{exact:true}).waitFor();expect((await docs.get(thread,doc.id)).revision).toBe(0);
  await panel.getByRole('button',{name:'应用修改',exact:true}).click();await surface.getByText('Improved text',{exact:true}).waitFor();expect(await panel.locator('pre').count()).toBe(0);
  await surface.getByText('Improved text',{exact:true}).click();await page.keyboard.press('ControlOrMeta+Z');await surface.getByText('Original text',{exact:true}).waitFor();
  const refresh=page.waitForResponse(r=>r.url().includes('/word-assistance')&&r.request().method()==='GET');await panel.getByRole('button',{name:'检查修改建议',exact:true}).click();await refresh;await surface.getByText('Original text',{exact:true}).waitFor();
 }finally{await context.close();}
},90000);

it('recovers a locally backed up Word draft after reload without saving the original, and removes it after explicit save',async()=>{
 const {context,page,doc,source,original}=await fixture('本机恢复验证');
 try{
  await edit(page,' 刷新前未保存');await page.getByText('本机草稿已保存',{exact:true}).waitFor({timeout:15000});expect((await docs.get(thread,doc.id)).revision).toBe(0);expect(await readFile(source)).toEqual(original);
  await page.reload();await page.getByRole('button',{name:'打开 Word',exact:true}).click();await page.getByRole('button',{name:'编辑内容',exact:true}).click();const surface=page.frameLocator('iframe[title="Word 可视化编辑"]');await surface.getByText('Original text',{exact:true}).waitFor({timeout:45000});
  await page.getByRole('button',{name:'恢复草稿',exact:true}).click();await surface.getByText('Original text 刷新前未保存',{exact:true}).waitFor({timeout:45000});expect((await docs.get(thread,doc.id)).revision).toBe(0);
  await page.getByRole('button',{name:'保存 Word',exact:true}).click();await expect.poll(async()=>(await docs.get(thread,doc.id)).revision,{timeout:30000}).toBe(1);await expect.poll(()=>page.evaluate(`(async()=>{const m=await import('/src/client/local-document-drafts.ts');return (await m.listLocalDrafts()).length;})()`)).toBe(0);expect(await readFile(source)).toEqual(original);
 }finally{await context.close();}
},90000);

it('undoes the last AI operation and refuses that shortcut after subsequent user input',async()=>{
 const {context,page,surface}=await fixture('AI专用撤销',undefined,false,true);
 try{
  const {panel,input,output}=await startDocumentSuggestion(page,'把正文改红色');await writeFile(output,JSON.stringify({suggestions:[{id:'undo-red',type:'operation',snapshotId:input.context.id,title:'正文红色',operations:[{op:'setFont',span:{body:input.context.body},font:{color:'#FF0000'}}]}]}));await expectDocumentApplied(panel,'正文红色');
  await panel.getByRole('button',{name:'撤销最近一次 AI 修改',exact:true}).click();await panel.getByText('已撤销最近一次 AI 修改',{exact:true}).waitFor();
  const second=await startDocumentSuggestion(page,'把正文改蓝色');await writeFile(second.output,JSON.stringify({suggestions:[{id:'undo-blue',type:'operation',snapshotId:second.input.context.id,title:'正文蓝色',operations:[{op:'setFont',span:{body:second.input.context.body},font:{color:'#0000FF'}}]}]}));await expectDocumentApplied(second.panel,'正文蓝色');
  await surface.getByText('Original text',{exact:true}).click();await page.keyboard.press('ControlOrMeta+End');await page.keyboard.insertText(' 后续输入');await second.panel.getByRole('button',{name:'撤销最近一次 AI 修改',exact:true}).click();await second.panel.getByRole('alert').filter({hasText:'后'}).waitFor();await surface.getByText('Original text 后续输入',{exact:true}).waitFor();
 }finally{await context.close();}
},80000);


it.each(['Chrome','WebKit'])('keeps the phone Word page and AI controls visible without covering each other in %s',async engine=>{
 const agent=engine==='WebKit'?await webkit.launch():browser;
 try{
 const {context,page,dialog,surface,doc}=await fixture('手机布局-'+engine,undefined,false,true,thread,true,agent);
 try{
  const canvas=dialog.locator('.office-rich-surface'),rail=page.getByRole('navigation',{name:'四个工作台入口'}),assistant=dialog.getByRole('complementary',{name:'会话辅助'});
  const tools=dialog.getByRole('button',{name:'会话辅助',exact:true}),workspace=page.getByRole('tab',{name:'工作区',exact:true});
  expect(await rail.isVisible()).toBe(false);
  expect((await canvas.boundingBox())!.width).toBeGreaterThanOrEqual(388);
  expect((await canvas.boundingBox())!.height).toBeGreaterThan(600);
  await mkdir('.local/word-tabs-verification',{recursive:true});
  await page.screenshot({path:'.local/word-tabs-verification/phone-edit-'+engine+'.png'});
  const provisioned=assistantSessions.size;
  await edit(page,' 手机草稿');
  await tools.click();

  expect(await assistant.getByRole('combobox').count()).toBe(0);
  expect(await assistant.getByRole('textbox').count()).toBe(1);
  await mkdir('.local/word-tabs-verification',{recursive:true});
  await page.screenshot({path:'.local/word-tabs-verification/phone-instruction-'+engine+'.png'});
  for(const viewport of [{width:390,height:844},{width:320,height:568},{width:390,height:410}]){
   await page.setViewportSize(viewport);
   await expect.poll(async()=>{const paper=(await canvas.boundingBox())!,panel=(await assistant.boundingBox())!;return paper.y+paper.height-panel.y;}).toBeLessThanOrEqual(1);
   const paper=(await canvas.boundingBox())!;
   expect(paper.height).toBeGreaterThan(viewport.height*.30);
   await expect.poll(async()=>{const panel=(await assistant.boundingBox())!;return panel.y+panel.height;}).toBeLessThanOrEqual(viewport.height+1);
   const close=assistant.getByRole('button',{name:'收起',exact:true});
   await assistant.evaluate(el=>el.scrollTop=el.scrollHeight);
   expect(await close.evaluate(el=>{const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));})).toBe(true);
   const more=dialog.locator('.office-rich-note summary');expect((await more.boundingBox())!.x+(await more.boundingBox())!.width).toBeLessThanOrEqual(viewport.width);
  }
  expect(assistantSessions.size).toBe(provisioned);
  await page.route('**/api/codex-server/connect',route=>route.fulfill({json:{connected:false,error:'模型服务暂不可用',models:[]}}));
  const instruction=assistant.getByRole('textbox');await instruction.fill('润色这段话');await instruction.press('Enter');
  await assistant.getByRole('alert').filter({hasText:'模型服务暂不可用'}).waitFor();expect(await instruction.inputValue()).toBe('润色这段话');expect(assistantSessions.size).toBe(provisioned);
  await assistant.getByRole('button',{name:'收起'}).click();await page.setViewportSize({width:390,height:844});
  await surface.getByText('Original text 手机草稿',{exact:true}).waitFor();
  await workspace.click();await rail.waitFor();await page.getByRole('tab',{name:doc.name}).click();
  await dialog.getByRole('button',{name:'保存 Word',exact:true}).click();
  await expect.poll(async()=>(await docs.get(thread,doc.id)).revision,{timeout:20000}).toBe(1);
  await dialog.getByRole('button',{name:'浏览与批注',exact:true}).click();
  await dialog.getByRole('button',{name:'高亮',exact:true}).waitFor();
 }finally{await context.close();}
 }finally{if(agent!==browser)await agent.close();}
},65000);

it.each(['Chrome','WebKit'])('keeps the typed line above the phone keyboard and restores the assistant in %s',async engine=>{
 const agent=engine==='WebKit'?await webkit.launch():browser;
 try{
  const {context,page,dialog,surface}=await fixture('手机键盘-'+engine,undefined,false,true,thread,true,agent);
  try{
   const panel=dialog.locator('.word-assistant'),instruction=panel.getByRole('textbox'),tabs=page.locator('.document-tab-strip');
   const viewport=(height:number,offsetTop:number)=>page.evaluate(([height,offsetTop])=>{
    // Safari shortens and pans the visual viewport while the layout viewport stays tall.
    const vv=visualViewport!;Object.defineProperties(vv,{height:{configurable:true,value:height},offsetTop:{configurable:true,value:offsetTop}});vv.dispatchEvent(new Event('resize'));
   },[height,offsetTop]);
   await dialog.getByRole('button',{name:'会话辅助',exact:true}).click();
   await instruction.fill('尚未发送的指令');await viewport(354,38);
   await expect.poll(()=>page.locator('html').getAttribute('data-mobile-keyboard')).toBe('true');
   expect(await instruction.isVisible()).toBe(true);
   const field=(await instruction.boundingBox())!;expect(field.y+field.height).toBeLessThanOrEqual(393);
   await surface.getByText('Original text',{exact:true}).click();
   await page.keyboard.press('End');await page.keyboard.insertText(' 正在输入');
   const typed=surface.getByText(/Original text.*正在输入/).last();
   await typed.waitFor();
   await expect.poll(()=>panel.isVisible()).toBe(false);
   const paper=surface.locator('.docx-editor__scroll-container');
   await expect.poll(async()=>(await paper.boundingBox())!.height).toBeGreaterThan(240);
   const r=(await paper.boundingBox())!,line=(await typed.boundingBox())!;
   expect(r.y).toBeGreaterThanOrEqual(37);expect(r.y+r.height).toBeLessThanOrEqual(393);
   expect(line.y).toBeGreaterThanOrEqual(r.y-1);expect(line.y+line.height).toBeLessThanOrEqual(r.y+r.height+1);
   expect(await tabs.isVisible()).toBe(false);
   await viewport(844,0);await panel.waitFor();await tabs.waitFor();
   expect(await instruction.inputValue()).toBe('尚未发送的指令');
   await surface.getByRole('combobox',{name:'Word 缩放'}).waitFor();
   expect(await typed.isVisible()).toBe(true);
   // Open the keyboard directly from a later line; an input event must not be
   // needed before a caret that was near the bottom becomes visible again.
   await typed.click();await page.keyboard.press('End');
   for(let n=0;n<12;n++)await page.keyboard.press('Enter');
   await page.keyboard.insertText('下方正在写的行');
   const lastLine=surface.getByText('下方正在写的行',{exact:true}).last();await lastLine.waitFor();
   await viewport(354,38);await expect.poll(()=>panel.isVisible()).toBe(false);
   await expect.poll(async()=>{const box=(await paper.boundingBox())!,line=(await lastLine.boundingBox())!;
    return line.y>=box.y-1&&line.y+line.height<=box.y+box.height+1;
   }).toBe(true);
  }finally{await context.close();}
 }finally{if(agent!==browser)await agent.close();}
},65000);

it('routes read-only analysis and an explicit Word copy from the same input without editing the source',async()=>{
 const {context,page,dialog,surface,doc}=await fixture('单行助手',undefined,false,true,OFFICE_WORKSPACE_ID);
 try{
  await edit(page,' 未保存内容');
  await dialog.getByRole('button',{name:'会话辅助',exact:true}).click();
  const panel=dialog.getByRole('complementary',{name:'会话辅助'}),input=panel.getByRole('textbox');
  const start=wordRequests.length;await input.fill('请只分析这段话，不要修改正文');await input.press('Enter');
  await expect.poll(()=>wordRequests.length).toBe(start+1);
  const analysis=wordRequests[start],snapshot=JSON.parse(await readFile(/\[snapshot.json\]\(<([^>]+)>\)/.exec(analysis.text)![1],'utf8'));
  expect(snapshot.mode).toBe('analyze');await writeFile(/结果路径：([^\n]+)/.exec(analysis.text)![1],JSON.stringify({suggestions:[{type:'analysis',id:'a',title:'分析',text:'这段话介绍了现状。'}]}));
  await panel.getByText('这段话介绍了现状。',{exact:true}).waitFor();
  await input.fill('生成副本并润色');await input.press('Enter');await panel.getByText('已生成副本并发送。AI 结果将保存到此副本。',{exact:true}).waitFor();
  expect(await panel.getByRole('textbox').count()).toBe(1);expect(wordRequests).toHaveLength(start+2);
  const copy=wordRequests[start+1];expect(copy.documentSource?.kind).toBe('file');expect(copy.documentSource?.documentId).not.toBe(doc.id);
  const copied=await docs.downloadNative(OFFICE_WORKSPACE_ID,copy.documentSource!.documentId);expect(inspectWord(copied.bytes).text).toBe('Original text 未保存内容');
  expect((await docs.get(OFFICE_WORKSPACE_ID,doc.id)).revision).toBe(0);await surface.getByText('Original text 未保存内容',{exact:true}).waitFor();
 }finally{await context.close();}
},80000);
