import {resolveOfficeExecutable} from '../src/server/uw/office-preview.js';
import {it,expect} from 'vitest';
import {createServer} from 'vite';
import express from 'express';
import {chromium} from 'playwright-core';
import {mkdtemp,mkdir,readFile,rm,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import {UwDocuments} from '../src/server/uw/documents.js';
import {SessionFileStore} from '../src/server/uw/session-files.js';
import {uwDocumentRoutes} from '../src/server/uw/document-routes.js';
import {fixturePython} from './helpers/python.js';
it('recovers a cached generic DOCX in the real Magic Space editor and saves native text',async()=>{
 const home=await realpath(await mkdtemp(join(tmpdir(),'session-office-browser-'))),project=join(home,'project'),directory=join(home,'documents'),thread='11111111-1111-4111-8111-111111111111';await mkdir(project);
 const files=new SessionFileStore({dataDir:home,assertThread:()=>{},readContext:async()=>({sessionId:thread,cwd:project,projectRoots:[project]})}),python=resolve('.local/pdf-editor-venv/bin/python'),docs=new UwDocuments({directory,python,sessionFiles:files}),source=join(home,'报名表.docx');
 execFileSync(fixturePython,['-c','from docx import Document\nimport sys\nd=Document();d.add_paragraph("Browser original");d.save(sys.argv[1])',source]);
 const original=await readFile(source),legacy=new UwDocuments({directory,python}),generic=await legacy.open(thread,source,undefined,{convertToPages:false});await legacy.history(thread,generic.id);await docs.migrateSessionSource(thread,generic.id);
 const app=express();app.use(express.json());app.get('/api/workspace/directory',(_req,res)=>res.json({projects:[{id:thread,name:'Word project',roots:[],nativeProjectId:null}],sessions:[{id:thread,projectId:thread,title:'Word 回归',nativeThreadId:thread,cwd:project,agent:'codex',collaboration:'no_execute',archived:false,updatedAt:'2026-10-23',summary:null}],observedAt:'2026-10-23',sync:{available:true,note:'synthetic'}}));app.use('/api/uw',uwDocumentRoutes({documents:docs}));
 const server=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent',plugins:[{name:'real-word-api',configureServer(server){server.middlewares.use(app);}}]});await server.listen();const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:1100,height:850}}),errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));page.setDefaultTimeout(20000);
  await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/session-office.html?thread=${thread}&id=${generic.id}`);
  await page.getByRole('button',{name:'打开 Word',exact:true}).click();const editor=page.getByRole('dialog',{name:'Magic Space 文件编辑器',exact:true});
  await editor.getByRole('button',{name:'编辑内容',exact:true}).click();const surface=page.frameLocator('iframe[title="Word 可视化编辑"]');
  await surface.getByText('Browser original',{exact:true}).waitFor({timeout:45000});
  await mkdir('.local/docx-verification',{recursive:true});await page.screenshot({path:'.local/docx-verification/before-edit.png'});await surface.getByText('Browser original',{exact:true}).click();await page.keyboard.press('ControlOrMeta+End');await page.keyboard.type(' Browser edited');
  const save=editor.getByRole('button',{name:'保存 Word',exact:true});await expect.poll(()=>save.isEnabled()).toBe(true);await save.click();
  await expect.poll(async()=>(await docs.get(thread,generic.id)).revision,{timeout:20000}).toBe(1);
  const next=await docs.get(thread,generic.id);expect(next.sourceFileId).toBeDefined();expect(await readFile(source)).toEqual(original);
  const savedText=execFileSync(fixturePython,['-c','from docx import Document\nimport sys\nprint("\\n".join(p.text for p in Document(sys.argv[1]).paragraphs))',next.sourcePath],{encoding:'utf8'});expect(savedText).toContain('Browser edited');
  for(const width of [390,1100]){await page.setViewportSize({width,height:850});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await mkdir('.local/docx-verification',{recursive:true});await page.screenshot({path:`.local/docx-verification/word-${width}.png`});}
  expect(errors).toEqual([]);
 }finally{await browser.close();await server.close();files.close();await rm(home,{recursive:true,force:true});}
},90000);

it('opens legacy DOC pages on mobile without offering an incompatible DOCX editor',async()=>{
 const home=await realpath(await mkdtemp(join(tmpdir(),'session-office-browser-'))),project=join(home,'project'),directory=join(home,'documents'),thread='11111111-1111-4111-8111-111111111111';await mkdir(project);
 const files=new SessionFileStore({dataDir:home,assertThread:()=>{},readContext:async()=>({sessionId:thread,cwd:project,projectRoots:[project]})}),python=resolve('.local/pdf-editor-venv/bin/python'),docs=new UwDocuments({directory,python,sessionFiles:files}),source=join(home,'报名表.docx');
 execFileSync(fixturePython,['-c','from docx import Document\nimport sys\nd=Document();d.add_paragraph("Browser original");d.save(sys.argv[1])',source]);
 execFileSync(await resolveOfficeExecutable(),['-env:UserInstallation=file://'+join(home,'fixture-profile'),'--headless','--convert-to','doc:MS Word 97','--outdir',home,source],{stdio:'ignore',timeout:30000});
 const legacySource=source.replace(/docx$/,'doc');
 const original=await readFile(legacySource),legacy=new UwDocuments({directory,python}),generic=await legacy.open(thread,legacySource,undefined,{convertToPages:false});await legacy.history(thread,generic.id);await docs.migrateSessionSource(thread,generic.id);
 const app=express();app.use(express.json());app.get('/api/workspace/directory',(_req,res)=>res.json({projects:[{id:thread,name:'Word project',roots:[],nativeProjectId:null}],sessions:[{id:thread,projectId:thread,title:'Word 回归',nativeThreadId:thread,cwd:project,agent:'codex',collaboration:'no_execute',archived:false,updatedAt:'2026-10-23',summary:null}],observedAt:'2026-10-23',sync:{available:true,note:'synthetic'}}));app.use('/api/uw',uwDocumentRoutes({documents:docs}));
 const server=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent',plugins:[{name:'real-word-api',configureServer(server){server.middlewares.use(app);}}]});await server.listen();const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:1100,height:850}}),errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));page.setDefaultTimeout(20000);
  await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/session-office.html?thread=${thread}&id=${generic.id}`);
  await page.getByRole('button',{name:'打开 Word',exact:true}).click();const editor=page.getByRole('dialog',{name:'Magic Space 文件编辑器',exact:true});
  await editor.getByRole('button',{name:'浏览与批注',exact:true}).waitFor();
  expect(await editor.getByRole('button',{name:'编辑内容',exact:true}).count()).toBe(0);
  await expect.poll(async()=>page.locator('.uw-document-page img').evaluateAll(images=>images.some(image=>(image as HTMLImageElement).naturalWidth>0)),{timeout:20000}).toBe(true);
  expect((await docs.downloadNative(thread,generic.id)).bytes).toEqual(original);expect(await readFile(legacySource)).toEqual(original);
  await page.setViewportSize({width:390,height:850});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await mkdir('.local/legacy-verification',{recursive:true});await page.screenshot({path:'.local/legacy-verification/doc-mobile.png'});
  expect(errors).toEqual([]);
 }finally{await browser.close();await server.close();files.close();await rm(home,{recursive:true,force:true});}
},90000);
