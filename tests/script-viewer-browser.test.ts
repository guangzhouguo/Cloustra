import {it,expect} from 'vitest';
import express from 'express';
import {createServer as httpServer} from 'node:http';
import {createServer} from 'vite';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {existsSync} from 'node:fs';
import {chromium,webkit} from 'playwright-core';
import {UwDocuments} from '../src/server/uw/documents';
import {uwDocumentRoutes} from '../src/server/uw/document-routes';
const thread='11111111-1111-4111-8111-111111111111';
for(const [engine,name,extension] of [[chromium,'Chrome','py'],[webkit,'WebKit','ts']] as const){
 it.skipIf(name==='WebKit'&&!existsSync(webkit.executablePath()))(`${name}: opens a script on an older read-only host with highlighting and search, keeps source read-only and scrolls on a phone`,async()=>{
  const home=await mkdtemp(join(tmpdir(),'script-viewer-')),path=join(home,'sample.'+extension);
  const text=(extension==='py'?'def greet(name):\n    return "你好 " + name\n':'function greet(name: string): string { return "你好 " + name; }\n')+
   '# <script>window.scriptExecuted = true</script>\n'+Array.from({length:name==='Chrome'?20000:1500},(_,i)=>`# source line ${i}`).join('\n');
  await writeFile(path,text);const documents=new UwDocuments({directory:join(home,'docs'),python:'/missing-python'}),doc=await documents.open(thread,path);
  const app=express();app.use(express.json());app.get(`/api/uw/codex/sessions/${thread}/documents/${doc.id}/history/:versionId`,async(req,res)=>res.json({...await documents.historyDocument(thread,doc.id,req.params.versionId),textEditing:undefined}));app.get(`/api/uw/codex/sessions/${thread}/documents/${doc.id}`,async(_req,res)=>res.json({...await documents.get(thread,doc.id),textEditing:undefined}));let textWrites=0;app.use((req,_res,next)=>{if(req.method==='POST'&&req.path.endsWith('/text'))textWrites++;next();});app.use('/api/uw',uwDocumentRoutes({documents}));
  const api=httpServer(app);await new Promise<void>(done=>api.listen(0,'127.0.0.1',done));
  const vite=await createServer({cacheDir:join(home,'vite'),server:{host:'127.0.0.1',port:0,hmr:false,proxy:{'/api':`http://127.0.0.1:${(api.address() as {port:number}).port}`}},logLevel:'silent'});await vite.listen();
  const browser=await engine.launch({headless:true,...(name==='Chrome'?{channel:'chrome'}:{})});
  try{
   const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});page.setDefaultTimeout(8000);
   await page.goto(`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}/tests/fixtures/document-history.html?document=${doc.id}`);
   await page.getByRole('button',{name:'打开文档',exact:true}).click();const viewer=page.getByRole('region',{name:'代码查看器'});await viewer.waitFor();if(name==='Chrome'){await viewer.getByRole('button',{name:'继续读取',exact:true}).click();await viewer.getByText('已读取全部',{exact:true}).waitFor();}
   const code=viewer.locator('.cm-content');expect(await code.getAttribute('contenteditable')).toBe('false');expect(await code.innerText()).toContain('greet');expect(await code.locator('span').count()).toBeGreaterThan(0);
   expect(await page.getByRole('button',{name:'保存新版本',exact:true}).count()).toBe(0);expect(await page.getByRole('button',{name:'编辑文本',exact:true}).count()).toBe(0);
   await viewer.getByRole('button',{name:'查找',exact:true}).click();await viewer.getByPlaceholder('查找').fill(name==='Chrome'?'source line 19999':'source line 1499');await viewer.getByRole('button',{name:'下一个',exact:true}).click();
   await expect.poll(()=>viewer.locator('.cm-scroller').evaluate(el=>el.scrollTop)).toBeGreaterThan(100);expect(await code.innerText()).toContain(name==='Chrome'?'source line 19999':'source line 1499');
   expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);expect(await page.evaluate(()=>(window as any).scriptExecuted)).toBeUndefined();expect(await readFile(path,'utf8')).toBe(text);expect(textWrites).toBe(0);if(name==='Chrome'){await page.context().grantPermissions(['clipboard-read','clipboard-write']);await viewer.getByRole('button',{name:'复制全文',exact:true}).click();await expect.poll(()=>page.evaluate(()=>navigator.clipboard.readText())).toBe(text);}
   await page.evaluate(()=>window.dispatchEvent(new Event('fixture-revoke-access')));await expect.poll(()=>page.getByRole('region',{name:'代码查看器'}).count()).toBe(0);
  }finally{await browser.close();await vite.close();api.closeAllConnections();await new Promise<void>(done=>api.close(()=>done()));await documents.close();await rm(home,{recursive:true,force:true});}
 },30000);
}
