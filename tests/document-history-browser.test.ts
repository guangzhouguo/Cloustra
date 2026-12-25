import {expect,it} from 'vitest';
import {createServer} from 'vite';
import {createServer as httpServer} from 'node:http';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import express from 'express';
import sharp from 'sharp';
import {chromium,webkit} from 'playwright-core';
import {existsSync} from 'node:fs';
import {UwDocuments} from '../src/server/uw/documents';
import {uwDocumentRoutes} from '../src/server/uw/document-routes';
const thread='11111111-1111-4111-8111-111111111111';
for(const [engineName,engine] of [['Chrome',chromium],['WebKit',webkit]] as const){
 it.skipIf(engineName==='WebKit'&&!existsSync(webkit.executablePath()))(`${engineName}: shows only retained history and restores a new current version without losing drafts`,async()=>{
  const home=await mkdtemp(join(tmpdir(),'history-browser-')),source=join(home,'source.png');await writeFile(source,await sharp({create:{width:800,height:600,channels:3,background:'white'}}).png().toBuffer());
  const documents=new UwDocuments({directory:join(home,'store'),python:process.env.UW_PDF_PYTHON??resolve('.local/pdf-editor-venv/bin/python')});let doc=await documents.open(thread,source);await documents.history(thread,doc.id);
  for(let n=1;n<=6;n++){const h=await documents.history(thread,doc.id);doc=await documents.save(thread,doc.id,{requestId:randomUUID(),revision:doc.revision,edits:[],ink:{version:1,objects:[{id:randomUUID(),page:1,type:'rect',rect:{x:n/20,y:.1,width:.2,height:.2},color:'#ff0000'}]},writeSource:true,expectedVersionId:h.currentVersionId});}
  const app=express(),posts:Array<{path:string;body:any}>=[],receipts:any[]=[];let sends=0;
  app.use(express.json({limit:'512kb'}));app.use((req,_res,next)=>{if(req.method==='POST')posts.push({path:req.path,body:req.body});next();});
  app.get(`/api/apps/codex/sessions/${thread}/deliveries`,(_req,res)=>res.json(receipts));
  app.use('/api/uw',uwDocumentRoutes({documents,send:async(_thread,request)=>{sends++;const receipt={id:randomUUID(),threadId:thread,requestId:request.requestId,status:'accepted'};receipts.push(receipt);return receipt;}}));
  app.use((error:Error&{status?:number},_req:express.Request,res:express.Response,_next:express.NextFunction)=>res.status(error.status??400).json({error:error.message}));
  const api=httpServer(app);await new Promise<void>(done=>api.listen(0,'127.0.0.1',done));
  const server=await createServer({cacheDir:join(home,'vite-cache'),server:{host:'127.0.0.1',port:0,hmr:false,proxy:{'/api':`http://127.0.0.1:${(api.address() as {port:number}).port}`}},logLevel:'silent'});await server.listen();
  const browser=await engine.launch({headless:true,...(engineName==='Chrome'?{channel:'chrome'}:{})});
  try{
   const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true});page.setDefaultTimeout(7000);const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));page.on('response',async response=>{if(response.url().includes('/history/restore')&&!response.ok())console.error('restore response',response.status(),await response.text());});
   await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/document-history.html?document=${doc.id}`,{waitUntil:'domcontentloaded',timeout:30000});
   const background=page.getByRole('textbox',{name:'背景搜索',exact:true});
   await background.fill('打开文件前的搜索草稿');
   await page.getByRole('button',{name:'打开文档',exact:true}).click();await page.getByRole('button',{name:'版本历史',exact:true}).click();
   const rows=page.getByRole('list',{name:'文件版本历史'}).getByRole('listitem');await expect.poll(()=>rows.count()).toBe(5);expect(await rows.evaluateAll(items=>items.map(x=>Number((x as HTMLElement).dataset.versionSequence)))).toEqual([6,5,4,3,2]);
   // Mobile documents now occupy the full page. History should keep the editor mounted
   // and block edits until dismissed, without exposing the workspace behind the file.
   expect(await page.locator('.tool-window[data-file-page]').isVisible()).toBe(true);
   expect(await page.getByRole('button',{name:'版本历史',exact:true}).isDisabled()).toBe(true);
   expect(await page.getByRole('separator',{name:'调整窗口 n',exact:true}).count()).toBe(0);
   await rows.filter({hasText:'版本 3'}).getByRole('button',{name:'预览',exact:true}).click();await page.getByRole('dialog',{name:'只读版本预览'}).waitFor();expect(await page.getByRole('dialog',{name:'只读版本预览'}).getByRole('button',{name:'自由画笔'}).count()).toBe(0);await page.getByRole('dialog',{name:'只读版本预览'}).locator('.uw-document-rect').waitFor();await page.getByRole('button',{name:'关闭版本预览'}).click();
   let loseReply=engineName==='WebKit';if(loseReply)await page.route('**/history/restore',async route=>{if(loseReply){loseReply=false;await route.fetch();await route.abort('failed');}else await route.continue();});
   if(engineName==='WebKit'){await rows.filter({hasText:'版本 3'}).getByRole('button',{name:'恢复此版本'}).click();await page.getByRole('button',{name:'核对恢复结果'}).click();}else{const restored=page.waitForResponse(response=>response.url().includes('/history/restore'));await rows.filter({hasText:'版本 3'}).getByRole('button',{name:'恢复此版本'}).click();expect((await restored).status()).toBe(200);}await expect.poll(async()=>(await documents.history(thread,doc.id)).versions[0].sequence,{timeout:7000}).toBe(7);await expect.poll(()=>rows.evaluateAll(items=>items.map(x=>Number((x as HTMLElement).dataset.versionSequence)))).toEqual([7,6,5,4,3]);
   await page.getByRole('button',{name:'关闭版本历史'}).click();await page.waitForFunction(()=>(document.querySelector<HTMLImageElement>('.uw-document-page>img')?.naturalWidth??0)>0);await page.getByRole('button',{name:'自由画笔',exact:true}).click();const canvas=page.locator('.uw-document-page'),box=(await canvas.boundingBox())!;
   await page.mouse.move(box.x+box.width*.2,box.y+box.height*.3);await page.mouse.down();await page.mouse.move(box.x+box.width*.7,box.y+box.height*.4,{steps:8});await page.mouse.up();
   await expect.poll(()=>page.getByRole('button',{name:'保存并更新主机上的原文件',exact:true}).isEnabled()).toBe(true);await page.getByRole('button',{name:'版本历史',exact:true}).click();expect(await rows.nth(1).getByRole('button',{name:'恢复此版本'}).isDisabled()).toBe(true);for(let n=8;n<=12;n++){const current=await documents.get(thread,doc.id),h=await documents.history(thread,doc.id);await documents.save(thread,doc.id,{requestId:randomUUID(),revision:current.revision,edits:[],ink:{version:1,objects:[{id:randomUUID(),page:1,type:'rect',rect:{x:.1,y:n/20,width:.2,height:.2}}]},writeSource:true,expectedVersionId:h.currentVersionId});}
   await rows.filter({hasText:'版本 3'}).getByRole('button',{name:'预览',exact:true}).click();await page.getByText('此版本已淘汰',{exact:true}).waitFor();await page.getByRole('button',{name:'关闭版本历史'}).click();expect(await page.getByRole('button',{name:'保存并更新主机上的原文件',exact:true}).isEnabled()).toBe(true);expect(await canvas.locator('.uw-document-ink').count()).toBe(1);
   const restores=posts.filter(p=>p.path.endsWith('/history/restore'));expect(restores).toHaveLength(engineName==='WebKit'?2:1);if(restores.length===2)expect(restores[0].body).toEqual(restores[1].body);
   expect(errors).toEqual([]);
  }finally{await browser.close();await server.close();api.closeAllConnections();await new Promise<void>(done=>api.close(()=>done()));await documents.close();await rm(home,{recursive:true,force:true});}
 },60000);
}
