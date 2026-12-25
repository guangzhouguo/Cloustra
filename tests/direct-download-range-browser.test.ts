import {createServer} from 'node:http';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {build} from 'vite';
import {chromium,webkit} from 'playwright-core';
import {expect,it} from 'vitest';
import {DirectManager} from '../src/server/direct-manager';
import {DirectTransfers} from '../src/server/direct-transfers';
import {paintAssetHeaders} from '../src/server/paint-assets';
for(const [name,engine] of [['Chrome',chromium],['WebKit',webkit]] as const)it(`${name} saves range bytes over real WebRTC and retries without transferring the cached prefix again`,async()=>{
 const root=await mkdtemp(join(tmpdir(),'cloustra-range-e2e-')),bytes=Buffer.alloc(8*1048576+19,37),hash=createHash('sha256').update(bytes).digest('hex');
 const transfers=new DirectTransfers({dataDir:root,resolveFile:async()=>({bytes,size:bytes.length,name:'resume.bin',mime:'application/octet-stream'}),finalize:async()=>({status:200,body:{}}),lookupReceipt:async()=>undefined}),indices:number[]=[];let fail=true;
 const read=transfers.readDownloadRange.bind(transfers);transfers.readDownloadRange=async(ctx,id,index)=>{indices.push(index);if(fail&&index>=32)throw Error('synthetic connection interruption');return read(ctx,id,index);};
 const principal={computerId:randomUUID(),sessionId:randomUUID(),origin:'https://fixture.invalid',preview:false};
 const manager=new DirectManager({config:{enabled:true,stunServers:[]},authorize:()=>({csrfToken:'fixture'}),execute:async()=>({status:200,body:{}}),business:{transfers,execute:async()=>({kind:'json',status:200,body:{csrfToken:'fixture'}})}});
 await build({configFile:false,publicDir:false,logLevel:'silent',build:{outDir:root,emptyOutDir:false,lib:{entry:'tests/fixtures/direct-download/range-probe.ts',formats:['es'],fileName:()=> 'probe.js'}}});
 const server=createServer(async(req,res)=>{try{
  const path=req.url!,json=(value:unknown,status=200)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(value));};
  if(path==='/'){res.setHeader('Content-Type','text/html');res.end('<!doctype html><button id="save">Save</button><script type="module" src="/probe.js"></script>');return;}
  if(path==='/probe.js'){res.setHeader('Content-Type','text/javascript');res.end(await readFile(join(root,'probe.js')));return;}
  if(path==='/tools/direct-download/1/worker.js'||path==='/tools/direct-download/1/bridge.html'){for(const [k,v] of Object.entries(paintAssetHeaders(path)??{}))res.setHeader(k,v);res.setHeader('Content-Type',path.endsWith('.js')?'text/javascript':'text/html');res.end(await readFile('public'+path));return;}
  if(path==='/api/direct/capabilities'){json(manager.capabilities());return;}
  const chunks:Buffer[]=[];for await(const chunk of req)chunks.push(chunk);const body=chunks.length?JSON.parse(Buffer.concat(chunks).toString()):{};
  if(path==='/api/direct/peers'){json(await manager.create(principal,body.offer,{version:body.version,maxFrameBytes:body.maxFrameBytes}),201);return;}
  const id=path.split('/')[4];if(path.endsWith('/signal')){json(await manager.signal(principal,id,body));return;}if(req.method==='DELETE'){manager.remove(principal,id);res.writeHead(204);res.end();return;}
  res.writeHead(404);res.end();
 }catch(error){res.writeHead(500);res.end(String(error));}});await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 const browser=await engine.launch(name==='Chrome'?{channel:'chrome',headless:true}:{headless:true}),context=await browser.newContext({acceptDownloads:true});
 try{const page=await context.newPage(),errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));await page.goto(`http://127.0.0.1:${(server.address() as {port:number}).port}/`);await expect.poll(()=>page.evaluate(()=>(window as any).rangeProbe.ready),{timeout:15000}).toBe(true);expect(await page.evaluate(()=>(window as any).rangeProbe.ranges)).toBe(true);
  let pending=page.waitForEvent('download');await page.click('#save');const interrupted=await pending.catch(async error=>{console.error('range probe',await page.evaluate(()=>(window as any).rangeProbe),indices,errors);throw error;});await expect.poll(()=>page.evaluate(()=>(window as any).rangeProbe.status),{timeout:15000}).toBe('failed');expect(await interrupted.failure()).not.toBeNull();expect(indices).toContain(32);
  fail=false;await page.evaluate(()=>(window as any).reconnect());indices.length=0;pending=page.waitForEvent('download');await page.click('#save');const resumed=await pending.catch(async error=>{console.error('retry probe',await page.evaluate(()=>(window as any).rangeProbe),indices,errors);throw error;}),path=await resumed.path();expect(await resumed.failure()).toBeNull();expect(createHash('sha256').update(await readFile(path!)).digest('hex')).toBe(hash);await expect.poll(()=>page.evaluate(()=>(window as any).rangeProbe.status)).toBe('complete');expect(indices).toEqual([32,48,64,80,96,112,128]);expect(errors).toEqual([]);
  console.info(JSON.stringify({browser:name,...await page.evaluate(()=>(window as any).rangeProbe),networkRangesAfterRetry:indices.length,verifiedSha256:hash}));
 }finally{await context.close();await browser.close();await manager.close();transfers.close();await new Promise<void>(resolve=>server.close(()=>resolve()));await rm(root,{recursive:true,force:true});}
},60000);
