import {expect,it} from 'vitest';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer as httpServer} from 'node:http';
import express from 'express';
import {createServer} from 'vite';
import {chromium} from 'playwright-core';
import {UwDocuments} from '../src/server/uw/documents';
import {uwDocumentRoutes} from '../src/server/uw/document-routes';
const thread='11111111-1111-4111-8111-111111111111';

async function fixture(run:(page:import('playwright-core').Page,documents:UwDocuments,id:string)=>Promise<void>,rejectSave=false,initialBytes=Buffer.from('def greet(name):\n    return "你好 " + name\n')){
 const home=await mkdtemp(join(tmpdir(),'script-editor-')),documents=new UwDocuments({directory:join(home,'docs'),python:'/missing-python'});
 const doc=await documents.openBytes(thread,initialBytes,'sample.py');
 const app=express();app.use(express.json());
 if(rejectSave)app.post(`/api/uw/codex/sessions/${thread}/documents/${doc.id}/text`,(_req,res)=>res.status(409).json({error:'文件已有新版本'}));
 app.use('/api/uw',uwDocumentRoutes({documents}));
 const api=httpServer(app);await new Promise<void>(done=>api.listen(0,'127.0.0.1',done));
 const vite=await createServer({cacheDir:join(home,'vite'),server:{host:'127.0.0.1',port:0,hmr:false,proxy:{'/api':`http://127.0.0.1:${(api.address() as {port:number}).port}`}},logLevel:'silent'});await vite.listen();
 const browser=await chromium.launch({headless:true,channel:'chrome'});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});page.setDefaultTimeout(7000);
  await page.goto(`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}/tests/fixtures/document-history.html?document=${doc.id}`);
  await page.getByRole('button',{name:'打开文档',exact:true}).click();await run(page,documents,doc.id);
 }finally{await browser.close();await vite.close();api.closeAllConnections();await new Promise<void>(done=>api.close(()=>done()));await documents.close();await rm(home,{recursive:true,force:true});}
}

it('edits highlighted Python on a phone, searches/replaces and saves a new M revision',async()=>fixture(async(page,documents,id)=>{
 const editor=page.getByRole('region',{name:'脚本编辑器',exact:true});await editor.waitFor();
 const code=editor.locator('.cm-content');expect(await code.getAttribute('contenteditable')).toBe('true');expect(await editor.locator('.cm-lineNumbers').count()).toBe(1);expect(await code.locator('span').count()).toBeGreaterThan(0);
 await code.fill('print("first")\n');await code.press('End');await page.keyboard.type('# stable');
 await page.getByRole('button',{name:'文件操作',exact:true}).click();
 const tools=page.getByLabel('文本编辑工具',{exact:true});
 await tools.getByRole('button',{name:'撤销',exact:true}).click();expect(await code.innerText()).not.toContain('# stable');await tools.getByRole('button',{name:'重做',exact:true}).click();expect(await code.innerText()).toContain('# stable');
 await tools.getByRole('button',{name:'查找替换',exact:true}).click();await editor.getByLabel('查找文本',{exact:true}).fill('first');await editor.getByLabel('替换为',{exact:true}).fill('second');await editor.getByRole('button',{name:'全部替换',exact:true}).click();expect(await code.innerText()).toContain('second');
 await page.getByRole('button',{name:'保存新版本',exact:true}).click();await expect.poll(async()=>(await documents.get(thread,id)).revision).toBe(1);
 expect((await documents.textContent(thread,id)).text).toContain('second');expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
}),30000);

it('scopes save shortcuts and preserves the editable draft after a conflicting save',async()=>fixture(async(page,documents,id)=>{
 const editor=page.getByRole('region',{name:'脚本编辑器',exact:true});await editor.waitFor();const code=editor.locator('.cm-content');
 await code.fill('print("unsaved")');await code.press('ControlOrMeta+s');
 await page.getByRole('alert').filter({hasText:'文件已有新版本'}).waitFor();expect(await code.innerText()).toContain('unsaved');expect((await documents.get(thread,id)).revision).toBe(0);
 await code.press('End');await page.keyboard.type(' # kept');expect(await code.innerText()).toContain('# kept');
 await page.getByRole('button',{name:'文件操作',exact:true}).click();
 const downloadEvent=page.waitForEvent('download');
 await page.getByRole('button',{name:'下载草稿',exact:true}).click();
 const download=await downloadEvent;
 expect(await readFile((await download.path())!,'utf8')).toContain('# kept');
 await page.evaluate(()=>window.dispatchEvent(new Event('fixture-revoke-access')));await expect.poll(()=>page.locator('.cm-content[contenteditable=true]').count()).toBe(0);
},true),30000);

it('edits large UTF-16 sources and preserves their BOM and encoding',async()=>fixture(async(page,documents,id)=>{
 await page.getByRole('button',{name:'编辑文本',exact:true}).click();const editor=page.getByRole('region',{name:'脚本编辑器',exact:true});await editor.waitFor();const code=editor.locator('.cm-content');expect(await code.getAttribute('contenteditable')).toBe('true');await code.fill('print(\"UTF16 kept\")');await page.getByRole('button',{name:'保存新版本',exact:true}).click();await expect.poll(async()=>(await documents.get(thread,id)).revision).toBe(1);expect((await documents.download(thread,id,1)).bytes.subarray(0,2)).toEqual(Buffer.from([0xff,0xfe]));
},false,Buffer.concat([Buffer.from([0xff,0xfe]),Buffer.from('中'.repeat(50000),'utf16le')])),30000);

it('saves a large in-progress draft without truncating its tail or replacing the original',async()=>fixture(async(page,documents,id)=>{
 const editor=page.getByRole('region',{name:'脚本编辑器',exact:true});await editor.waitFor();const code=editor.locator('.cm-content');await code.fill('中'.repeat(44000));
 await page.getByRole('button',{name:'保存新版本',exact:true}).click();await expect.poll(async()=>(await documents.get(thread,id)).revision).toBe(1);expect((await documents.textContent(thread,id,1)).text).toBe('中'.repeat(44000));
 const actions=page.getByRole('button',{name:'文件操作',exact:true});await actions.click();
 await page.getByText(/· 已保存$/).waitFor();await actions.click();
 await page.getByRole('button',{name:'编辑文本',exact:true}).click();await code.fill('print("reduced")');await page.getByRole('button',{name:'保存新版本',exact:true}).click();await expect.poll(async()=>(await documents.get(thread,id)).revision).toBe(2);expect((await documents.downloadOriginal(thread,id)).bytes.toString()).toContain('def greet');
}),30000);
