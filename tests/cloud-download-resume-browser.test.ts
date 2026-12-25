import express from 'express';
import {createServer} from 'node:http';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {build} from 'vite';
import {chromium,webkit} from 'playwright-core';
import {expect,it} from 'vitest';
import {DirectTransfers} from '../src/server/direct-transfers';
import {downloadTransferRoutes} from '../src/server/download-transfer-routes';
for(const [name,engine] of [['Chrome',chromium],['WebKit',webkit]] as const)it(`${name} resumes a cloud download after a socket failure at 80 MiB`,async()=>{
 const root=await mkdtemp(join(tmpdir(),'cloud-resume-')),bytes=Buffer.alloc(82*1048576+19,37),hash=createHash('sha256').update(bytes).digest('hex');let fail=true;
 const service=new DirectTransfers({dataDir:root,resolveFile:async()=>({bytes,size:bytes.length,name:'resume.bin',mime:'application/octet-stream'}),finalize:async()=>({status:200,body:{}}),lookupReceipt:async()=>undefined}),indices:number[]=[];
 await build({configFile:false,publicDir:false,logLevel:'silent',build:{outDir:root,emptyOutDir:false,lib:{entry:'tests/fixtures/direct-download/cloud-range-probe.ts',formats:['es'],fileName:()=> 'probe.js'}}});
 const app=express();app.get('/',(_req,res)=>res.type('html').send('<!doctype html><button id="save">Save</button><script type="module" src="/probe.js"></script>'));app.get('/probe.js',(_req,res)=>res.sendFile(join(root,'probe.js')));app.use('/tools',express.static('public/tools'));
 app.use('/api/download-transfers',(req,res,next)=>{const match=/\/ranges\/(\d+)$/.exec(req.path);if(match){const index=Number(match[1]);indices.push(index);if(fail&&index>=1280){res.destroy();return;}}next();},downloadTransferRoutes(service,()=>({accessMode:'local',csrfToken:'fixture',principal:{computerId:'test',sessionId:'test',origin:'local',preview:false},signal:new AbortController().signal,assertAuthorized(){}})));
 const server=createServer(app);await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));const browser=await engine.launch(name==='Chrome'?{channel:'chrome',headless:true}:{headless:true});
 try{
  const page=await browser.newPage({acceptDownloads:true});await page.goto(`http://127.0.0.1:${(server.address() as any).port}/`);
  const pending=page.waitForEvent('download');await page.click('#save');const failed=await pending;await expect.poll(()=>page.evaluate(()=>(window as any).rangeProbe.status),{timeout:45000}).toBe('failed');expect(await failed.failure()).not.toBeNull();expect(await page.evaluate(()=>(window as any).rangeProbe.bytes)).toBe(80*1048576);
  fail=false;indices.length=0;
  // Reload also exercises the persistent cache, not only the in-memory prefix.
  await page.reload();const retry=page.waitForEvent('download');await page.click('#save');const saved=await retry,path=await saved.path();expect(await saved.failure()).toBeNull();expect(createHash('sha256').update(await readFile(path!)).digest('hex')).toBe(hash);expect(indices).toEqual([1280,1296,1312]);
  // window.open copies sessionStorage. A child retry must not DELETE the live
  // parent's snapshot merely because it inherited its pending-cleanup record.
  await page.reload();await page.evaluate(()=>(window as any).holdDownload());
  const popupEvent=page.waitForEvent('popup');await page.evaluate(()=>window.open('/','_blank'));const popup=await popupEvent;await popup.waitForLoadState();
  expect(await popup.evaluate(()=>Object.keys(sessionStorage).some(key=>key.includes(':pending:')))).toBe(true);
  await popup.evaluate(()=>(window as any).holdDownload());
  expect(await page.evaluate(()=>(window as any).readHeld())).toBe(65536);await popup.evaluate(()=>(window as any).cancelHeld());

 }finally{await browser.close();server.closeAllConnections();await new Promise<void>(done=>server.close(()=>done()));service.close();await rm(root,{recursive:true,force:true});}
},120000);
