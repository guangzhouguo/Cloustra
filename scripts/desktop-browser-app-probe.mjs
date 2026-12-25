import assert from 'node:assert/strict';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import {connect} from 'node:net';
import {once} from 'node:events';
import {randomUUID,createHash} from 'node:crypto';
import {build} from 'esbuild';
import {DirectTransfers} from '../src/server/direct-transfers.ts';
import {downloadTransferRoutes} from '../src/server/download-transfer-routes.ts';
import {DirectManager} from '../src/server/direct-manager.ts';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createRequire} from 'node:module';
import {createInterface} from 'node:readline';
import {mkdir,mkdtemp,writeFile,readFile,rm,readdir} from 'node:fs/promises';
import express from 'express';
import {Store} from '../src/server/store.ts';
import {CodexImages} from '../src/server/codex-images.ts';
import {UploadTransfers,uploadTransferRoutes} from '../src/server/upload-transfers.ts';
import {WebSocketServer} from 'ws';
import {NativeNetworkGateway} from '../src/server/native-browser/network-gateway.ts';
import {BrowserNetworkPolicy} from '../src/server/browser/network.ts';

const root=process.cwd(),dir=root+'/.local/desktop-browser-app-probe';await mkdir(dir,{recursive:true});
const profile=await mkdtemp(join(tmpdir(),'cloustra-browser-probe-')),download=profile+'/test-download.txt';
const hostDownloads=profile+'/host-downloads',store=new Store(profile+'/host.sqlite'),uploads=new UploadTransfers({dataDir:profile,downloadsDirectory:hostDownloads,store,codexImages:new CodexImages({dataDir:profile,store})});
const uploadApp=express();uploadApp.use('/api/upload-transfers',uploadTransferRoutes(uploads,()=> 'fixture'));
const originals=process.argv.includes('--home-downloads')?Buffer.alloc(119609017,37):undefined;
const originalTransfers=originals?new DirectTransfers({dataDir:profile,resolveFile:async()=>({bytes:originals,size:originals.length,name:'original.zip',mime:'application/zip'}),finalize:async()=>({status:200,body:{}}),lookupReceipt:async()=>undefined}):undefined;
if(originalTransfers){
 await build({entryPoints:['tests/fixtures/direct-download/home-original.tsx'],bundle:true,format:'esm',outfile:profile+'/original-probe.js',define:{'process.env.NODE_ENV':'"production"'},logLevel:'silent'});
 uploadApp.use('/tools',express.static('public/tools'));
 uploadApp.get('/original-probe.js',async(_req,res)=>res.type('js').send(await readFile(profile+'/original-probe.js')));
 uploadApp.get('/',(_req,res)=>res.type('html').send('<title>Host original download</title><div id="root"></div><script type="module" src="/original-probe.js"></script>'));
 uploadApp.use('/api/download-transfers',downloadTransferRoutes(originalTransfers,()=>({accessMode:'local',csrfToken:'fixture-token',principal:{computerId:'test',sessionId:'test',origin:'local',preview:false},signal:new AbortController().signal,assertAuthorized(){}})));
}
const seen=[],connections=new Set(),peerIds=[];let binaryPost,manager,principal;let cloudConnections=0,carrierOnline=true,posted=0;
const media=await readFile('tests/fixtures/daily-chrome/synthetic-av.mp4');
const source=createServer(async(req,res)=>{
 const url=new URL(req.url,'http://app.test');seen.push(url.pathname);
 if(originals&&(url.pathname.startsWith('/api/download-transfers')||url.pathname.startsWith('/tools/')||url.pathname==='/original-probe.js'||url.pathname==='/'&&req.headers.host?.startsWith('127.0.0.1:')))return uploadApp(req,res);
 if(url.pathname.startsWith('/api/upload-transfers'))return uploadApp(req,res);
 if(url.pathname.startsWith('/api/')){
  const json=value=>{res.setHeader('content-type','application/json');res.end(JSON.stringify(value));};
  try{
   if(url.pathname==='/api/bootstrap')return json({csrfToken:'fixture-token'});
   if(url.pathname==='/api/direct/capabilities')return json(manager.capabilities());
   const chunks=[];for await(const chunk of req)chunks.push(chunk);const body=chunks.length?JSON.parse(Buffer.concat(chunks).toString()):{};
   if(url.pathname==='/api/direct/peers'){const peer=await manager.create(principal,body.offer,{version:body.version,maxFrameBytes:body.maxFrameBytes});peerIds.push(peer.peerId);return json(peer);}
   const id=url.pathname.split('/')[4];if(url.pathname.endsWith('/signal'))return json(await manager.signal(principal,id,body));
   if(req.method==='DELETE'){manager.remove(principal,id);res.writeHead(204);return res.end();}
   throw Error('Unknown fixture API');
  }catch(error){res.writeHead(500);return json({error:error.message});}
 }
 if(url.pathname==='/redirect'){res.writeHead(302,{location:'http://second.test/b'});return res.end();}
 if(url.pathname==='/large')return res.end(Buffer.alloc(3*1024*1024,87));
 const html=body=>{res.setHeader('content-type','text/html; charset=utf-8');res.end(body);};
 if(url.pathname==='/b')return html('<title>Page B</title><h1>Page B</h1>');
 if(url.pathname==='/search')return html('<title>Search</title><h1>'+url.search.replaceAll('&','&amp;').replaceAll('<','&lt;')+'</h1>');
 if(url.pathname==='/cached'){res.setHeader('cache-control','private, max-age=3600');return res.end('cached');}
 if(url.pathname==='/download'){res.setHeader('content-disposition','attachment; filename="test-download.txt"');res.setHeader('content-type','application/octet-stream');return res.end('original download bytes');}
 if(url.pathname==='/post'){const parts=[];for await(const p of req)parts.push(p);binaryPost=Buffer.concat(parts);return html('<title>POST popup</title><h1>Submitted</h1>');}
 if(url.pathname==='/post-once'){for await(const _part of req){}posted++;return res.destroy();}
 if(url.pathname==='/post-download'){const bytes=[];for await(const part of req)bytes.push(part);binaryPost=Buffer.concat(bytes);res.setHeader('content-disposition','attachment; filename="post.bin"');return res.end(binaryPost);}
 if(url.pathname==='/video.mp4'){res.setHeader('content-type','video/mp4');res.setHeader('accept-ranges','bytes');const m=/^bytes=(\d+)-(\d*)$/.exec(req.headers.range??'');if(m){const start=+m[1],end=Math.min(m[2]?+m[2]:media.length-1,media.length-1);res.writeHead(206,{'content-range':`bytes ${start}-${end}/${media.length}`,'content-length':end-start+1});return res.end(media.subarray(start,end+1));}return res.end(media);}
 if(url.pathname==='/document.pdf'){const content='BT /F1 24 Tf 40 150 Td (Native PDF document) Tj ET';const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',`<< /Length ${content.length} >>\nstream\n${content}\nendstream`];let pdf='%PDF-1.4\n',offsets=[0];objects.forEach((o,i)=>{offsets.push(Buffer.byteLength(pdf));pdf+=`${i+1} 0 obj\n${o}\nendobj\n`;});const offset=Buffer.byteLength(pdf);pdf+='xref\n0 6\n0000000000 65535 f \n'+offsets.slice(1).map(o=>String(o).padStart(10,'0')+' 00000 n \n').join('')+`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF`;res.setHeader('content-type','application/pdf');return res.end(pdf);}
 html(`<title>Original page</title><style>body{font:20px system-ui;padding:40px;background:#eef5ef;color:#17362c}button,input{font:inherit;padding:10px}video{display:block;width:420px;margin-top:20px}a{display:inline-block;margin:20px}</style><h1>Original page · 原生网页</h1><form action="/search?old=1"><input name="q"><input type="hidden" name="tag" value="a"><input type="hidden" name="tag" value="b"><button>Search</button></form><a href="/b" id="next">Next page</a><a href="/b" target="_blank" id="popup">New tab</a><a href="/download" id="download">Download</a><a href="/document.pdf" id="pdf">PDF</a><form id="post" action="/post" method="post" target="_blank"><input name="message" value="中文 + &"><button>POST popup</button></form><video controls muted loop src="/video.mp4"></video><script>window.counter=0;function tick(){counter++;requestAnimationFrame(tick)}tick();</script>`);
});
source.on('connection',s=>{connections.add(s);s.on('close',()=>connections.delete(s));});source.listen(0,'127.0.0.1');await once(source,'listening');
const sourcePort=source.address().port;
const policy=new BrowserNetworkPolicy(['http://app.test','http://second.test'],{lookup:async()=>[{address:'127.0.0.1',family:4}]});
let active=true;
const gateway=new NativeNetworkGateway({policy:{validate:policy.validate.bind(policy),connect:async()=>{const socket=connect(sourcePort,'127.0.0.1');await once(socket,'connect');return socket;}},authorized:()=>active});
const relay=createServer(),wss=new WebSocketServer({server:relay,maxPayload:16384,perMessageDeflate:false});wss.on('connection',ws=>{cloudConnections++;if(carrierOnline)gateway.attach(ws,'fixture');else ws.terminate();});relay.listen(0,'127.0.0.1');await once(relay,'listening');
principal={computerId:randomUUID(),sessionId:randomUUID(),origin:`http://127.0.0.1:${sourcePort}`,preview:false};
manager=new DirectManager({config:{enabled:true,stunServers:[]},authorize:()=>active?{csrfToken:'fixture-token'}:null,execute:async()=>({status:200,body:{}}),business:{execute:async()=>({kind:'json',status:200,body:{ok:true}}),nativeNetwork:(wire,context)=>{context.assertAuthorized();gateway.attach(wire,'fixture');}}});
const config=profile+'/fixture.json';await writeFile(config,JSON.stringify({profile,download,home:`http://127.0.0.1:${sourcePort}/`,carrier:`ws://127.0.0.1:${relay.address().port}`}),{mode:0o600});
const require=createRequire(import.meta.url),env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
const child=spawn(require('../native/desktop/node_modules/electron'),['native/desktop/test/app-driver.mjs',config],{stdio:['pipe','pipe','pipe'],env});
let errors='',seq=0,readyResolve;const ready=new Promise(r=>readyResolve=r),pending=new Map();child.stderr.on('data',v=>errors=(errors+v).slice(-5000));child.on('exit',(code,signal)=>{errors+=`\nElectron exit: ${code}, signal: ${signal}`;});
createInterface({input:child.stdout}).on('line',line=>{try{const m=JSON.parse(line);if(m.ready)readyResolve();const p=pending.get(m.id);if(p){clearTimeout(p.timer);pending.delete(m.id);m.error?p.reject(Error(m.error)):p.resolve(m.value);}}catch{}});
const call=(op,rest={})=>new Promise((resolve,reject)=>{const id=++seq,timer=setTimeout(()=>reject(Error(op+' '+String(rest.script??rest.action?.type??'').slice(0,120)+' timeout '+errors)),20000);pending.set(id,{resolve,reject,timer});child.stdin.write(JSON.stringify({id,op,...rest})+'\n');});
const evaluate=(script,tab)=>call('evaluate',{script,tab}),action=(type,rest={})=>call('action',{action:{type,...rest}});
async function until(check){const end=Date.now()+15000;while(Date.now()<end){if(await check().catch(()=>false))return;await new Promise(r=>setTimeout(r,50));}const details=await evaluate("JSON.stringify({url:location.href,visibility:document.visibilityState,video:(()=>{const v=document.querySelector('video');return v&&{time:v.currentTime,paused:v.paused,ready:v.readyState,network:v.networkState,error:v.error?.message};})()})").catch(()=> 'unavailable');throw Error('Condition timed out: '+check+'\n'+details+'\n'+errors);}
const passed=[];const note=value=>{passed.push(value);console.log(value);};
try{
 await Promise.race([ready,new Promise((_,reject)=>setTimeout(()=>reject(Error('Startup '+errors)),15000).unref())]);
 await action('navigate',{value:'http://app.test/'});await until(()=>evaluate("document.title==='Original page'"));
 if(originals){
  await action('home');
  await until(()=>evaluate("document.querySelector('button')?.textContent==='下载原文件'"));await call('select-local-save');
  await evaluate("document.querySelector('button').click()");
  try{await until(()=>evaluate("window.originalDownloadTasks()[0]?.state==='complete'"));}
  catch(error){error.message+='\nDownload state: '+JSON.stringify(await evaluate('window.originalDownloadTasks()'))+'\nRequests: '+JSON.stringify(seen.slice(-10));throw error;}
  await until(async()=>{const rows=await readdir(profile+'/downloads');for(const name of rows.filter(n=>n.endsWith('.json'))){const row=JSON.parse(await readFile(profile+'/downloads/'+name,'utf8'));if(row.name==='original.zip'&&row.phase==='saved')return true;}return false;});
  const received=await readFile(download);assert.equal(received.length,119609017);assert.equal(createHash('sha256').update(received).digest('hex'),createHash('sha256').update(originals).digest('hex'));
  assert.ok(!seen.some(path=>path.startsWith('/api/upload-transfers')));note('actual Download original button streams 114 MiB to the client through the home session without cancellation or upload');
 }else if(process.argv.includes('--parallel-direct')){
  const before=peerIds.length;carrierOnline=false;for(const socket of wss.clients)socket.terminate();
  assert.deepEqual(await call('parallel-direct'),{first:3*1024*1024,second:3*1024*1024});
  assert.ok(peerIds.length>=before+2);
  note('two independent WebRTC contexts carry data with cloud unavailable; closing one preserves the other signal handler and carrier');
 }else if(process.argv.includes('--downloads')){
  await evaluate("document.querySelector('#download').click()");
  const saved=async name=>(await readdir(hostDownloads).catch(()=>[])).find(p=>p.endsWith('-'+name));
  await until(async()=>!!await saved('test-download.txt'));assert.equal(await readFile(hostDownloads+'/'+await saved('test-download.txt'),'utf8'),'original download bytes');note('native download saves original bytes on Mac without a local save dialog');
  await evaluate("const a=document.createElement('a');a.href=URL.createObjectURL(new Blob(['client-generated-original']));a.download='generated.txt';a.click()");
  await until(async()=>!!await saved('generated.txt'));assert.equal(await readFile(hostDownloads+'/'+await saved('generated.txt'),'utf8'),'client-generated-original');note('Blob download saves exact client-generated bytes on Mac');
  await evaluate("const f=document.querySelector('#post');f.action='/post-download';f.requestSubmit()");await until(async()=>!!await saved('post.bin'));assert.equal(new URLSearchParams(binaryPost.toString()).get('message'),'中文 + &');assert.deepEqual(await readFile(hostDownloads+'/'+await saved('post.bin')),binaryPost);note('authenticated browser POST download keeps its original response');
  await action('navigate',{value:'http://app.test/document.pdf'});await until(async()=>(await call('frames')).some(frame=>frame.url.startsWith('chrome-extension:')));
  await call('pdf-download');await until(async()=>!!await saved('document.pdf'));assert.ok((await readFile(hostDownloads+'/'+await saved('document.pdf'),'utf8')).startsWith('%PDF-1.4'));note('built-in PDF download button saves PDF on Mac');
 }else if(process.argv.includes('--recovery')){
  await action('route',{value:'direct'});await until(async()=>/已连接/.test(await call('status')));const beforePeers=peerIds.length,beforeCloud=cloudConnections;
  assert.ok(beforePeers>0);for(const id of peerIds)manager.remove(principal,id);
  await until(()=>Promise.resolve(peerIds.length>beforePeers));await until(async()=>/已连接/.test(await call('status')));
  assert.equal(await evaluate("fetch('/large?direct-recovered').then(r=>r.arrayBuffer()).then(b=>b.byteLength)"),3*1024*1024);
  assert.equal(cloudConnections,beforeCloud);note('direct reconnects after peer loss and serves new requests without cloud fallback');
  await action('route',{value:'cloud'});await until(async()=>/已连接/.test(await call('status')));
  await evaluate("fetch('http://blocked.test/').catch(()=>false)");assert.match(await call('status'),/已连接/);note('one failed website does not mark the Mac disconnected');
  await evaluate("fetch('/post-once',{method:'POST',body:'do this once'}).catch(()=>false)");assert.equal(posted,1);
  for(let cycle=0;cycle<3;cycle++){
   carrierOnline=false;for(const ws of wss.clients)ws.terminate();
   await until(async()=>!/已连接/.test(await call('status')));
   // The trusted Butler page continues working while the website carrier is down.
   const site=(await call('tabs')).find(t=>t.active).id;await action('home');assert.equal(await evaluate("fetch('/api/bootstrap').then(r=>r.ok)"),true);await action('select',{id:site});
   await evaluate("window.recovered=0;fetch('/large?after-outage').then(r=>r.arrayBuffer()).then(b=>window.recovered=b.byteLength);void 0");
   await new Promise(r=>setTimeout(r,650));carrierOnline=true;
   await until(()=>evaluate('window.recovered===3145728'));await until(async()=>/已连接/.test(await call('status')));
  }
  assert.equal(posted,1);note('three cloud outages recover queued new requests while Butler remains reachable; POST is not replayed');
  await call('wake');await until(async()=>/已连接/.test(await call('status')));assert.equal(await evaluate("fetch('/large?after-wake').then(r=>r.arrayBuffer()).then(b=>b.byteLength)"),3*1024*1024);note('wake reconnects the carrier and keeps the loaded page');
  active=false;gateway.closeInvalid();await until(async()=>!/已连接/.test(await call('status')));const before=seen.length;
  await evaluate("const a=new AbortController();setTimeout(()=>a.abort(),300);fetch('/revoked',{signal:a.signal}).catch(()=>false)");assert.equal(seen.length,before);note('revoked pairing remains blocked during automatic retries');
 }else{
 const first=(await call('tabs')).find(t=>t.active).id;
 await evaluate("document.querySelector('[name=q]').value='中文 & +';document.querySelector('form').requestSubmit()");await until(()=>evaluate("document.title==='Search'"));
 const search=new URL(await evaluate('location.href'));assert.equal(search.searchParams.get('q'),'中文 & +');assert.deepEqual(search.searchParams.getAll('tag'),['a','b']);assert.equal(search.searchParams.has('old'),false);note('native search submission through desktop cloud carrier');
 await action('back');await until(()=>evaluate("document.title==='Original page'"));
 await evaluate('window.retained=42;document.querySelector("#popup").click()');await until(async()=>(await call('tabs')).length===3);await until(()=>evaluate("document.title==='Page B'"));
 await action('select',{id:first});assert.equal(await evaluate('window.retained'),42);note('native new tab and retained parent state');
 await evaluate('document.querySelector("#post").requestSubmit()');await until(()=>evaluate("document.title==='POST popup'"));assert.equal(new URLSearchParams(binaryPost.toString()).get('message'),'中文 + &');note('native POST target=_blank preserves body');
 await action('select',{id:first});assert.deepEqual(await evaluate('[typeof require,typeof process,typeof butlerBrowser]'),['undefined','undefined','undefined']);note('websites have no Node or shell bridge');
 await evaluate("localStorage.setItem('retained','yes')");await action('home');assert.equal(await evaluate("localStorage.getItem('retained')"),null);await action('select',{id:first});note('Butler and website storage are separated');
 await action('home');await evaluate("const f=document.createElement('iframe');f.src='http://second.test/home-frame';document.body.append(f);location.href='/redirect'");await until(()=>evaluate("document.title==='Page B'"));assert.equal((await call('tabs')).find(t=>t.active).home,false);assert.ok(!seen.includes('/home-frame'));await action('select',{id:first});note('Butler redirects and subframes cannot bypass website routing');
 const before=seen.length,cli=await promisify(execFile)(process.execPath,['native/desktop/cli.mjs','read',first],{env:{...process.env,BUTLER_BROWSER_PROFILE:profile}}),snapshot=JSON.parse(cli.stdout);assert.equal(snapshot.source,'untrusted-website');assert.ok(snapshot.text.includes('原生网页'));assert.equal(seen.length,before);note('read-only CLI data without another page request');
 await evaluate("fetch('/cached').then(()=>fetch('/cached')).then(()=>window.cached=true);void 0");await until(()=>evaluate('window.cached'));assert.equal(seen.filter(p=>p==='/cached').length,1);note('persistent session native HTTP cache');
 await evaluate("document.querySelector('video').play()");await until(()=>evaluate("document.querySelector('video').currentTime>0.3"));await evaluate("document.querySelector('video').pause();document.querySelector('video').currentTime=0.5");await until(()=>evaluate("!document.querySelector('video').seeking"));note('local MP4 playback, pause and seek');
 await evaluate("document.querySelector('#download').click()");await until(async()=>{const name=(await readdir(hostDownloads)).find(p=>p.endsWith('-test-download.txt'));return name&&(await readFile(hostDownloads+'/'+name,'utf8'))==='original download bytes';});note('native download preserves bytes on Mac');
 await call('screenshot',{path:dir+'/desktop.png'});
 await evaluate("document.querySelector('#pdf').click()");await until(async()=>(await call('frames')).some(frame=>frame.url==='chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/index.html'));note('native PDF viewer');
 await call('screenshot',{path:dir+'/pdf.png'});
 await action('back');await until(()=>evaluate("document.title==='Original page'"));await evaluate("fetch('/document.pdf').then(r=>r.blob()).then(b=>{window.open(URL.createObjectURL(b));return true;})");await until(async()=>(await call('frames')).some(frame=>frame.url==='chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/index.html'));assert.ok((await call('tabs')).find(t=>t.active).url.startsWith('blob:'));note('site-generated Blob PDF opens in native viewer');
 const count=await call('contents-count'),closing=(await call('tabs')).find(t=>t.active).id;await action('close',{id:closing});await until(async()=>await call('contents-count')===count-1);note('closing a tab destroys its page process contents');
 await action('route',{value:'direct'});await until(async()=>/已连接/.test(await call('status')));const priorCloud=cloudConnections;
 await action('navigate',{value:'http://second.test/'});await until(()=>evaluate("document.title==='Original page' && location.host==='second.test'"));
 const payload=await evaluate("fetch('/large').then(r=>r.arrayBuffer()).then(b=>({length:b.byteLength,valid:new Uint8Array(b).every(x=>x===87)}))");assert.deepEqual(payload,{length:3*1024*1024,valid:true});assert.equal(cloudConnections,priorCloud);note('real WebRTC direct carries a page and 3 MiB without cloud data fallback');
 await evaluate("document.querySelector('video').play()");await until(()=>evaluate("document.querySelector('video').currentTime>0.3"));await evaluate("document.querySelector('video').pause()");note('local video playback over direct carrier');
 const peersBefore=peerIds.length;for(const id of peerIds)manager.remove(principal,id);
 await until(()=>Promise.resolve(peerIds.length>peersBefore));await until(async()=>/已连接/.test(await call('status')));
 assert.equal(await evaluate("fetch('/large?recovered=1').then(r=>r.arrayBuffer()).then(b=>b.byteLength)"),3*1024*1024);
 assert.equal(cloudConnections,priorCloud);note('direct reconnects automatically after peer loss without cloud fallback');
 active=false;manager.closeInvalid();gateway.closeInvalid();await action('navigate',{value:'http://app.test/revoked'});await new Promise(r=>setTimeout(r,500));assert.ok(!seen.includes('/revoked'));note('pairing revoke blocks new page requests');
 }
 await call('quit');await until(()=>Promise.resolve(child.exitCode===0));note('desktop closes cleanly');console.log(JSON.stringify({passed},null,2));
}finally{
 if(child.exitCode===null){const ended=once(child,'exit');child.kill('SIGTERM');const force=setTimeout(()=>child.kill('SIGKILL'),2000);await ended;clearTimeout(force);}
 await manager.close();gateway.close();for(const ws of wss.clients)ws.terminate();wss.close();await new Promise(r=>relay.close(r));for(const s of connections)s.destroy();await new Promise(r=>source.close(r));originalTransfers?.close();uploads.close();store.close();await rm(profile,{recursive:true,force:true});
}
