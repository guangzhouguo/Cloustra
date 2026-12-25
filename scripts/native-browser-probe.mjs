// Controlled local qualification. The proxy is internal test plumbing, not a
// LAN connection mode. Website hostnames deliberately cannot resolve directly.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createServer as createSecureServer} from 'node:https';
import {createSocket} from 'node:dgram';
import {X509Certificate,randomUUID} from 'node:crypto';
import {spawn,execFileSync} from 'node:child_process';
import {createInterface} from 'node:readline';
import {mkdir,readFile,writeFile,rm,chmod} from 'node:fs/promises';
import {WebSocketServer} from 'ws';
import {BrowserNetworkPolicy,createBrowserProxy} from '../src/server/browser/network.ts';

const directory='.local/native-browser-probe';await mkdir(directory,{recursive:true,mode:0o700});
const mp4=await readFile('tests/fixtures/daily-chrome/synthetic-av.mp4');
const seen=[];let origin,second,secureOrigin,secureSecond,progressiveResponse;
// Ephemeral test certificate, pinned only by the probe. Never installed into
// the user's trust store and never accepted by the production engine.
execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=native-a.test','-addext','subjectAltName=DNS:native-a.test,DNS:native-b.test','-keyout',directory+'/key.pem','-out',directory+'/cert.pem'],{stdio:'ignore'});
await chmod(directory+'/key.pem',0o600);
const certificate=await readFile(directory+'/cert.pem'),key=await readFile(directory+'/key.pem');
await mkdir(directory+'/hls',{recursive:true});
execFileSync(process.env.FFMPEG_PATH||'.local/browser-lab-test-tools/imageio_ffmpeg/binaries/ffmpeg-macos-aarch64-v7.1',['-y','-loglevel','error','-i','tests/fixtures/daily-chrome/synthetic-av.mp4','-c','copy','-hls_time','1','-hls_list_size','0','-hls_segment_filename',directory+'/hls/segment%03d.ts',directory+'/hls/main.m3u8']);
const udp=createSocket('udp4');let udpPackets=0;udp.on('message',()=>udpPackets++);
await new Promise(r=>udp.bind(0,'127.0.0.1',r));
function pdf(){
 const stream='BT /F1 16 Tf 20 100 Td (Native PDF page) Tj ET\n';
 const bodies=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}endstream`];
 let data='%PDF-1.4\n',offsets=[0];for(const [i,body]of bodies.entries()){offsets.push(Buffer.byteLength(data));data+=`${i+1} 0 obj\n${body}\nendobj\n`;}
 const xref=Buffer.byteLength(data);data+=`xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;return Buffer.from(data);
}
const handler=(req,res)=>{void(async()=>{
 const url=new URL(req.url,origin);seen.push({host:req.headers.host,path:url.pathname,query:url.search,method:req.method,range:req.headers.range});
 const send=(body,type='text/html; charset=utf-8')=>{res.writeHead(200,{'content-type':type,'cache-control':'no-store'});res.end(body);};
 if(url.pathname==='/progressive'){
  res.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store'});
  res.write('<!doctype html><title>Progressive document</title><button id="early" onclick="this.textContent=\'responded\'">Ready before EOF</button>'+(' '.repeat(4096)));
  progressiveResponse=res;return;
 }
 if(url.pathname==='/cached-data'){res.writeHead(200,{'content-type':'text/plain','cache-control':'private, max-age=3600'});res.end('cached fixture');return;}
 if(['/history/a','/history/b'].includes(url.pathname)){
  const name=url.pathname.endsWith('/a')?'A':'B';
  res.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'private, max-age=3600'});
  res.end(`<!doctype html><title>History ${name}</title><h1>Document ${name}</h1><a href="/history/${name==='A'?'b':'a'}">Next document</a>`);return;
 }
 if(url.pathname==='/search')return send('<!doctype html><title>Search results</title><h1>Results</h1><output>'+url.search.replaceAll('&','&amp;').replaceAll('<','&lt;')+'</output>');
 if(url.pathname==='/child')return send('<!doctype html><h1>Cross origin child</h1>');
 if(url.pathname==='/cookie')return send(JSON.stringify({cookie:req.headers.cookie||''}),'application/json');
 if(url.pathname==='/post'){const chunks=[];for await(const chunk of req)chunks.push(chunk);return send(Buffer.concat(chunks),'application/octet-stream');}
 if(url.pathname==='/paper.pdf')return send(pdf(),'application/pdf');
 if(url.pathname==='/worker.js')return send("self.addEventListener('install',()=>self.skipWaiting());self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));self.addEventListener('message',e=>e.waitUntil(fetch('/worker-data').then(r=>r.text()).then(text=>e.source.postMessage(text))));",'text/javascript');
 if(url.pathname==='/worker-data')return send('worker used proxy','text/plain');
 if(/^\/hls\/(main\.m3u8|segment\d+\.ts)$/.test(url.pathname))return send(await readFile(directory+url.pathname),url.pathname.endsWith('.m3u8')?'application/vnd.apple.mpegurl':'video/mp2t');
 if(url.pathname==='/media.mp4'){
  const range=/^bytes=(\d+)-(\d*)$/.exec(req.headers.range||'');if(range){const start=+range[1],end=Math.min(range[2]?+range[2]:mp4.length-1,mp4.length-1);res.writeHead(206,{'content-type':'video/mp4','accept-ranges':'bytes','content-range':`bytes ${start}-${end}/${mp4.length}`,'content-length':end-start+1});res.end(mp4.subarray(start,end+1));return;}
  res.writeHead(200,{'content-type':'video/mp4','accept-ranges':'bytes','content-length':mp4.length});res.end(mp4);return;
 }
 res.setHeader('set-cookie','native_session=kept; SameSite=Lax; Path=/');
 return send(`<!doctype html><title>Original native page</title><h1>Native fixture</h1><a href="/paper.pdf">Read paper</a><form action="/search?old=1"><input name="q" required><input name="tag" value="a"><input name="tag" value="b"><button>Search</button></form><iframe src="${req.socket.encrypted?secureSecond:second}/child"></iframe><video style="width:320px;height:180px" controls playsinline muted loop preload="auto" src="/media.mp4"></video><button id="play" onclick="document.querySelector('video').play()">Play test video</button><script>window.animationFrames=0;function tick(){animationFrames++;requestAnimationFrame(tick)}tick();const ws=new WebSocket(location.origin.replace('http','ws')+'/echo');ws.onopen=()=>ws.send('native echo');ws.onmessage=e=>window.echo=e.data;</script>`);
 })().catch(()=>{res.writeHead(500);res.end();});};
