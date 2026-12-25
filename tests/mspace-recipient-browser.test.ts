import {it,expect} from 'vitest';
import {chromium} from 'playwright-core';
import express from 'express';
import {createServer} from 'node:http';
import {mkdtempSync,rmSync,symlinkSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {MspaceShares} from '../src/server/mspace-shares';
import {mspaceShareRoutes} from '../src/server/mspace-share-routes';
it('opens attached code, persists edits, preserves a conflicting draft, and explains the local agent connection',async()=>{
 const root=mkdtempSync(join(tmpdir(),'mspace-recipient-browser-')),store=new MspaceShares(join(root,'mspace-shares.sqlite'));
 symlinkSync(join(process.cwd(),'public'),join(root,'public'),'dir');
 const share=store.create({title:'共享 C 项目',permission:'edit',files:[{name:'main.c',bytes:Buffer.from('int x=1;')},{name:'notes.txt',bytes:Buffer.from('notes')}]}),routers=mspaceShareRoutes({dataDir:root,projectRoot:root});
 const app=express();app.use('/mspace',routers.guests);app.use((error:any,_req:any,res:any,_next:any)=>res.status(error.status??500).json({error:error.message}));
 const server=createServer(app);await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage(),errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  await page.goto(`http://127.0.0.1:${(server.address() as {port:number}).port}/mspace/?space=${share.id}#key=${share.token}`);
  await page.getByRole('button',{name:/^main.c/}).click();const editor=page.getByRole('textbox',{name:'文件内容'});
  expect(await editor.inputValue()).toBe('int x=1;');await editor.fill('int x=2;');await page.getByRole('button',{name:'保存到共享空间'}).click();
  await expect.poll(()=>page.locator('#dirty').textContent()).toBe('已保存');
  const file=store.manifest(share.id,share.token).files[0];expect(store.read(share.id,share.token,file.id).bytes.toString()).toBe('int x=2;');
  let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});
  await page.route('**/files/*?revision=*',async route=>{await gate;await route.continue();});
  await editor.fill('int x=3;');await page.getByRole('button',{name:'保存到共享空间'}).click();
  try{expect(await page.getByRole('button',{name:/^notes.txt/}).isDisabled()).toBe(true);expect(await editor.isEditable()).toBe(false);}finally{release();}
  await expect.poll(()=>page.locator('#dirty').textContent()).toBe('已保存');await page.unrouteAll();
  await editor.fill('local draft');store.write(share.id,share.token,file.id,3,Buffer.from('remote draft'));await page.getByRole('button',{name:'保存到共享空间'}).click();
  await expect.poll(()=>page.getByRole('alert').textContent()).toContain('新版本');expect(await editor.inputValue()).toBe('local draft');
  await page.getByRole('button',{name:'连接我的 Codex'}).click();expect(await page.getByRole('link',{name:'下载 M 空间连接器'}).isVisible()).toBe(true);
  expect(await page.locator('#instructions').textContent()).toContain('node ./mspace-agent.mjs');
  await page.setViewportSize({width:390,height:844});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);expect(errors).toEqual([]);
 }finally{await browser.close();server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));routers.close();store.close();rmSync(root,{recursive:true,force:true});}
},20000);
