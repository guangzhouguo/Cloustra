import {expect,it} from 'vitest';
import {createServer} from 'vite';
import {createServer as httpServer} from 'node:http';
import {execFileSync} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import express from 'express';
import {chromium} from 'playwright-core';
import {UwDocuments} from '../src/server/uw/documents';
import {uwDocumentRoutes} from '../src/server/uw/document-routes';
import {fixturePython} from './helpers/python';

it('renders both pages of a real PowerPoint link in the message reader without joining M',async()=>{
 const home=await mkdtemp(join(tmpdir(),'chat-slides-browser-'));
 const docs=new UwDocuments({directory:join(home,'docs'),python:resolve('.local/pdf-editor-venv/bin/python')});
 const source=join(home,'report.pptx');
 execFileSync(fixturePython,['-c','from pptx import Presentation\nimport sys\nd=Presentation();d.slides.add_slide(d.slide_layouts[6]);d.slides.add_slide(d.slide_layouts[6]);d.save(sys.argv[1])',source]);
 const app=express(),writes:string[]=[],reads:string[]=[];
 app.use((req,_res,next)=>{if(req.method==='GET')reads.push(req.path);next();});
 app.use(express.json());
 app.use((req,res,next)=>{
  if(req.method==='POST'){
   writes.push(req.path.split('/').pop()!);
   if(req.header('X-Butler-Token')!=='session-preview-test')return res.sendStatus(403);
  }
  next();
 });
 app.use('/api/uw',uwDocumentRoutes({documents:docs}));
 const api=httpServer(app);
 await new Promise<void>(done=>api.listen(0,'127.0.0.1',done));
 const vite=await createServer({server:{host:'127.0.0.1',port:0,hmr:false,proxy:{'/api':'http://127.0.0.1:'+(api.address()as {port:number}).port}},logLevel:'silent'});
 await vite.listen();
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  page.setDefaultTimeout(40000);
  await page.goto('http://127.0.0.1:'+(vite.httpServer!.address()as {port:number}).port+'/tests/fixtures/session-file-preview.html?receipt-check=1&source-link='+encodeURIComponent(source));
  await page.getByRole('button',{name:'阅读 report.pptx',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'文件预览：report.pptx',exact:true});
  await dialog.getByLabel('预览阅读工具').waitFor();
  await dialog.locator('[data-document-page="2"]').scrollIntoViewIfNeeded();
  await page.waitForFunction(()=>document.querySelectorAll('.file-preview-dialog .uw-document-page>img').length===2&&[...document.querySelectorAll<HTMLImageElement>('.file-preview-dialog .uw-document-page>img')].every(img=>img.naturalWidth>0));
  await dialog.getByRole('button',{name:'关闭文件预览',exact:true}).click();
  const path=reads.find(x=>x.includes('/previews/'))!.split('/previews/');
  const threadId=path[0].split('/').at(-2)!,url=path[0]+'/previews/'+path[1].split('/')[0]+'/download?revision=0';
  // A scoped manager/open result is already a preview. Don't resubmit it to /resolve.
  await page.evaluate(detail=>window.dispatchEvent(new CustomEvent('fixture-room-preview',{detail})),{threadId,url});
  await dialog.getByLabel('预览阅读工具').waitFor();
  expect(await dialog.getByRole('button',{name:'加入 Magic Space'}).count()).toBe(0);
  expect(writes).toEqual(['resolve','preview']);
  expect(await docs.library()).toEqual([]);
 }finally{
  await browser.close();await vite.close();api.closeAllConnections();api.close();
  await docs.close();await rm(home,{recursive:true,force:true});
 }
},100000);
