import {it,expect} from 'vitest';
import express from 'express';
import {createServer} from 'node:http';
import {chromium} from 'playwright-core';
import {build} from 'vite';
import {mkdtemp,mkdir,readFile,rm,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {UwDocuments} from '../src/server/uw/documents';
import {SessionFileStore} from '../src/server/uw/session-files';
import {MspaceShares} from '../src/server/mspace-shares';
import {mspaceShareRoutes} from '../src/server/mspace-share-routes';
import {fixturePython} from './helpers/python';
it('edits the host Word in the guest page, preserves a conflicting draft and keeps an exchange with its access file',async()=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'mspace-word-browser-'))),project=join(root,'project');await mkdir(project);const thread='11111111-1111-4111-8111-111111111111';
 // The guest loads the compiled Office frame. Build it in this test's isolated
 // root so a fresh checkout never depends on an existing application dist.
 await build({logLevel:'silent',build:{outDir:join(root,'dist/client'),emptyOutDir:true}});
 await build({configFile:'vite.office.config.ts',logLevel:'silent',build:{outDir:join(root,'dist/client'),emptyOutDir:false}});
 const files=new SessionFileStore({dataDir:root,assertThread:()=>{},readContext:async()=>({sessionId:thread,cwd:project,projectRoots:[project]})}),docs=new UwDocuments({directory:join(root,'documents'),python:resolve('.local/pdf-editor-venv/bin/python'),sessionFiles:files}),path=join(root,'report.docx');
 execFileSync(fixturePython,['-c','from docx import Document\nimport sys\nd=Document();d.add_paragraph("Shared Word original");d.save(sys.argv[1])',path]);const doc=await docs.open(thread,path),bytes=(await docs.downloadNative(thread,doc.id)).bytes,store=new MspaceShares(join(root,'mspace-shares.sqlite'));
 const share=store.create({title:'Same Word',permission:'edit',files:[{name:'report.docx',bytes,source:{threadId:thread,documentId:doc.id,sourceFileId:doc.sourceFileId}}]}),routers=mspaceShareRoutes({dataDir:root,projectRoot:root,documents:docs}),app=express();app.use('/mspace',routers.guests);app.use((err:any,_req:any,res:any,_next:any)=>res.status(err.status??400).json({error:err.message}));const server=createServer(app);await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const base=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
 const browser=await chromium.launch({channel:'chrome',headless:true});try{
  const page=await browser.newPage({viewport:{width:1300,height:900}});page.setDefaultTimeout(15000);const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(`${base}/mspace/?space=${share.id}#key=${share.token}`);await page.getByRole('button',{name:/^report.docx/}).click();
  const frame=page.frameLocator('iframe[title="Word 可视化编辑"]');await frame.getByText('Shared Word original',{exact:true}).waitFor({timeout:30000});
  let failNextRefresh=false;await page.route('**/mspace/api/**',async route=>{
   const request=route.request();if(request.method()==='PUT'){const response=await route.fetch();failNextRefresh=response.ok();await route.fulfill({response});}
   else if(failNextRefresh&&request.url()===base+'/mspace/api/'+share.id){failNextRefresh=false;await route.fulfill({status:503,json:{error:'Refresh temporarily unavailable'}});}
   else await route.continue();
  });
  await frame.getByText('Shared Word original',{exact:true}).click();await page.keyboard.press('ControlOrMeta+End');await page.keyboard.type(' Human edit');const save=page.getByRole('button',{name:'保存到共享空间',exact:true});await expect.poll(()=>save.isEnabled()).toBe(true);await save.click();
  await expect.poll(async()=>(await docs.get(thread,doc.id)).revision,{timeout:20000}).toBe(1);
  await expect.poll(()=>page.locator('#dirty').textContent()).toContain('已保存');await expect.poll(()=>page.locator('iframe[title="Word 可视化编辑"]').evaluate((element:any)=>element.inert)).toBe(false);await page.unroute('**/mspace/api/**');
  expect(execFileSync(fixturePython,['-c','from docx import Document\nimport sys\nprint(Document(sys.argv[1]).paragraphs[0].text)',(await docs.get(thread,doc.id)).sourcePath],{encoding:'utf8'})).toContain('Human edit');
  const contents=await docs.content(thread,doc.id);await docs.saveContent(thread,doc.id,{requestId:randomUUID(),revision:1,changes:[{id:contents.sections[0].blocks[0].id,text:'Agent remote update'}]});await page.getByRole('button',{name:'刷新文件'}).click();await frame.getByText('Agent remote update',{exact:true}).waitFor();
  await frame.getByText('Agent remote update',{exact:true}).click();await page.keyboard.press('ControlOrMeta+End');await page.keyboard.type(' local draft');
  await docs.saveContent(thread,doc.id,{requestId:randomUUID(),revision:2,changes:[{id:contents.sections[0].blocks[0].id,text:'Another remote update'}]});await page.getByRole('button',{name:'刷新文件'}).click();await frame.getByText(/local draft/).waitFor();await save.click();await expect.poll(()=>page.getByRole('alert').textContent()).toContain('新版本');expect((await docs.content(thread,doc.id)).sections[0].blocks[0].text).toBe('Another remote update');
  await page.getByRole('textbox',{name:'共享交流'}).fill('请保留当前草稿，稍后合并');await page.getByRole('button',{name:'发送到交流区',exact:true}).click();await page.locator('#activity').getByText('请保留当前草稿，稍后合并',{exact:true}).waitFor();
  const download=page.waitForEvent('download');await page.getByRole('button',{name:'交给我的 agent',exact:true}).click();const file=await download,text=await readFile((await file.path())!,'utf8');expect(text).toContain('mspace-remote/1');expect(text).toContain(share.id);expect(text).toContain(share.token);expect(text).toContain('/content');
  await page.setViewportSize({width:390,height:844});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);expect(errors).toEqual([]);
 }finally{await browser.close();server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));routers.close();store.close();files.close();await rm(root,{recursive:true,force:true});}
},90000);
