import {afterAll,beforeAll,expect,it} from 'vitest';
import {build} from 'vite';
import express from 'express';
import {createServer,type Server} from 'node:http';
import {mkdtemp,mkdir,readFile,rm,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import {brotliDecompressSync} from 'node:zlib';
import {chromium,webkit,type Browser,type BrowserContext} from 'playwright-core';
import {UwDocuments} from '../src/server/uw/documents';
import {SessionFileStore} from '../src/server/uw/session-files';
import {uwDocumentRoutes} from '../src/server/uw/document-routes';
import {officeAssetHeaders} from '../src/server/office-assets';
import {fixturePython} from './helpers/python';

const thread='11111111-1111-4111-8111-111111111111',prefix='/_developer-preview/r/word-startup';
let root:string,source:string,original:Buffer,docId:string,frameAsset:string,entryAsset:string,origin:string,files:SessionFileStore,docs:UwDocuments,server:Server,browser:Browser,blocked=false,frameRequests=0,legacyBlocks=0;
beforeAll(async()=>{
 root=await realpath(await mkdtemp(join(tmpdir(),'word-startup-')));const project=join(root,'project');await mkdir(project);
 // Build the fixture as the sole root. The workbench entry also mounts #root.
 await build({logLevel:'silent',build:{outDir:join(root,'client'),emptyOutDir:true,rolldownOptions:{input:resolve('tests/fixtures/session-office.html')}}});
 const output=await build({configFile:resolve('vite.office.config.ts'),logLevel:'silent',build:{outDir:join(root,'client')}});

 for(const result of Array.isArray(output)?output:[output])if('output'in result)for(const item of result.output)if(item.type==='chunk'){if(item.facadeModuleId?.endsWith('/src/client/office/frame.tsx'))frameAsset=item.fileName;if(item.isEntry&&item.facadeModuleId?.endsWith('/office.html'))entryAsset=item.fileName;}
 expect(frameAsset).toBeTruthy();const builtFrame=join(root,'client',frameAsset);expect(brotliDecompressSync(await readFile(builtFrame+'.br')).equals(await readFile(builtFrame))).toBe(true);
 source=join(root,'startup.docx');execFileSync(fixturePython,['-c','from docx import Document\nimport sys\nd=Document();d.add_paragraph("Startup original");d.save(sys.argv[1])',source]);original=await readFile(source);
 files=new SessionFileStore({dataDir:root,assertThread:()=>{},readContext:async()=>({sessionId:thread,cwd:project,projectRoots:[project]})});docs=new UwDocuments({directory:join(root,'documents'),python:resolve('.local/pdf-editor-venv/bin/python'),sessionFiles:files});docId=(await docs.open(thread,source)).id;
 const app=express();app.use(express.json());app.get('/api/workspace/directory',(_req,res)=>res.json({projects:[{id:thread,name:'Word',roots:[],nativeProjectId:null}],sessions:[{id:thread,projectId:thread,nativeThreadId:thread,title:'Word 回归',cwd:project,agent:'codex',collaboration:'no_execute',archived:false,updatedAt:'',summary:null}],observedAt:'',sync:{available:true,note:''}}));app.use('/api/uw',uwDocumentRoutes({documents:docs}));
 app.get(prefix+'/legacy-entry-blocked',(_req,res)=>{legacyBlocks++;res.end();});
 app.get(prefix+'/legacy-office-cache-sw.js',(_req,res)=>res.type('text/javascript').send(`self.addEventListener('install',e=>e.waitUntil(self.skipWaiting()));self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));self.addEventListener('fetch',e=>{if(new URL(e.request.url).pathname===${JSON.stringify(prefix) }+'/'+${JSON.stringify(entryAsset)}){void fetch('./legacy-entry-blocked');e.respondWith(new Promise(()=>{}));}});`));
 app.use(prefix,(req,res,next)=>{const headers=officeAssetHeaders(req.path);if(headers)for(const [key,value] of Object.entries(headers))res.setHeader(key,value);if(req.path==='/'+frameAsset){frameRequests++;if(blocked)return res.status(503).type('text/plain').send('Temporary module failure');}next();},express.static(join(root,'client')));
 app.use((error:Error&{status?:number},_req:express.Request,res:express.Response,_next:express.NextFunction)=>res.status(error.status??500).json({error:error.message}));server=createServer(app);await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));origin=`http://127.0.0.1:${(server.address() as {port:number}).port}`;browser=await chromium.launch({channel:'chrome',headless:true});
},60000);
afterAll(async()=>{await browser?.close();server?.closeAllConnections();if(server)await new Promise<void>(done=>server.close(()=>done()));await docs?.close();files?.close();if(root)await rm(root,{recursive:true,force:true});});
async function open(context:BrowserContext,poison=false,phoneShell=false,explicit=false){
 const page=await context.newPage();page.setDefaultTimeout(10000);await page.goto(`${origin}${prefix}/tests/fixtures/session-office.html?thread=${thread}&id=${docId}${phoneShell?'&workbench=1&phoneShell=1':''}${explicit?'&freshDocument=1':''}`,{waitUntil:'domcontentloaded'});
 if(poison)await page.evaluate(async key=>{const cache=await caches.open('butler-office-code-v1');await cache.put(key,new Response('throw new Error("Damaged cached editor module");',{headers:{'Content-Type':'text/javascript'}}));},`${origin}${prefix}/${frameAsset}`);
 await page.getByRole('button',{name:explicit?'用正文编辑打开':'打开 Word',exact:true}).click();const dialog=page.getByRole('dialog',{name:'Magic Space 文件编辑器',exact:true});if(!explicit)await dialog.getByRole('button',{name:'编辑内容',exact:true}).click();return {page,dialog,surface:page.frameLocator('iframe[title="Word 可视化编辑"]')};
}
it('opens Word when a previous cache worker stalls the entry script before it can report an error',async()=>{
 const context=await browser.newContext();legacyBlocks=0;
 try{
  const setup=await context.newPage();await setup.goto(`${origin}${prefix}/tests/fixtures/session-office.html?thread=${thread}&id=${docId}`,{waitUntil:'domcontentloaded'});
  await setup.evaluate(async prefix=>{const registration=await navigator.serviceWorker.register(prefix+'/legacy-office-cache-sw.js',{scope:prefix+'/office.html'});if(registration.active?.state==='activated')return;const worker=registration.installing??registration.waiting??registration.active!;await new Promise<void>(done=>worker.addEventListener('statechange',()=>{if(worker.state==='activated')done();}));},prefix);
  await setup.evaluate(prefix=>{const frame=document.createElement('iframe');frame.id='legacy-probe';frame.src=prefix+'/office.html';document.body.append(frame);},prefix);
  await expect.poll(()=>legacyBlocks).toBe(1);expect(await setup.frameLocator('#legacy-probe').locator('body').innerText()).toContain('正在打开工具窗口');await setup.locator('#legacy-probe').evaluate(frame=>frame.remove());await setup.close();
  const {surface}=await open(context);await surface.getByText('Startup original',{exact:true}).waitFor();expect(legacyBlocks).toBe(1);expect(await readFile(source)).toEqual(original);
 }finally{await context.close();}
},35000);
it.each([390,1440])('bounds failed startup retries, reports failure in the host and loads after the connection recovers at %ipx',async width=>{
 const phone=width===390;
 const context=await browser.newContext({serviceWorkers:'block',viewport:{width,height:850}});blocked=true;frameRequests=0;
 // A failed module preload and its import can each request the chunk. Count
 // iframe documents so the retry bound measures editor starts on every browser.
 const starts:string[]=[];context.on('request',request=>{const url=new URL(request.url());if(request.isNavigationRequest()&&url.pathname===prefix+'/office.html')starts.push(url.search);});
 try{const {page,dialog,surface}=await open(context);
  const retry=dialog.getByRole('button',{name:phone?'重试完整排版':'重试',exact:true});await retry.waitFor();expect(starts).toEqual(['','?office-retry=1']);
  if(phone)expect(await dialog.getByRole('textbox',{name:'段落 1'}).inputValue()).toBe('Startup original');
  else {
   await dialog.getByRole('alert').filter({hasText:'Word 编辑器'}).waitFor();
   expect(await dialog.getByRole('button',{name:'保存 Word',exact:true}).isDisabled()).toBe(true);
  }
  blocked=false;await retry.click();await surface.getByText('Startup original',{exact:true}).waitFor();
  // Mobile starts a fresh layout editor after the text fallback. Desktop retries the existing frame.
  expect(starts).toEqual(['','?office-retry=1',phone?'':'?office-retry=2']);expect(await dialog.getByRole('alert').count()).toBe(0);expect(await readFile(source)).toEqual(original);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 }finally{blocked=false;await context.close();}
},40000);
it.each(['Chrome','WebKit'])('puts editable phone text first when layout stalls and the assistant keyboard opens in %s',async engine=>{
 const agent=engine==='Chrome'?browser:await webkit.launch();
 const context=await agent.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,serviceWorkers:'block'});
 let release!:()=>void;const rendering=new Promise<void>(done=>release=done);let contentReads=0;
 await context.route('**/'+frameAsset,async route=>{await rendering;await route.continue().catch(()=>{});});
 context.on('request',req=>{if(/\/content\?revision=/.test(req.url()))contentReads++;});
 try{
  const {page,dialog}=await open(context,false,true),field=dialog.getByRole('textbox',{name:'段落 1'}),bar=page.locator('.direct-connection');
  await field.waitFor();expect(await field.inputValue()).toBe('Startup original');expect(await bar.count()).toBe(1);expect(await bar.isVisible()).toBe(false);
  await dialog.getByRole('button',{name:'会话辅助',exact:true}).click();
  const panel=dialog.locator('.word-assistant'),instruction=panel.getByRole('textbox');await instruction.fill('保留助手草稿');
  // Focus happens before Safari's keyboard resize, and sometimes without it.
  expect(await panel.locator('header').isVisible()).toBe(false);expect(await page.locator('.document-tab-strip').isVisible()).toBe(false);
  await page.evaluate(()=>{Object.defineProperties(visualViewport!,{height:{configurable:true,value:354},offsetTop:{configurable:true,value:38}});visualViewport!.dispatchEvent(new Event('resize'));});
  await expect.poll(()=>page.locator('html').getAttribute('data-mobile-keyboard')).toBe('true');
  const paper=(await dialog.locator('.mobile-word-paper').boundingBox())!,input=(await instruction.boundingBox())!,line=(await field.boundingBox())!;
  expect(paper.y).toBeCloseTo(38,0);expect(paper.height).toBeGreaterThan(230);expect(line.y).toBeLessThan(paper.y+24);
  expect(await instruction.evaluate(el=>{const r=el.getBoundingClientRect();return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===el;})).toBe(true);
  expect(line.y+line.height).toBeLessThan(input.y);expect(input.y+input.height).toBeLessThanOrEqual(393);
  // First keystroke claims this editor. Late downloads cannot replace the field, IME or draft.
  await field.fill('本机文字草稿');release();expect(await field.inputValue()).toBe('本机文字草稿');
  expect(await dialog.locator('iframe').count()).toBe(0);expect(contentReads).toBe(1);
  await page.evaluate(()=>{Object.defineProperties(visualViewport!,{height:{configurable:true,value:844},offsetTop:{configurable:true,value:0}});visualViewport!.dispatchEvent(new Event('resize'));});
  await field.blur();await panel.waitFor();expect(await instruction.inputValue()).toBe('保留助手草稿');
  expect(await dialog.getByRole('button',{name:'切换排版模式'}).isDisabled()).toBe(true);expect(await readFile(source)).toEqual(original);
 }finally{release();await context.close();if(agent!==browser)await agent.close();}
},45000);
it('ignores a damaged legacy code cache, saves a DOCX and reopens its saved contents',async()=>{
 const context=await browser.newContext();blocked=false;frameRequests=0;
 try{const {page,dialog,surface}=await open(context,true);await surface.getByText('Startup original',{exact:true}).waitFor();expect(frameRequests).toBe(1);expect(await page.locator('iframe[title="Word 可视化编辑"]').getAttribute('src')).not.toContain('office-retry=');
  await surface.getByText('Startup original',{exact:true}).click();await page.keyboard.press('ControlOrMeta+End');await page.keyboard.type(' saved after recovery');const save=dialog.getByRole('button',{name:'保存 Word',exact:true});await expect.poll(()=>save.isEnabled()).toBe(true);await save.click();await expect.poll(async()=>(await docs.get(thread,docId)).revision,{timeout:20000}).toBe(1);
  await expect.poll(()=>dialog.locator('.office-rich-actions small').innerText()).toBe('已保存');await page.getByRole('button',{name:'关闭 startup.docx',exact:true}).click();await page.getByRole('button',{name:'打开 Word',exact:true}).click();await page.getByRole('dialog',{name:'Magic Space 文件编辑器',exact:true}).getByRole('button',{name:'编辑内容',exact:true}).click();await surface.getByText('Startup original saved after recovery',{exact:true}).waitFor();expect(await readFile(source)).toEqual(original);
 }finally{await context.close();}
},45000);

it.each(['Chrome','WebKit'])('saves and reopens Word text on the phone without the layout script in %s',async engine=>{
 const agent=engine==='Chrome'?browser:await webkit.launch();const ctx=await agent.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,serviceWorkers:'block'});
 const revision=(await docs.get(thread,docId)).revision;blocked=true;
 try{
  const {dialog,page}=await open(ctx,false,true,true),field=dialog.getByRole('textbox',{name:'段落 1'});
  const text='手机保存的文字 '+engine;await field.fill(text);await dialog.getByRole('button',{name:'保存文字'}).click();
  await expect.poll(async()=>(await docs.get(thread,docId)).revision,{timeout:12000}).toBe(revision+1);
  await page.reload();await page.getByRole('button',{name:'用正文编辑打开',exact:true}).click();
  await expect.poll(()=>field.inputValue()).toBe(text);expect(await readFile(source)).toEqual(original);
 }finally{blocked=false;await ctx.close();if(agent!==browser)await agent.close();}
},45000);
