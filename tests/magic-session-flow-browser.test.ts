import {openMspaceCollections} from './fixtures/mspace-navigation';
import {it,expect} from 'vitest';import express from 'express';import {createServer as httpServer} from 'node:http';import {createServer} from 'vite';import {mkdtemp,mkdir,readFile,writeFile,readdir,rm,realpath} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join,resolve} from 'node:path';import {randomUUID} from 'node:crypto';import sharp from 'sharp';import {chromium} from 'playwright-core';
import {UwDocuments} from '../src/server/uw/documents';import {SessionFileStore} from '../src/server/uw/session-files';import {uwDocumentRoutes} from '../src/server/uw/document-routes';
const thread='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222';
it.each(['linked','imported'])('reopens a %s chat link in its existing M editor after closing and reloading on mobile',async kind=>{
 const home=await realpath(await mkdtemp(join(tmpdir(),'magic-source-reopen-')));
 // Project files are linked in place. External sources retain a separate M copy.
 const project=join(home,'project');await mkdir(project);
 const files=new SessionFileStore({dataDir:home,assertThread:()=>{},readContext:async id=>({sessionId:id,cwd:project,projectRoots:[project]})});
 const documents=new UwDocuments({directory:join(home,'documents'),sessionFiles:files});
 const source=join(kind==='linked'?project:home,'report.pptx');await writeFile(source,'native presentation');
 const app=express();app.use(express.json());
 app.use('/api/uw',uwDocumentRoutes({documents}));
 app.get('/api/workspace/directory',(_req,res)=>res.json({projects:[{id:other,name:'Fixture',roots:[project],nativeProjectId:null}],sessions:[{id:thread,projectId:other,title:'Fixture',cwd:project,nativeThreadId:thread,agent:'codex',collaboration:'execute_reply',archived:false,updatedAt:new Date().toISOString(),summary:null}],observedAt:new Date().toISOString(),sync:{available:true,note:''}}));
 app.use((error:Error&{status?:number},_req:express.Request,res:express.Response,_next:express.NextFunction)=>res.status(error.status??400).json({error:error.message}));
 const api=httpServer(app);await new Promise<void>(done=>api.listen(0,'127.0.0.1',done));
 const origin=`http://127.0.0.1:${(api.address()as {port:number}).port}`;
 const vite=await createServer({cacheDir:join(home,'vite'),server:{host:'127.0.0.1',port:0,hmr:false,proxy:{'/api':origin}},logLevel:'silent'});await vite.listen();
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});page.setDefaultTimeout(7000);
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  const url=`http://127.0.0.1:${(vite.httpServer!.address()as {port:number}).port}/tests/fixtures/session-file-preview.html?receipt-check=1&source-link=${encodeURIComponent(source)}`;
  await page.goto(url);
  await page.getByRole('button',{name:'阅读 report.pptx',exact:true}).click();
  const preview=page.getByRole('dialog',{name:'文件预览：report.pptx',exact:true});
  await preview.getByRole('button',{name:'加入 Magic Space',exact:true}).click();
  const editor=page.getByRole('dialog',{name:'Magic Space 文件编辑器',exact:true});
  await editor.getByText('原文件已保留，可下载或附上要求交给 Codex。',{exact:true}).waitFor();
  const [original]=(await documents.list(thread)).items;
  if(kind==='linked')expect(original.sourcePath).toBe(source);
  else expect(original.sourcePath).not.toBe(source);
  await editor.getByRole('button',{name:'关闭文件编辑器',exact:true}).click();
  const more=page.getByRole('button',{name:'更多操作 report.pptx',exact:true});
  await more.click();
  const actionMenu=page.getByRole('menu',{name:'report.pptx 的文件操作'});
  await actionMenu.waitFor();
  await page.keyboard.press('Escape');
  await actionMenu.waitFor({state:'hidden'});
  expect(await more.evaluate(button=>button===document.activeElement)).toBe(true);
  await page.getByRole('button',{name:'关闭 Magic Space',exact:true}).click();
  for(const reload of [false,true]){
   if(reload)await page.reload();
   await page.getByRole('button',{name:'阅读 report.pptx',exact:true}).click();
   if(kind==='imported')await preview.getByRole('button',{name:'打开 M 空间副本',exact:true}).click();
   await editor.getByText('原文件已保留，可下载或附上要求交给 Codex。',{exact:true}).waitFor();
   expect(await page.getByRole('button',{name:'加入 Magic Space',exact:true}).count()).toBe(0);
   expect((await documents.list(thread)).items.map(item=>item.id)).toEqual([original.id]);
   await editor.getByRole('button',{name:'关闭文件编辑器',exact:true}).click();
  }
  expect(await readdir((await files.scope(thread)).directory)).toEqual(kind==='linked'?[]:['report.pptx']);
  expect(await readFile(source,'utf8')).toBe('native presentation');
  expect(errors).toEqual([]);
 }finally{
  await browser.close();await vite.close();api.closeAllConnections();await new Promise<void>(done=>api.close(()=>done()));
  await documents.close();files.close();await rm(home,{recursive:true,force:true});
 }
},45000);
it('keeps one chat primary through readonly view, M annotation dispatch, Agent result, restore and an independent Session copy',async()=>{
 const home=await realpath(await mkdtemp(join(tmpdir(),'magic-session-browser-'))),project=join(home,'project');await mkdir(project);const files=new SessionFileStore({dataDir:home,assertThread:()=>{},readContext:async t=>({sessionId:t,cwd:project,projectRoots:[project]})}),documents=new UwDocuments({directory:join(home,'documents'),python:resolve('.local/pdf-editor-venv/bin/python'),sessionFiles:files}),png=await sharp({create:{width:800,height:600,channels:3,background:'white'}}).png().toBuffer(),sends:any[]=[],receipts:any[]=[];
 const app=express();app.use(express.json({limit:'512kb'}));app.get('/api/workspace/directory',(_req,res)=>res.json({projects:[{id:other,name:'Fixture',roots:[project],nativeProjectId:null}],sessions:[{id:thread,projectId:other,title:'Fixture Session',cwd:project,nativeThreadId:thread,agent:'codex',collaboration:'execute_reply',archived:false,updatedAt:new Date().toISOString(),summary:null}],observedAt:new Date().toISOString(),sync:{available:true,note:''}}));app.get(`/api/apps/codex/sessions/${thread}/deliveries`,(_req,res)=>res.json(receipts));app.use('/api/uw',uwDocumentRoutes({documents,readSession:async()=>({session:{id:thread,provider:'codex',archived:false,cwd:project},items:[]})as any,send:async(_thread,request)=>{sends.push(request);const receipt={...request,id:randomUUID(),threadId:thread,status:'accepted',turnId:'fixture-turn',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),error:null};receipts.push(receipt);return receipt;}}));app.use((e:Error&{status?:number},_req:express.Request,res:express.Response,_next:express.NextFunction)=>res.status(e.status??400).json({error:e.message}));
 const api=httpServer(app);await new Promise<void>(done=>api.listen(0,'127.0.0.1',done));const origin=`http://127.0.0.1:${(api.address()as {port:number}).port}`,vite=await createServer({cacheDir:join(home,'vite'),server:{host:'127.0.0.1',port:0,hmr:false,proxy:{'/api':origin}},logLevel:'silent'});await vite.listen();const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true});page.setDefaultTimeout(7000);page.on('dialog',dialog=>void dialog.accept());const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  const uploaded=await page.request.post(origin+`/api/uw/codex/sessions/${thread}/documents/upload?membership=deferred`,{headers:{'Content-Type':'image/png','X-File-Name':'chat.png'},data:png});expect(uploaded.status()).toBe(200);const doc=await uploaded.json();expect(doc.name).toBe('chat.png');expect(doc.sourcePath).toContain('/chat-files/');expect((await documents.list(thread)).items).toEqual([]);
  await page.goto(`http://127.0.0.1:${(vite.httpServer!.address()as {port:number}).port}/tests/fixtures/file-manager.html?windowed=1`);await page.getByRole('button',{name:'打开 M 空间',exact:true}).click();await openMspaceCollections(page);await page.getByRole('button',{name:'当前会话',exact:true}).click();await page.getByRole('region',{name:'文件管理',exact:true}).getByLabel('归类方式',{exact:true}).selectOption('all');await page.getByRole('button',{name:'打开 chat.png',exact:true}).click();
  const preview=page.getByRole('dialog',{name:'文件预览：chat.png',exact:true});await preview.waitFor();expect((await documents.list(thread)).items).toEqual([]);await preview.getByRole('button',{name:'加入 Magic Space',exact:true}).click();const editor=page.getByRole('dialog',{name:'Magic Space 文件编辑器',exact:true});await editor.waitFor();await expect.poll(()=>editor.locator('.uw-document-page>img').evaluateAll(images=>images.some(image=>(image as HTMLImageElement).naturalWidth>0))).toBe(true);
  expect((await documents.list(thread)).items[0].sourcePath).toBe(doc.sourcePath);const initial=await documents.history(thread,doc.id);await editor.getByRole('button',{name:'自由画笔',exact:true}).click();const box=(await editor.locator('.uw-document-page').boundingBox())!;await page.mouse.move(box.x+box.width*.2,box.y+box.height*.2);await page.mouse.down();await page.mouse.move(box.x+box.width*.6,box.y+box.height*.3,{steps:5});await page.mouse.up();await editor.getByRole('button',{name:'发给 Codex',exact:true}).click();await expect.poll(()=>sends.length).toBe(1);expect(await readFile(doc.sourcePath)).toEqual(png);expect(await documents.history(thread,doc.id)).toEqual(initial);
  const target=/^结果路径：(.+)$/m.exec(sends[0].text)![1];await writeFile(target,await sharp({create:{width:800,height:600,channels:3,background:'blue'}}).png().toBuffer());await documents.refresh(thread);const changed=await documents.history(thread,doc.id);expect(changed.versions[0].cause).toBe('codex');await documents.restore(thread,doc.id,{requestId:randomUUID(),targetVersionId:initial.currentVersionId,expectedVersionId:changed.currentVersionId,writeSource:true});
  const copy=await documents.addFromLibrary(other,thread,doc.id);expect(copy.sourceFileId).not.toBe(doc.sourceFileId);expect(copy.sourcePath).toContain('/'+other+'/files/');expect((await documents.history(other,copy.id)).versions).toHaveLength(1);expect(errors).toEqual([]);
 }finally{await browser.close();await vite.close();api.closeAllConnections();await new Promise<void>(done=>api.close(()=>done()));files.close();await rm(home,{recursive:true,force:true});}
},60000);
