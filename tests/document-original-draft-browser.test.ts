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
for(const [engineName,engine] of [['Chrome',chromium],['WebKit',webkit]] as const)for(const lost of [false,true]){
 it.skipIf(engineName==='WebKit'&&!existsSync(webkit.executablePath()))(`${engineName}: loads an original image and sends annotations without saving (${lost?'lost send reply and original retry':'normal'})`,async()=>{
  const home=await mkdtemp(join(tmpdir(),'original-draft-browser-')),source=join(home,'source.png');
  const bytes=await sharp({create:{width:3200,height:1800,channels:3,background:'white'}}).png().toBuffer();await writeFile(source,bytes);
  const documents=new UwDocuments({directory:join(home,'store'),python:resolve('.local/pdf-editor-venv/bin/python')}),doc=await documents.open(thread,source);
  const app=express(),posts:Array<{path:string;body:any}>=[],receipts:any[]=[];let sends=0;
  app.use(express.json({limit:'512kb'}));app.use((req,_res,next)=>{if(req.method==='POST')posts.push({path:req.path,body:req.body});next();});
  app.get(`/api/apps/codex/sessions/${thread}/deliveries`,(_req,res)=>res.json(receipts));
  app.use('/api/uw',uwDocumentRoutes({documents,send:async(_thread,request)=>{sends++;const receipt={id:randomUUID(),threadId:thread,requestId:request.requestId,status:'accepted'};receipts.push(receipt);return receipt;}}));
  app.use((error:Error&{status?:number},_req:express.Request,res:express.Response,_next:express.NextFunction)=>res.status(error.status??400).json({error:error.message}));
  const api=httpServer(app);await new Promise<void>(done=>api.listen(0,'127.0.0.1',done));
  const server=await createServer({cacheDir:join(home,'vite-cache'),server:{host:'127.0.0.1',port:0,hmr:false,proxy:{'/api':`http://127.0.0.1:${(api.address() as {port:number}).port}`}},logLevel:'silent'});await server.listen();
  const browser=await engine.launch({headless:true,...(engineName==='Chrome'?{channel:'chrome'}:{})});
  try{
   const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true});page.setDefaultTimeout(7000);const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
   if(lost){
    let failOriginal=true,failSend=true;
    await page.route('**/*quality=original',route=>{if(failOriginal){failOriginal=false;return route.fulfill({status:503,json:{error:'Temporary original failure'}});}return route.continue();});
    await page.route('**/documents/*/send',async route=>{if(failSend){failSend=false;await route.fetch();return route.abort('failed');}return route.continue();});
   }
   await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/document-toolbar.html?document=${doc.id}`);
   await page.getByRole('button',{name:'打开文档',exact:true}).click();await page.waitForFunction(()=>document.querySelector<HTMLImageElement>('.uw-document-page>img')?.naturalWidth===1200);
   await page.getByRole('button',{name:'自由画笔',exact:true}).click();const canvas=page.locator('.uw-document-page'),box=(await canvas.boundingBox())!;
   await page.mouse.move(box.x+box.width*.2,box.y+box.height*.3);await page.mouse.down();await page.mouse.move(box.x+box.width*.7,box.y+box.height*.4,{steps:8});await page.mouse.up();
   await expect.poll(()=>canvas.locator('.uw-document-ink').count()).toBe(1);
   await page.getByRole('button',{name:'加载原图',exact:true}).click();
   if(lost){await page.getByRole('button',{name:'重试原图',exact:true}).waitFor();expect(await canvas.locator('.uw-document-ink').count()).toBe(1);await page.getByRole('button',{name:'重试原图',exact:true}).click();}
   await page.waitForFunction(()=>document.querySelector<HTMLImageElement>('.uw-document-original-image')?.naturalWidth===3200);await page.getByRole('button',{name:'切回预览',exact:true}).waitFor();
   expect(await canvas.locator('.uw-document-ink').count()).toBe(1);
   await page.getByRole('button',{name:'发给 Codex',exact:true}).click();
   await page.getByRole('button',{name:'已发送',exact:true}).waitFor();
   expect(posts.filter(p=>p.path.endsWith('/save'))).toHaveLength(0);expect(posts.filter(p=>p.path.endsWith('/send'))).toHaveLength(1);expect(sends).toBe(1);
   expect(posts.find(p=>p.path.endsWith('/send'))?.body.draft.ink.objects).toHaveLength(1);
   expect(await documents.get(thread,doc.id)).toMatchObject({revision:0,ink:{objects:[]}});expect(await canvas.locator('.uw-document-ink').count()).toBe(1);
   expect(await readFile(source)).toEqual(bytes);expect((await documents.list(thread)).items).toHaveLength(1);
   await page.getByRole('button',{name:'保存并更新主机上的原文件',exact:true}).click();await expect.poll(async()=>(await documents.get(thread,doc.id)).revision,{timeout:7000}).toBe(1);
   expect((await documents.get(thread,doc.id)).ink?.objects).toHaveLength(1);expect(posts.filter(p=>p.path.endsWith('/save'))).toHaveLength(1);
   expect(posts.find(p=>p.path.endsWith('/save'))!.body.requestId).not.toBe(posts.find(p=>p.path.endsWith('/send'))!.body.requestId);
   await page.getByRole('button',{name:'切回预览',exact:true}).waitFor();expect(await canvas.locator('.uw-document-original-image').evaluate((e:HTMLImageElement)=>e.naturalWidth)).toBe(3200);
   const savedSource=await readFile(source);expect(savedSource).not.toEqual(bytes);
   if(lost){
    await page.route('**/deliveries*',route=>route.fulfill({json:[]}));
    await page.route('**/documents/*/send',async route=>{await route.fetch();await route.abort('failed');});
    await page.getByRole('button',{name:'自由画笔',exact:true}).click();const next=(await canvas.boundingBox())!;
    await page.mouse.move(next.x+next.width*.2,next.y+next.height*.65);await page.mouse.down();await page.mouse.move(next.x+next.width*.7,next.y+next.height*.7,{steps:8});await page.mouse.up();
    await expect.poll(()=>canvas.locator('.uw-document-ink').count()).toBe(2);await page.getByRole('button',{name:'发给 Codex',exact:true}).click();await page.getByRole('button',{name:'刷新发送状态',exact:true}).waitFor();
    expect(posts.filter(p=>p.path.endsWith('/send'))).toHaveLength(2);expect(posts.filter(p=>p.path.endsWith('/save'))).toHaveLength(1);
    await page.reload();await page.getByRole('button',{name:'打开文档',exact:true}).click();await page.getByRole('button',{name:'刷新发送状态',exact:true}).click();
    await page.getByText('尚未确认之前的批注副本发送结果，当前文件未重新发送。',{exact:true}).waitFor();
    expect(posts.filter(p=>p.path.endsWith('/send'))).toHaveLength(2);expect((await documents.get(thread,doc.id)).ink?.objects).toHaveLength(1);
    await page.unroute('**/deliveries*');await page.getByRole('button',{name:'刷新发送状态',exact:true}).click();
    await page.getByText('批注副本已发送给 Codex；当前文件尚未保存这些批注。',{exact:true}).waitFor();
    expect(sends).toBe(2);expect(posts.filter(p=>p.path.endsWith('/send'))).toHaveLength(2);expect((await documents.get(thread,doc.id)).revision).toBe(1);
   }
   expect(await readFile(source)).toEqual(savedSource);expect(errors).toEqual([]);
  }finally{await browser.close();await server.close();api.closeAllConnections();await new Promise<void>(done=>api.close(()=>done()));await rm(home,{recursive:true,force:true});}
 },60000);
}
