import {afterAll,beforeAll,expect,it} from 'vitest';
import {chromium,type Browser} from 'playwright-core';
import express from 'express';
import {createServer} from 'node:http';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DeveloperVersions} from '../src/server/developer-versions';
import {previewFiles} from '../src/server/developer-routes';
let browser:Browser;
beforeAll(async()=>{browser=await chromium.launch({channel:'chrome',headless:true});});
afterAll(async()=>{await browser?.close();});
it.each([390,1440])('opens a Session iframe from a still-open old parent after update at width %i',async width=>{
 const root=mkdtempSync(join(tmpdir(),'preview-frame-')),client=join(root,'dist/client');mkdirSync(join(client,'assets'),{recursive:true});
 const session='11111111-1111-4111-8111-111111111111';
 const build=(id:string)=>{
  writeFileSync(join(client,'build-info.json'),JSON.stringify({format:1,application:'mac-butler',version:'1.0.3',buildId:id,builtAt:'2026-11-09T00:00:00Z',revision:null,apiVersion:1}));
  writeFileSync(join(client,'index.html'),`<html><head><script defer src="/assets/parent-${id}.js"></script></head><body><button>打开会话</button><iframe title="Session"></iframe></body></html>`);
  writeFileSync(join(client,`assets/parent-${id}.js`),`document.querySelector('button').onclick=()=>{document.querySelector('iframe').src='/_developer-preview/r/${id}/office.html?officeSession=${session}'};`);
  writeFileSync(join(client,'office.html'),`<html><head><script defer src="/assets/frame-${id}.js"></script></head><body><main></main></body></html>`);
  writeFileSync(join(client,`assets/frame-${id}.js`),`document.querySelector('main').textContent='${id}:'+new URLSearchParams(location.search).get('officeSession');`);
 };
 build('first');const versions=new DeveloperVersions({allowed:true,projectRoot:root,dataDir:join(root,'data')});versions.latest();
 const app=express();app.use('/_developer-preview',previewFiles(versions));const server=createServer(app);await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 const page=await browser.newPage({viewport:{width,height:800}});page.setDefaultTimeout(5000);
 try{
  const base=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
  await page.goto(base+'/_developer-preview/');
  build('second');versions.latest();
  await page.getByRole('button',{name:'打开会话'}).click();
  await expect.poll(()=>page.frameLocator('iframe').locator('body').innerText()).toBe('second:'+session);
  expect(await page.frameLocator('iframe').locator('meta[name="butler-client-base"]').getAttribute('content')).toBe('/_developer-preview/r/second');
  expect(page.url()).toBe(base+'/_developer-preview/');
 }finally{await page.close();server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));rmSync(root,{recursive:true,force:true});}
},15000);
