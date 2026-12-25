import express from 'express';
import {createServer} from 'node:http';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {build} from 'vite';
import {chromium,webkit} from 'playwright-core';
import {expect,it} from 'vitest';
import {sendRemoteOutcome} from '../src/server/remote/http';
const hash=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
for(const [name,engine] of [['Chrome',chromium],['WebKit',webkit]] as const)it(`${name} cloud facade saves actual Express parameterized text and JSON above 1 MiB through the native saver`,async()=>{
 const out=await mkdtemp(join(tmpdir(),'cloud-native-'));await build({configFile:false,publicDir:false,logLevel:'silent',build:{outDir:out,emptyOutDir:false,lib:{entry:'tests/fixtures/direct-download/cloud-probe.ts',formats:['es'],fileName:()=> 'probe.js'}}});
 const app=express(),bytes=Buffer.from(JSON.stringify({text:'合成'.repeat(230000)})),headers:string[]=[];expect(bytes.length).toBeGreaterThan(1024*1024);
 app.get('/',(_req,res)=>res.type('html').send('<!doctype html><html><head><meta charset="utf-8"></head><body><script type="module" src="/probe.js"></script></body></html>'));
 app.get('/probe.js',(_req,res)=>res.sendFile(join(out,'probe.js')));app.use('/tools',express.static('public/tools'));
 app.get('/api/attachments/:id',(req,res)=>{expect(req.header('X-Butler-Token')).toBe('synthetic');res.on('finish',()=>headers.push(String(res.getHeader('Content-Type'))));sendRemoteOutcome(res,{kind:'file',status:200,httpHeaders:{'X-Content-Type-Options':'nosniff','Cache-Control':'no-store'},file:{name:'合成.txt',mime:req.params.id.startsWith('1')?'text/plain':'application/json',size:bytes.length,bytes,disposition:'attachment'}});});
 const server=createServer(app);await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));const browser=await engine.launch(name==='Chrome'?{channel:'chrome',headless:true}:{headless:true});
 try{const page=await browser.newPage({acceptDownloads:true});await page.goto(`http://127.0.0.1:${(server.address() as any).port}/`);
 for(const kind of ['text','json']){await page.evaluate(()=>(window as any).status='pending');const download=page.waitForEvent('download',{timeout:7000});void download.catch(()=>{});await page.click('#'+kind);await expect.poll(()=>page.evaluate(()=>(window as any).status),{timeout:7000}).toBe('complete');const saved=await download,path=join(out,kind);await saved.saveAs(path);expect(await saved.failure()).toBeNull();expect(saved.suggestedFilename()).toBe('合成.txt');const actual=await readFile(path);expect(actual.equals(bytes)).toBe(true);expect(hash(actual)).toBe(hash(bytes));expect(await page.evaluate(()=>(window as any).mime)).toBe(kind==='text'?'text/plain':'application/json');}
 expect(headers).toEqual(['text/plain; charset=utf-8','application/json; charset=utf-8']);
 }finally{await browser.close();server.closeAllConnections();await new Promise<void>(done=>server.close(()=>done()));await rm(out,{recursive:true,force:true});}
},30000);
