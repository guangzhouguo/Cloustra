import {openMspaceCollections} from './fixtures/mspace-navigation';
import {expect,it} from 'vitest';
import {createServer} from 'vite';
import {createServer as httpServer} from 'node:http';
import {existsSync} from 'node:fs';
import {mkdtemp,mkdir,open,readFile,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import express from 'express';
import {chromium,webkit} from 'playwright-core';
import {UwDocuments} from '../src/server/uw/documents';
import {uwDocumentRoutes} from '../src/server/uw/document-routes';
import {paintAssetHeaders} from '../src/server/paint-assets';
const thread='11111111-1111-4111-8111-111111111111';

for(const [name,engine] of [['Chrome',chromium],['WebKit',webkit]] as const)it.skipIf(name==='WebKit'&&!existsSync(webkit.executablePath()))(`${name}: downloads a large archive from file management and after preview fails`,async()=>{
 const home=await mkdtemp(join(tmpdir(),'download-browser-')),path=join(home,'archive.zip'),length=51*1024*1024;
 const source=await open(path,'w');await source.truncate(length);await source.write(Buffer.from('PK archive'),0,10,0);await source.write(Buffer.from('end'),0,3,length-3);await source.close();
 const documents=new UwDocuments({directory:join(home,'documents'),python:'/missing-python'}),app=express();app.use(express.json());
 app.get('/api/workspace/directory',(_req,res)=>res.json({projects:[{id:'33333333-3333-4333-8333-333333333333',name:'Download fixture',roots:[],nativeProjectId:null}],sessions:[{id:thread,projectId:'33333333-3333-4333-8333-333333333333',title:'Download fixture',cwd:home,nativeThreadId:thread,agent:'codex',collaboration:'execute_reply',archived:false,updatedAt:new Date().toISOString(),summary:null}],observedAt:new Date().toISOString(),sync:{available:true,note:''}}));
 app.use('/api/uw',uwDocumentRoutes({documents,readSession:async()=>({session:{id:thread,provider:'codex',archived:false,cwd:home},items:[{role:'assistant',text:`[archive.zip](<${path}>)`}]}) as any}));
 app.use((error:Error&{status?:number},_req:express.Request,res:express.Response,_next:express.NextFunction)=>res.status(error.status??400).json({error:error.message}));
 const api=httpServer(app);await new Promise<void>(done=>api.listen(0,'127.0.0.1',done));
 const previewPrefix='/_developer-preview/r/file-download-fixture';
 const fixtureHtml=(await readFile('tests/fixtures/file-manager.html','utf8')).replace('<head>',`<head><meta name="butler-client-base" content="${previewPrefix}">`).replace('./file-manager.tsx','/tests/fixtures/file-manager.tsx');
 const vite=await createServer({plugins:[{name:'root-download-fixture',configureServer(server){server.middlewares.use(async(req,res,next)=>{
  const path=req.url??'';
  if([previewPrefix+'/tools/direct-download/1/worker.js',previewPrefix+'/tools/direct-download/1/bridge.html'].includes(path)){
   for(const [key,value] of Object.entries(paintAssetHeaders(path)??{}))res.setHeader(key,value);
   res.setHeader('Content-Type',path.endsWith('.js')?'text/javascript':'text/html');res.end(await readFile('public'+path.slice(previewPrefix.length)));return;
  }
  if(!path.startsWith('/?windowed='))return next();res.setHeader('Content-Type','text/html');res.end(await server.transformIndexHtml('/',fixtureHtml));
 });}}],cacheDir:join(home,'vite'),server:{host:'127.0.0.1',port:0,hmr:false,proxy:{'/api':`http://127.0.0.1:${(api.address() as {port:number}).port}`}},logLevel:'silent'});await vite.listen();
 const browser=await engine.launch({headless:true,...(name==='Chrome'?{channel:'chrome'}:{})});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true,acceptDownloads:true});page.setDefaultTimeout(10000);
  let previews=0;page.on('request',req=>{if(req.method()==='POST'&&new URL(req.url()).pathname.endsWith('/preview'))previews++;});
  let thumbnails=0;await page.route('**/synthetic-thumbnail',route=>{thumbnails++;return route.fulfill({status:500});});
  await page.route('**/documents/manager?*',async route=>{const response=await route.fetch(),body=await response.json();for(const item of body.items)item.previewUrl='/synthetic-thumbnail';await route.fulfill({response,json:body});});
  await page.goto(`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}/?windowed=1`);
  await page.getByRole('button',{name:'打开 M 空间',exact:true}).click();await openMspaceCollections(page);await page.getByRole('button',{name:'当前会话',exact:true}).click();
  const manager=page.getByRole('region',{name:'文件管理',exact:true});await manager.getByLabel('归类方式',{exact:true}).selectOption('all');
  await manager.getByRole('button',{name:'更多操作 archive.zip',exact:true}).click();
  const menu=page.getByRole('dialog',{name:'archive.zip',exact:true});
  for(const target of [menu,'preview'] as const){
   const surface=typeof target==='string'?page.getByRole('dialog',{name:'文件预览：正在打开',exact:true}):target;
   if(target==='preview'){
    await menu.getByRole('button',{name:'关闭分类设置',exact:true}).click();
    await manager.getByRole('button',{name:'打开 archive.zip',exact:true}).click();
    await menu.getByRole('button',{name:'下载原文件',exact:true}).waitFor();expect(previews).toBe(0);
    await menu.getByRole('button',{name:'关闭分类设置',exact:true}).click();
    await page.evaluate(({thread,path})=>window.dispatchEvent(new CustomEvent('butler-file-preview-open',{detail:{computer:'',threadId:thread,source:{path}}})),{thread,path});
    await surface.getByRole('button',{name:'重新打开预览',exact:true}).waitFor();
   }else expect(previews).toBe(0);
   const download=surface.getByRole('button',{name:'下载原文件',exact:true});expect(await download.isEnabled()).toBe(true);
   await mkdir('.local/file-download-fix-20261026',{recursive:true});await surface.screenshot({path:`.local/file-download-fix-20261026/${name}-${target==='preview'?'preview-error':'manager-menu'}.png`});
   const event=page.waitForEvent('download');await download.click();const file=await event;expect(file.suggestedFilename()).toBe('archive.zip');
   const local=await file.path();expect(local).not.toBeNull();expect((await stat(local!)).size).toBe(length);
   expect(await page.evaluate(async()=>(await navigator.serviceWorker.getRegistrations()).map(r=>new URL(r.scope).pathname))).toEqual([previewPrefix+'/tools/direct-download/1/']);
   const handle=await open(local!,'r');try{const head=Buffer.alloc(10),tail=Buffer.alloc(3);await handle.read(head,0,10,0);await handle.read(tail,0,3,length-3);expect(head.toString()).toBe('PK archive');expect(tail.toString()).toBe('end');}finally{await handle.close();}
  }
  expect(previews).toBe(1);expect(await documents.list(thread)).toEqual({items:[]});
  expect(thumbnails).toBe(0);
  await page.getByRole('button',{name:'关闭文件预览',exact:true}).click();
  await page.route('**/documents/resolve',route=>route.fulfill({status:404,contentType:'application/json',body:JSON.stringify({error:'此文件不在当前会话中'})}));
  for(const owner of ['22222222-2222-4222-8222-222222222222',thread]){
   const url=`/api/uw/codex/sessions/${owner}/documents/44444444-4444-4444-8444-444444444444/download?revision=1`;
   await page.evaluate(({thread,url})=>window.dispatchEvent(new CustomEvent('butler-file-preview-open',{detail:{computer:'',threadId:thread,source:{url}}})),{thread,url});
   const preview=page.getByRole('dialog',{name:'文件预览：正在打开',exact:true});await preview.getByRole('alert').waitFor();
   expect(await preview.getByRole('button',{name:'下载原文件',exact:true}).count()).toBe(owner===thread?1:0);
   await preview.getByRole('button',{name:'关闭文件预览',exact:true}).click();
  }
  await manager.getByRole('button',{name:'返回文件中心',exact:true}).click();await page.getByRole('button',{name:'返回 M 空间',exact:true}).click();
  await page.route('**/documents/manager?*',()=>new Promise(()=>{}));
  await openMspaceCollections(page);await page.getByRole('button',{name:'当前会话',exact:true}).click();
  await manager.getByRole('button',{name:'打开 archive.zip',exact:true}).waitFor({timeout:2000});
  await manager.getByRole('button',{name:'打开 archive.zip',exact:true}).click();
  expect(await page.getByRole('dialog',{name:'archive.zip',exact:true}).getByRole('button',{name:'下载原文件',exact:true}).isEnabled()).toBe(true);
 }finally{await browser.close();await vite.close();api.closeAllConnections();await new Promise<void>(done=>api.close(()=>done()));await documents.close();await rm(home,{recursive:true,force:true,maxRetries:3,retryDelay:50});}
},60000);
