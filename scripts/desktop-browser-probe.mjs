// Controlled source endpoints only. This never visits accounts or CAPTCHAs.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createSocket} from 'node:dgram';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {createRequire} from 'node:module';
import {mkdir,mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {BrowserNetworkPolicy,createBrowserProxy} from '../src/server/browser/network.ts';

const dir='.local/desktop-browser-probe';await mkdir(dir,{recursive:true,mode:0o700});
const media=await readFile('tests/fixtures/daily-chrome/synthetic-av.mp4');
const seen=[];let partial;
const server=createServer((req,res)=>{
 const url=new URL(req.url,'http://fixture');seen.push(url.pathname);
 const html=body=>{res.setHeader('content-type','text/html; charset=utf-8');res.end(body);};
 if(url.pathname==='/cached'){res.setHeader('cache-control','private, max-age=3600');return res.end('cache');}
 if(url.pathname==='/progressive'){res.setHeader('content-type','text/html');res.write('<title>Progressive</title><button onclick="this.textContent=\'OK\'">Early</button>'+(' '.repeat(4096)));partial=res;return;}
 if(url.pathname==='/video.mp4'){
  res.setHeader('content-type','video/mp4');res.setHeader('accept-ranges','bytes');
  const match=/^bytes=(\d+)-(\d*)$/.exec(req.headers.range||'');
  if(match){const start=+match[1],end=Math.min(match[2]?+match[2]:media.length-1,media.length-1);res.writeHead(206,{'content-range':`bytes ${start}-${end}/${media.length}`,'content-length':end-start+1});return res.end(media.subarray(start,end+1));}return res.end(media);
 }
 if(url.pathname==='/search')return html('<title>Results</title><h1>'+url.search.replaceAll('&','&amp;').replaceAll('<','&lt;')+'</h1>');
 if(url.pathname==='/b')return html('<title>Page B</title><h1>Page B</h1>');
 html('<title>Page A</title><h1>Page A</h1><form action="/search?old=1"><input name="q"><input name="tag" value="a"><input name="tag" value="b"><button>Search</button></form><a id="next" href="/b">Next</a><video controls muted loop preload="auto" src="/video.mp4"></video><script>window.framesSeen=0;function tick(){framesSeen++;requestAnimationFrame(tick)}tick();</script>');
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const port=server.address().port,origin=`http://native-a.test:${port}`,reachable=`http://127.0.0.1:${port}`;
const policy=new BrowserNetworkPolicy([origin,reachable],{lookup:async host=>{assert.equal(host,'native-a.test');return [{address:'127.0.0.1',family:4}];}});
const proxy=await createBrowserProxy(policy);
const udp=createSocket('udp4');let udpPackets=0;udp.on('message',()=>udpPackets++);await new Promise(r=>udp.bind(0,'127.0.0.1',r));
const profile=await mkdtemp(process.cwd()+'/'+dir+'/profile-');
const config=dir+'/config.json';await writeFile(config,JSON.stringify({proxy,profile}),{mode:0o600});
const require=createRequire(import.meta.url),electron=require('../native/desktop/node_modules/electron');
const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
const child=spawn(electron,['native/desktop/test/driver.mjs',config],{stdio:['pipe','pipe','pipe'],env});
const pending=new Map();let seq=0,resolveReady;const ready=new Promise(r=>resolveReady=r);let errors='';
child.stderr.on('data',v=>errors=(errors+v).slice(-4000));
createInterface({input:child.stdout}).on('line',line=>{try{const msg=JSON.parse(line);if(msg.ready)resolveReady();const p=pending.get(msg.id);if(p){pending.delete(msg.id);clearTimeout(p.timer);msg.error?p.reject(Error(msg.error)):p.resolve(msg.value);}}catch{}});
function call(op,params={}){return new Promise((resolve,reject)=>{const id=++seq,timer=setTimeout(()=>{pending.delete(id);reject(Error('Probe timeout: '+op+' '+errors));},15000);pending.set(id,{resolve,reject,timer});child.stdin.write(JSON.stringify({id,op,...params})+'\n');});}
const evaluate=script=>call('evaluate',{script});
async function until(script){const deadline=Date.now()+15000;while(Date.now()<deadline){if(await evaluate(script).catch(()=>false))return;await new Promise(r=>setTimeout(r,40));}throw Error('Condition failed: '+script);}
const passed=[],failures=[];let proxyClosed=false;
try{
 await Promise.race([ready,new Promise((_,reject)=>setTimeout(()=>reject(Error('Startup: '+errors)),15000).unref())]);
 await call('open',{url:origin+'/'});await until("document.title==='Page A'");assert.equal(await evaluate('location.href'),origin+'/');passed.push('original URL through authenticated proxy');
 await evaluate("document.querySelector('[name=q]').value='中文 & +';document.querySelector('form').requestSubmit()");await until("document.title==='Results'");
 const result=new URL(await evaluate('location.href'));assert.equal(result.searchParams.get('q'),'中文 & +');assert.deepEqual(result.searchParams.getAll('tag'),['a','b']);assert.equal(result.searchParams.has('old'),false);passed.push('native GET form with Unicode and repeated fields');
 await call('open',{url:origin+'/progressive'});await until("document.title==='Progressive' && !!document.querySelector('button')");assert.ok(partial&&!partial.writableEnded);await evaluate("document.querySelector('button').click()");assert.equal(await evaluate("document.querySelector('button').textContent"),'OK');partial.end('<p>EOF</p>');passed.push('interactive partial document before EOF');
 await call('open',{url:origin+'/'});await until("document.querySelector('video').readyState>=2");
 await evaluate("document.querySelector('video').play()");await until("document.querySelector('video').currentTime>0.25");await evaluate("document.querySelector('video').pause()");passed.push('local native MP4 decode and advancing playback');
 await evaluate("fetch('/cached').then(r=>r.text()).then(()=>fetch('/cached')).then(()=>window.cacheOK=true);void 0");await until('window.cacheOK');assert.equal(seen.filter(x=>x==='/cached').length,1);passed.push('native HTTP cache');
 await evaluate("document.querySelector('#next').click()");await until("document.title==='Page B'");
 for(let i=0;i<20;i++){await call(i%2?'forward':'back');await until(`document.title==='Page ${i%2?'B':'A'}' && document.body.innerText.includes('Page ${i%2?'B':'A'}')`);}passed.push('20 native history traversals');
 await call('open',{url:reachable+'/'});await until("document.title==='Page A'");
 await evaluate(`window.rtc=new RTCPeerConnection({iceServers:[{urls:'stun:127.0.0.1:${udp.address().port}'}]});rtc.createDataChannel('test');rtc.createOffer().then(o=>rtc.setLocalDescription(o));void 0`);
 await new Promise(r=>setTimeout(r,2500));await evaluate('rtc.close()');if(udpPackets)failures.push('WebRTC bypassed proxy');else passed.push('WebRTC emitted no direct UDP to reachable sink');
 await proxy.close();proxyClosed=true;const before=seen.length;
 await call('open',{url:reachable+'/offline?nonce='+Date.now()});await new Promise(r=>setTimeout(r,1000));
 if(seen.length!==before)failures.push('reachable HTTP bypassed unavailable proxy');else passed.push('reachable HTTP fails after proxy loss');
 console.log(JSON.stringify({passed,failures,directUdpPackets:udpPackets,routeGate:failures.length?'FAILED':'PASSED'},null,2));process.exitCode=failures.length?2:0;
}finally{
 if(child.exitCode===null&&child.signalCode===null){const exited=new Promise(r=>child.once('exit',r));child.kill('SIGTERM');await exited;}
 if(!proxyClosed)await proxy.close();policy.close();partial?.end();server.closeAllConnections();await new Promise(r=>server.close(r));udp.close();await rm(config,{force:true});await rm(profile,{recursive:true,force:true});
}
