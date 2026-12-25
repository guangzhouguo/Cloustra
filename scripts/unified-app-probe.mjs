import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {connect} from 'node:net';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {createRequire} from 'node:module';
import {createInterface} from 'node:readline';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {WebSocketServer} from 'ws';
import {NativeNetworkGateway} from '../src/server/native-browser/network-gateway.ts';
import {BrowserNetworkPolicy} from '../src/server/browser/network.ts';
const profile=await mkdtemp(join(tmpdir(),'cloustra-unified-probe-')),sockets=new Set();
let tokenReads=0;
const source=createServer((req,res)=>{
 if(req.url==='/api/computers/setup'){res.setHeader('content-type','application/json');return res.end(JSON.stringify({configured:true,name:'Fixture Mac',url:home}));}
 if(req.url==='/api/bootstrap'){tokenReads++;res.setHeader('content-type','application/json');return res.end(JSON.stringify({csrfToken:'fixture-token'}));}
 res.setHeader('content-type','text/html; charset=utf-8');
 res.end('<title>Fixture</title><h1>Workbench and website fixture</h1><script>window.addEventListener("butler-select-app",e=>window.selectedApp=e.detail.id)</script>');
});
source.on('connection',s=>{sockets.add(s);s.on('close',()=>sockets.delete(s));});source.listen(0,'127.0.0.1');await once(source,'listening');
const home=`http://127.0.0.1:${source.address().port}/`;
const website=home.replace('127.0.0.1','localhost');
const policy=new BrowserNetworkPolicy(['http://app.test'],{lookup:async()=>[{address:'127.0.0.1',family:4}]});
const gateway=new NativeNetworkGateway({policy:{validate:policy.validate.bind(policy),connect:async()=>{const s=connect(source.address().port,'127.0.0.1');await once(s,'connect');return s;}},authorized:()=>true});
const wss=new WebSocketServer({server:source});wss.on('connection',(ws,req)=>{assert.equal(new URL(req.url,home).searchParams.get('token'),'fixture-token');gateway.attach(ws,'fixture');});
await writeFile(join(profile,'config.json'),JSON.stringify({profile,home,gateway:home}));
await writeFile(join(profile,'tabs.json'),JSON.stringify({tabs:[{id:'restored',url:website+'restored',home:false}]}));
const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
const child=spawn(createRequire(import.meta.url)('../native/desktop/node_modules/electron'),['native/desktop/test/unified-driver.mjs',join(profile,'config.json')],{env,stdio:['pipe','pipe','pipe']});
let errors='',seq=0,resolveReady;const pending=new Map(),ready=new Promise(r=>resolveReady=r);child.stderr.on('data',b=>errors=(errors+b).slice(-3000));
createInterface({input:child.stdout}).on('line',line=>{try{const m=JSON.parse(line);if(m.ready)resolveReady();const p=pending.get(m.id);if(p){clearTimeout(p.timer);pending.delete(m.id);m.error?p.reject(Error(m.error)):p.resolve(m.value);}}catch{}});
function call(op,rest={}){return new Promise((resolve,reject)=>{const id=++seq,timer=setTimeout(()=>{pending.delete(id);reject(Error(op+' timed out '+errors));},15000);pending.set(id,{resolve,reject,timer});child.stdin.write(JSON.stringify({op,...rest,id})+'\n');});}
const evaluate=script=>call('evaluate',{script}),action=(type,rest={})=>call('action',{action:{type,...rest}});
async function until(check){const end=Date.now()+10000;while(Date.now()<end){if(await check().catch(()=>false))return;await new Promise(r=>setTimeout(r,60));}throw Error('condition timed out '+errors);}
try{
 await Promise.race([ready,new Promise((_,reject)=>setTimeout(()=>reject(Error('startup '+errors)),15000).unref())]);
 await until(()=>evaluate("document.title==='Fixture'"));
 assert.equal(await evaluate('typeof window.cloustraDesktop?.openBrowser'),'function');
 assert.equal(await call('windows'),1);assert.equal((await call('tabs')).filter(t=>t.home).length,1);
 assert.equal(await evaluate('typeof require'),'undefined');
 const homeId=(await call('tabs')).find(t=>t.home).id;await assert.rejects(call('read',{idToRead:homeId}));
 await evaluate("window.iframeBridge='pending';const f=document.createElement('iframe');f.src='/frame';f.onload=()=>window.iframeBridge=typeof f.contentWindow.cloustraDesktop;document.body.append(f)");
 await until(()=>evaluate("window.iframeBridge!=='pending'"));assert.equal(await evaluate('window.iframeBridge'),'undefined');
 await evaluate('window.retained=42;window.cloustraDesktop.openBrowser()');await until(async()=>(await call('tabs')).some(t=>t.active&&!t.home));
 await action('navigate',{value:website});await until(()=>evaluate("document.title==='Fixture'"));
 assert.deepEqual(await evaluate('[typeof cloustraDesktop,typeof butlerBrowser,typeof require]'),['undefined','undefined','undefined']);
 await action('home');assert.equal(await evaluate('window.retained'),42);
 await call('deep-link',{app:'codex'});await until(()=>evaluate("window.selectedApp==='codex'"));
 // Account-backed cloud/direct isolation is covered by account-desktop-probe.
 // An unjoined local fixture must not reopen the retired separate connection page.
 assert.equal(await action('select-device',{id:'local'}),false);
 await action('home');assert.equal(await evaluate('window.retained'),42);
 assert.equal(await action('route',{value:'cloud'}),false);
 assert.equal(await call('shell',{script:"document.getElementById('connection-bar').hidden"}),true);
 await until(async()=>/本机.*使用本机网络/.test(await call('shell',{script:"document.getElementById('route').textContent"})));
 await action('home');await evaluate(`window.open(${JSON.stringify(website+'popup')},'_blank')`);await until(async()=>(await call('tabs')).find(t=>t.active)?.url===website+'popup');
 assert.equal(await call('windows'),1);assert.equal(await evaluate('typeof cloustraDesktop'),'undefined');
 await action('navigate',{value:'https://zcode.z.ai/remote/v4?sid=fixture-secret&hash=fixture-secret'});
 await action('home');await action('close',{id:homeId});assert.equal((await call('tabs')).filter(t=>t.home).length,1);
 await call('quit');await once(child,'exit');
 const saved=await readFile(join(profile,'tabs.json'),'utf8');assert.ok(!saved.includes('fixture-secret'));assert.ok(!JSON.parse(saved).tabs.some(t=>t.gateway));assert.equal(tokenReads,0);
 console.log('PASS: one local workspace, trusted main-frame bridge, website isolation, retained tabs, deep links, native local browsing and secret-free restoration');
}finally{
 if(child.exitCode===null){child.kill('SIGTERM');await once(child,'exit');}for(const p of pending.values())clearTimeout(p.timer);
 gateway.close();for(const ws of wss.clients)ws.terminate();wss.close();for(const socket of sockets)socket.destroy();source.close();await rm(profile,{recursive:true,force:true,maxRetries:3,retryDelay:100});
}