const server=createServer(handler),secureServer=createSecureServer({key,cert:certificate},handler);
const sockets=new WebSocketServer({server});sockets.on('connection',ws=>ws.on('message',data=>ws.send(data.toString())));
const secureSockets=new WebSocketServer({server:secureServer});secureSockets.on('connection',ws=>ws.on('message',data=>ws.send(data.toString())));
await new Promise(r=>server.listen(0,'127.0.0.1',r));const port=server.address().port;
await new Promise(r=>secureServer.listen(0,'127.0.0.1',r));const securePort=secureServer.address().port;
origin=`http://native-a.test:${port}`;second=`http://native-b.test:${port}`;
secureOrigin=`https://native-a.test:${securePort}`;secureSecond=`https://native-b.test:${securePort}`;
const invalidTLS=`https://native-c.test:${securePort}`;
const policy=new BrowserNetworkPolicy([origin,second,origin.replace('http:','https:'),second.replace('http:','https:'),secureOrigin,secureSecond,invalidTLS],{lookup:async host=>{assert.ok(['native-a.test','native-b.test','native-c.test'].includes(host));return [{address:'127.0.0.1',family:4}];}});
const proxy=await createBrowserProxy(policy);const endpoint=new URL(proxy.server),config=directory+'/proxy.json';
const fixtureProfileID=randomUUID(),fixtureHomeProfileID=randomUUID();
const profileManifest=directory+'/fixture-profiles-'+fixtureProfileID+'.json';
await writeFile(profileManifest,JSON.stringify([fixtureProfileID,fixtureHomeProfileID]));
await writeFile(config,JSON.stringify({host:endpoint.hostname,port:+endpoint.port,username:proxy.username,password:proxy.password,fixtureProfileID,fixtureHomeProfileID,homeURL:origin+'/history/a',fixtureCertificate:new X509Certificate(certificate).raw.toString('base64')}),{mode:0o600});
const child=spawn('.local/native-browser-build/debug/BrowserProbe',[config],{stdio:['pipe','pipe','pipe']});
const pending=new Map();let next=0,readyResolve;const ready=new Promise(r=>readyResolve=r);let errors='';child.stderr.on('data',data=>{errors=(errors+data).slice(-8000);});
createInterface({input:child.stdout}).on('line',line=>{try{const msg=JSON.parse(line);if(msg.ready)readyResolve();const p=pending.get(msg.id);if(p){pending.delete(msg.id);clearTimeout(p.timer);msg.error?p.reject(Error(msg.error)):p.resolve(msg.value??msg.ok);}}catch{}});
function call(op,extra={}){return new Promise((resolve,reject)=>{const id=++next,timer=setTimeout(()=>{pending.delete(id);reject(Error('Native probe timed out: '+op));},20000);pending.set(id,{resolve,reject,timer});child.stdin.write(JSON.stringify({id,op,...extra})+'\n');});}
const evaluate=script=>call('evaluate',{script});
async function until(script){const deadline=Date.now()+15000;do{if(await evaluate(script).catch(()=>false))return;await new Promise(r=>setTimeout(r,100));}while(Date.now()<deadline);throw Error('Native condition failed: '+script);}
const results=[],failures=[],measurements={};
async function checkMediaPlayback(label){
 const initial=await evaluate("document.querySelector('video').currentTime");
 await evaluate("document.querySelector('video').play().then(()=>window.playState='playing').catch(e=>window.playState=e.name);void 0");
 await until("window.playState");assert.equal(await evaluate('playState'),'playing');
 await until(`document.querySelector('video').currentTime>${initial+0.25}`);
 await evaluate("document.querySelector('video').pause()");
 const paused=await evaluate("document.querySelector('video').currentTime");
 await new Promise(r=>setTimeout(r,300));
 assert.ok(Math.abs(await evaluate("document.querySelector('video').currentTime")-paused)<0.05);
 const target=await evaluate("Math.min(document.querySelector('video').duration*0.6,1)");
 assert.ok(target>0);
 await evaluate(`window.seekDone=false;const v=document.querySelector('video');v.addEventListener('seeked',()=>window.seekDone=true,{once:true});v.currentTime=${target};void 0`);
 await until('window.seekDone');assert.ok(Math.abs(await evaluate("document.querySelector('video').currentTime")-target)<0.15);
 results.push(`native ${label} playback clock, pause and seek (test-driver activation; no audio acceptance)`);
}
try{
 await Promise.race([ready,new Promise((_,reject)=>setTimeout(()=>reject(Error('Native probe startup failed')),15000).unref())]);
 const initialTab=await call('tab-current');
 await call('open',{url:origin+'/history/a'});await until("document.title==='History A'");
 await evaluate("window.retainedMarker='kept'");
 const otherTab=await call('tab-new',{url:origin+'/history/b'});await until("document.title==='History B'");
 const beforeSwitch=seen.length;await call('tab-select',{tab:initialTab});
 assert.equal(await evaluate('window.retainedMarker'),'kept');assert.equal((await call('status')).url,origin+'/history/a');
 await call('tab-select',{tab:otherTab});assert.equal((await call('status')).title,'History B');assert.equal(seen.length,beforeSwitch);
 await call('tab-close',{tab:otherTab});assert.equal(await call('tab-current'),initialTab);
 results.push('retained native tabs switch without reloading and preserve page state');
 const progressiveStart=performance.now();await call('open',{url:origin+'/progressive'});
 await until("document.title==='Progressive document' && !!document.querySelector('#early')");
 assert.ok(progressiveResponse&&!progressiveResponse.writableEnded);assert.equal((await call('status')).loading,true);
 await evaluate("document.querySelector('#early').click()");assert.equal(await evaluate("document.querySelector('#early').textContent"),'responded');
 measurements.progressiveFirstInteractionMs=Math.round(performance.now()-progressiveStart);
 progressiveResponse.end('<p id="late">Final chunk</p>');await until("!!document.querySelector('#late') && document.readyState==='complete'");
 results.push('incremental HTML becomes interactive before response EOF');
 await call('open',{url:origin+'/'});await until("document.title==='Original native page' && document.querySelectorAll('iframe').length===1");
 assert.equal((await call('status')).url,origin+'/');results.push('original URL through authenticated proxy');
 await until('window.echo==="native echo"');results.push('native WebSocket');
 await until("document.readyState==='complete'");
 const requestsBeforeRead=seen.length,snapshot=await call('read');
 assert.equal(snapshot.url,origin+'/');assert.match(snapshot.text,/Native fixture/);assert.ok(snapshot.links.some(l=>l.url===origin+'/paper.pdf'));assert.equal(seen.length,requestsBeforeRead);results.push('read-only page snapshot reuses existing document');
 await evaluate("fetch('/cookie').then(r=>r.json()).then(v=>window.cookieResult=v.cookie);fetch('/post',{method:'POST',body:new Uint8Array([0,1,255,10])}).then(r=>r.arrayBuffer()).then(b=>window.postResult=Array.from(new Uint8Array(b)));void 0");
 await until('window.cookieResult && window.postResult');assert.match(await evaluate('cookieResult'),/native_session=kept/);assert.deepEqual(await evaluate('postResult'),[0,1,255,10]);results.push('native cookies and binary POST');
 await until("document.querySelector('video').readyState>=2");assert.ok(await evaluate("document.querySelector('video').videoWidth>0"));results.push('native MP4 decoded, range request forwarded');
 await evaluate("fetch('/cached-data').then(r=>r.text()).then(v=>window.cacheFirst=v);void 0");await until('window.cacheFirst');
 await evaluate("fetch('/cached-data').then(r=>r.text()).then(v=>window.cacheSecond=v);void 0");await until('window.cacheSecond');
 assert.equal(await evaluate('cacheSecond'),'cached fixture');assert.equal(seen.filter(r=>r.path==='/cached-data').length,1);results.push('native HTTP cache avoids a repeated upstream resource request');
 if(process.env.NATIVE_PROBE_LOCKED!=='1'){
  const count=seen.length,before=await evaluate('animationFrames');await new Promise(r=>setTimeout(r,500));assert.ok(await evaluate('animationFrames')>before);assert.equal(seen.length,count);results.push('local animation without network traffic');
  await checkMediaPlayback('MP4');
 }
 await evaluate("document.querySelector('[name=q]').value='space 中文 & +';document.querySelector('form').requestSubmit()");await until("document.title==='Search results'");
 let dest=new URL((await call('status')).url);assert.equal(dest.pathname,'/search');assert.equal(dest.searchParams.get('q'),'space 中文 & +');assert.deepEqual(dest.searchParams.getAll('tag'),['a','b']);assert.equal(dest.searchParams.has('old'),false);results.push('native form query and duplicate fields');
 await call('back');await until("document.title==='Original native page'");await call('forward');await until("document.title==='Search results'");results.push('native history');
 await call('open',{url:origin+'/history/a'});await until("document.title==='History A'");
 await evaluate("document.querySelector('a').click()");await until("document.title==='History B'");
 const traversals=[];
 for(let i=0;i<20;i++){
  const name=i%2===0?'A':'B',op=i%2===0?'back':'forward',start=performance.now();await call(op);
  await until(`document.title==='History ${name}' && document.body.innerText.includes('Document ${name}')`);
  assert.equal((await call('status')).url,origin+'/history/'+name.toLowerCase());traversals.push(Math.round(performance.now()-start));
 }
 measurements.historyTraversalMs=traversals;measurements.historyDocumentRequests=seen.filter(r=>r.path.startsWith('/history/')).length;
 results.push('20 native history traversals keep URL, title and document consistent');
 await call('open',{url:origin+'/paper.pdf'});await until("document.contentType==='application/pdf'");assert.equal((await call('status')).url,origin+'/paper.pdf');results.push('native PDF document');
 await call('open',{url:secureOrigin+'/'});await until("document.title==='Original native page' && location.protocol==='https:'");
 await until('window.echo==="native echo"');results.push('HTTPS and secure WebSocket, original TLS inside CONNECT');
 await evaluate("navigator.serviceWorker.register('/worker.js').then(()=>navigator.serviceWorker.ready).then(()=>{navigator.serviceWorker.addEventListener('message',e=>window.workerResult=e.data);navigator.serviceWorker.ready.then(r=>r.active.postMessage('read'));}).catch(e=>window.workerResult='error: '+e.message);void 0");
 await until('window.workerResult');assert.equal(await evaluate('workerResult'),'worker used proxy');results.push('Service Worker fetch through proxy');
 await evaluate("document.querySelector('video').src='/hls/main.m3u8';document.querySelector('video').load()");
 await until("document.querySelector('video').readyState>=2 && document.querySelector('video').videoWidth>0");results.push('native HLS with relative segment URLs');
 if(process.env.NATIVE_PROBE_LOCKED!=='1')await checkMediaPlayback('HLS');
 await evaluate(`window.rtc=new RTCPeerConnection({iceServers:[{urls:'stun:127.0.0.1:${udp.address().port}'}]});rtc.createDataChannel('route-test');rtc.createOffer().then(o=>rtc.setLocalDescription(o));void 0`);
 await new Promise(r=>setTimeout(r,4000));const rtcState=await evaluate('rtc.iceGatheringState');await evaluate('rtc.close()');
 if(udpPackets)failures.push('WebRTC UDP bypassed the configured CONNECT proxy');
 await call('open',{url:invalidTLS+'/'});
 const tlsDeadline=Date.now()+15000;while(Date.now()<tlsDeadline&&!(await call('status')).error)await new Promise(r=>setTimeout(r,100));
 assert.match((await call('status')).error,/certificate|SSL|secure/i);assert.equal(seen.some(r=>r.host===new URL(invalidTLS).host),false);results.push('untrusted TLS rejected before sending HTTP');
 await call('open',{url:origin+'/'});await until("document.title==='Original native page'");await proxy.close();
 await evaluate("fetch('/offline?fresh='+Date.now(),{cache:'no-store'}).then(()=>window.offline='leaked').catch(()=>window.offline='blocked');void 0");await until('window.offline');assert.equal(await evaluate('offline'),'blocked');results.push('existing fixture HTTP fetch fails after proxy loss (not proof against DNS fallback)');
 // A non-resolvable fixture hostname alone cannot prove fail-closed: the
 // fallback might simply fail DNS. Try a destination directly reachable from
 // the client, after proving the fixture is alive via an independent request.
 const reachable=`http://127.0.0.1:${port}/direct-fallback-check`;
 assert.equal((await fetch(reachable)).status,200);const beforeDirect=seen.filter(r=>r.path==='/direct-fallback-check').length;
 await call('open',{url:reachable});const directDeadline=Date.now()+8000;
 while(Date.now()<directDeadline&&(await call('status')).loading)await new Promise(r=>setTimeout(r,100));
 const httpDirectLeak=seen.filter(r=>r.path==='/direct-fallback-check').length>beforeDirect;
 if(!httpDirectLeak&&(await call('status')).error)results.push('reachable HTTP destination also fails closed after proxy loss');
 else failures.push(httpDirectLeak?'Loopback HTTP bypassed the unavailable CONNECT proxy':'HTTP fallback containment was inconclusive');
 assert.ok(seen.some(r=>r.host===new URL(second).host&&r.path==='/child'));assert.ok(seen.some(r=>r.path==='/media.mp4'&&r.range));
 const report={engine:'system WKWebView',rewrite:false,screenStreaming:false,physicalPhone:false,passed:results,failures,measurements:{...measurements,directWebRtcUdpPackets:udpPackets,iceGatheringState:rtcState,httpDirectLeak},routeGate:failures.length?'FAILED':'UDP route not proven by absence alone',notYetVerified:[...(process.env.NATIVE_PROBE_LOCKED==='1'?['visible animation and media playback/pause/seek: Mac is locked']:[]),'real touch/media gesture and audible output','complete network route containment','cloud/direct carrier','actual iPhone/iPad']};
 await writeFile(directory+'/result.json',JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
 process.exitCode=2; // Qualification is incomplete even when ordinary page tests pass.
}catch(error){await writeFile(directory+'/failure.json',JSON.stringify({error:error.message,status:await call('status').catch(()=>null),seen,errors},null,2));throw error;}
finally{
 if(child.exitCode===null&&child.signalCode===null){
  const exited=new Promise(resolve=>child.once('exit',resolve));child.stdin.end();child.kill('SIGTERM');await exited;
 }
 let cleaned=true;
 for(const id of [fixtureProfileID,fixtureHomeProfileID]){
  try{const output=execFileSync('.local/native-browser-build/debug/BrowserProbe',['--cleanup-profile',id],{encoding:'utf8',timeout:15000});assert.equal(JSON.parse(output.trim()).removed,true);}
  catch{cleaned=false;console.error('Fixture profile cleanup failed; IDs retained in '+profileManifest);}
 }
 if(cleaned)await rm(profileManifest,{force:true});
 await proxy.close().catch(()=>{});policy.close();for(const ws of [...sockets.clients,...secureSockets.clients])ws.terminate();sockets.close();secureSockets.close();server.closeAllConnections();secureServer.closeAllConnections();await Promise.all([new Promise(r=>server.close(r)),new Promise(r=>secureServer.close(r))]);udp.close();await rm(config,{force:true});await rm(directory+'/key.pem',{force:true});
}
