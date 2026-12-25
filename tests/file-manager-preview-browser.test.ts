import {openMspaceCollections} from './fixtures/mspace-navigation';
import {expect,it} from 'vitest';
import {createServer} from 'vite';
import {createServer as httpServer} from 'node:http';
import {execFileSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {mkdtemp,mkdir,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import express from 'express';
import sharp from 'sharp';
import {chromium,webkit} from 'playwright-core';
import {UwDocuments} from '../src/server/uw/documents';
import {uwDocumentRoutes} from '../src/server/uw/document-routes';
const thread='11111111-1111-4111-8111-111111111111',project='33333333-3333-4333-8333-333333333333';

for(const [name,engine]of [['Chrome',chromium],['WebKit',webkit]]as const)it.skipIf(name==='WebKit'&&!existsSync(webkit.executablePath()))(`${name}: previews file contents without adding them to M, and adds only on explicit selection`,async()=>{
 const home=await mkdtemp(join(tmpdir(),'manager-read-only-')),python=resolve('.local/pdf-editor-venv/bin/python');
 const files=[['source.py','print("Visible source code")'],['main.tex','\\documentclass{article}\n\\begin{document}Visible LaTeX source\\end{document}'],['notes.txt','Visible text notes']]as const;
 for(const [file,text]of files)await writeFile(join(home,file),text);
 await writeFile(join(home,'picture.png'),await sharp({create:{width:1200,height:800,channels:3,background:'#246fba'}}).png().toBuffer());
 execFileSync(python,['-c','import pymupdf,sys\nd=pymupdf.open();p=d.new_page();p.insert_text((40,60),"Visible PDF content");d.save(sys.argv[1])',join(home,'paper.pdf')]);
 const documents=new UwDocuments({directory:join(home,'documents'),python}),all=[...files.map(([file])=>file),'picture.png','paper.pdf'];
 const readSession=async()=>({session:{id:thread,provider:'codex',archived:false,cwd:home},items:[{role:'assistant',text:all.map(file=>`[${file}](<${join(home,file)}>)`).join('\n')}]})as any;
 const app=express();app.use(express.json({limit:'512kb'}));
 app.get('/api/workspace/directory',(_req,res)=>res.json({projects:[{id:project,name:'Preview fixture',roots:[],nativeProjectId:null}],sessions:[{id:thread,projectId:project,title:'File preview fixture',cwd:home,nativeThreadId:thread,agent:'codex',collaboration:'execute_reply',archived:false,updatedAt:new Date().toISOString(),summary:null}],observedAt:new Date().toISOString(),sync:{available:true,note:''}}));
 app.use('/api/uw',uwDocumentRoutes({documents,readSession}));
 app.use((error:Error&{status?:number},_req:express.Request,res:express.Response,_next:express.NextFunction)=>res.status(error.status??400).json({error:error.message}));
 const api=httpServer(app);await new Promise<void>(done=>api.listen(0,'127.0.0.1',done));
 const vite=await createServer({cacheDir:join(home,'vite'),server:{host:'127.0.0.1',port:0,hmr:false,proxy:{'/api':`http://127.0.0.1:${(api.address()as {port:number}).port}`}},logLevel:'silent'});await vite.listen();
 const browser=await engine.launch({headless:true,...(name==='Chrome'?{channel:'chrome'}:{})});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true});page.setDefaultTimeout(6000);const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  await page.goto(`http://127.0.0.1:${(vite.httpServer!.address()as {port:number}).port}/tests/fixtures/file-manager.html?windowed=1`);
  await page.getByRole('button',{name:'打开 M 空间',exact:true}).click();await openMspaceCollections(page);await page.getByRole('button',{name:'当前会话',exact:true}).click();
  const manager=page.getByRole('region',{name:'文件管理',exact:true});await manager.getByLabel('归类方式',{exact:true}).selectOption('all');
  for(const file of all){
   await manager.getByRole('button',{name:`打开 ${file}`,exact:true}).click();
   const preview=page.getByRole('dialog',{name:`文件预览：${file}`,exact:true});await preview.waitFor();
   if(file==='source.py')await preview.getByText('print("Visible source code")',{exact:true}).waitFor();
   else if(file==='main.tex')await preview.getByText(/Visible LaTeX source/).waitFor();
   else if(file==='notes.txt')await preview.getByText('Visible text notes',{exact:true}).waitFor();
   else await expect.poll(()=>preview.locator('.uw-document-page>img').evaluateAll(images=>images.some(image=>(image as HTMLImageElement).naturalWidth>0)),{timeout:10000}).toBe(true);
   expect((await documents.list(thread)).items,`Opening ${file} must not enroll it in M`).toEqual([]);
   expect(await preview.getByRole('button',{name:'加入 Magic Space',exact:true}).isEnabled()).toBe(true);
   await preview.getByRole('button',{name:'关闭文件预览',exact:true}).click();
  }
  const buttons=manager.locator('.file-manager-open');
  expect(await buttons.evaluateAll(items=>{const boxes=items.map(item=>item.getBoundingClientRect());return boxes.some((a,i)=>boxes.some((b,j)=>i!==j&&Math.abs(a.y-b.y)<2&&Math.abs(a.x-b.x)>20));}),'files should form an icon grid').toBe(true);
  expect(await manager.evaluate(element=>element.scrollWidth<=element.clientWidth+1)).toBe(true);
  await mkdir('.local/file-manager-preview-verification',{recursive:true});await manager.screenshot({path:`.local/file-manager-preview-verification/${name}-icons.png`});
  // Keep returning the catalogue captured before import, as if an older refresh
  // arrived late. Opening a retained file must not depend on catalog timing.
  const catalog=await page.request.get(new URL(`/api/uw/codex/sessions/${thread}/documents/manager?scope=session&q=&offset=0`,page.url()).href);expect(catalog.ok()).toBe(true);
  const staleCatalog=await catalog.json(),staleFile=staleCatalog.items.find((item:any)=>item.name==='source.py');
  expect(staleFile).toMatchObject({sourcePath:await realpath(join(home,'source.py'))});expect(staleFile.documentId).toBeUndefined();
  await page.route('**/documents/manager?*',route=>route.fulfill({json:staleCatalog}));
  await manager.getByRole('button',{name:'打开 source.py',exact:true}).click();const preview=page.getByRole('dialog',{name:'文件预览：source.py',exact:true});await preview.getByRole('button',{name:'加入 Magic Space',exact:true}).click();
  await expect.poll(async()=>(await documents.list(thread)).items.length).toBe(1);
  expect(await readFile(join(home,'source.py'),'utf8')).toBe('print("Visible source code")');
  await page.getByRole('button',{name:'关闭文件编辑器',exact:true}).click();
  const saved=(await documents.list(thread)).items[0];await documents.setMembership(thread,saved.id,false);await rm(join(home,'source.py'));
  await openMspaceCollections(page);await page.getByRole('button',{name:'当前会话',exact:true}).click();await manager.getByLabel('归类方式',{exact:true}).selectOption('all');await manager.getByRole('button',{name:'打开 source.py',exact:true}).click();
  const retained=page.getByRole('dialog',{name:'文件预览：source.py',exact:true});await retained.getByText('print("Visible source code")',{exact:true}).waitFor();
  expect((await documents.list(thread)).items).toEqual([]);await retained.getByRole('button',{name:'加入 Magic Space',exact:true}).click();
  await expect.poll(async()=>(await documents.list(thread)).items[0]?.id).toBe(saved.id);expect(await documents.library()).toHaveLength(1);expect(errors).toEqual([]);
 }finally{await browser.close();await vite.close();api.closeAllConnections();await new Promise<void>(done=>api.close(()=>done()));await rm(home,{recursive:true,force:true});}
},60000);
