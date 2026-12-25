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
import {randomUUID} from 'node:crypto';
import {WebSocketServer} from 'ws';
import {NativeNetworkGateway} from '../src/server/native-browser/network-gateway.ts';
import {BrowserNetworkPolicy} from '../src/server/browser/network.ts';

const profile=await mkdtemp(join(tmpdir(),'cloustra-local-connected-')),sockets=new Set(),servers=[],pending=new Map();
let child,remoteProfile,errors='',seq=0,setup,carrierConnections=0,hostRequests=0,forwarded=0,posted='',foreignRequests=0,heldResponse,backendOffline=false;
async function server(handler){const s=createServer(handler);s.on('connection',socket=>{sockets.add(socket);socket.on('close',()=>sockets.delete(socket));});s.listen(0,'127.0.0.1');await once(s,'listening');servers.push(s);return {server:s,url:`http://127.0.0.1:${s.address().port}/`};}
const web=await server((req,res)=>{
 if(req.url==='/hold'){heldResponse=res;res.writeHead(200,{'content-type':'text/plain'});res.write('waiting');return;}
 if(req.url==='/post'){req.on('data',chunk=>posted+=chunk);req.on('end',()=>res.end('<title>Posted</title>original post'));return;}
 res.setHeader('content-type','text/html; charset=utf-8');res.end('<title>Website</title><input id="draft"><button id="popup" onclick="window.open(\'/popup\')">Popup</button>');
});
const siteSockets=new WebSocketServer({server:web.server});siteSockets.on('connection',socket=>socket.on('message',bytes=>socket.send(bytes)));
const backend=await server((req,res)=>{
 hostRequests++;
 if(backendOffline)return res.destroy();
 if(req.url==='/api/computers/setup'){res.setHeader('content-type','application/json');return res.end(JSON.stringify(setup));}
 res.setHeader('content-type','text/html; charset=utf-8');res.end('<title>Workbench</title><h1>本机</h1><script>window.addEventListener("cloustra-open-connections",()=>window.connectionsOpened=true);window.webkit?.messageHandlers?.butlerApps?.postMessage({action:"ready"});</script>');
});
const bPath='computers/22222222-2222-4222-8222-222222222222/',aPath='computers/11111111-1111-4111-8111-111111111111/';
const hub=await server((req,res)=>{
 if(req.url.startsWith('/'+aPath)){foreignRequests++;res.end('wrong computer');return;}
 if([ '/'+bPath+'api/bootstrap','/api/bootstrap'].includes(req.url)){res.setHeader('content-type','application/json');res.end(JSON.stringify({csrfToken:'fixture-token'}));return;}
 res.setHeader('content-type','text/html; charset=utf-8');res.end('<title>Computer B</title><h1>B</h1>');
});
setup={configured:true,name:'Computer B',url:hub.url+bPath,mobileUrl:hub.url+bPath};
const policy=new BrowserNetworkPolicy(['http://site.test'],{lookup:async()=>[{address:'127.0.0.1',family:4}]});
const network=new NativeNetworkGateway({policy:{validate:policy.validate.bind(policy),connect:async()=>{forwarded++;const stream=connect(web.server.address().port,'127.0.0.1');await once(stream,'connect');return stream;}},authorized:()=>true});
const wss=new WebSocketServer({server:hub.server});wss.on('connection',(ws,req)=>{assert.ok(['/'+bPath+'events','/events'].includes(new URL(req.url,hub.url).pathname));carrierConnections++;network.attach(ws,'fixture');});
function call(op,rest={}){return new Promise((resolve,reject)=>{const id=++seq,timer=setTimeout(()=>{pending.delete(id);reject(Error(op+' timeout '+errors));},15000);pending.set(id,{resolve,reject,timer});child.stdin.write(JSON.stringify({id,op,...rest})+'\n');});}
const action=(type,rest={})=>call('action',{action:{type,...rest}}),evaluate=(script,tab)=>call('evaluate',{script,tab}),shell=script=>call('shell',{script});
async function until(check){const end=Date.now()+10000;while(Date.now()<end){if(await check().catch(()=>false))return;await new Promise(r=>setTimeout(r,50));}throw Error('condition timed out '+errors);}
async function start(options={}){
 await writeFile(join(profile,'config.json'),JSON.stringify({profile,home:backend.url,gateway:hub.url+aPath,carrierHome:hub.url+bPath,...options}));
 const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
 child=spawn(createRequire(import.meta.url)('../native/desktop/node_modules/electron'),['native/desktop/test/unified-driver.mjs',join(profile,'config.json')],{env,stdio:['pipe','pipe','pipe']});
 let resolveReady;const ready=new Promise(r=>resolveReady=r);child.stderr.on('data',bytes=>errors=(errors+bytes).slice(-3500));
 createInterface({input:child.stdout}).on('line',line=>{try{const m=JSON.parse(line);if(m.ready)resolveReady();const p=pending.get(m.id);if(p){clearTimeout(p.timer);pending.delete(m.id);m.error?p.reject(Error(m.error)):p.resolve(m.value);}}catch{}});
 await Promise.race([ready,new Promise((_,reject)=>setTimeout(()=>reject(Error('startup '+errors)),15000).unref())]);
}
async function quit(){await call('quit');if(child.exitCode===null)await once(child,'exit');assert.equal(child.exitCode,0,errors);assert.doesNotMatch(errors,/FIXTURE_FATAL/);}
try{
 await start();await until(()=>evaluate("document.title==='Workbench'"));
 const homeId=(await call('tabs')).find(t=>t.home).id;
 await action('navigate',{value:web.url});await until(()=>evaluate("document.title==='Website'"));
 assert.equal(forwarded,0);assert.equal(carrierConnections,0);
 assert.equal(await shell("document.getElementById('cloud').hidden&&document.getElementById('direct').hidden"),true);
 const localId=(await call('tabs')).find(t=>t.active).id;
 await evaluate("document.getElementById('draft').value='keep my draft';localStorage.setItem('local-only','yes')");
 await call('set-test-cookie',{url:web.url});assert.equal((await call('get-test-cookie',{url:web.url}))[0].value,'local-only');
 console.log('PASS local browsing without cloud or backend carrier');

 await action('connection');await until(()=>evaluate("document.title==='Computer B'"));
 const gatewayTab=(await call('tabs')).find(t=>t.active);assert.equal(gatewayTab.url,hub.url+bPath);assert.equal(gatewayTab.gateway,true);
 assert.equal(await evaluate('typeof window.cloustraDesktop'),'undefined');
 await assert.rejects(call('control-fetch',{url:hub.url+aPath+'api/bootstrap'}));assert.equal(foreignRequests,0);
 assert.equal(await shell("document.getElementById('cloud').hidden"),false);
 await action('navigate',{value:'http://site.test/'});await until(()=>evaluate("document.title==='Website'"));
 const remoteId=(await call('tabs')).find(t=>t.active).id;assert.ok(forwarded>0);assert.ok(carrierConnections>0);
 assert.deepEqual(await call('get-test-cookie',{url:web.url}),[]);
 assert.equal(await evaluate("localStorage.getItem('local-only')"),null);
 await evaluate("window.holdDone=false;fetch('/hold').then(r=>r.text()).then(()=>window.holdDone=true);void 0");await until(async()=>!!heldResponse);
 assert.equal(await action('route',{value:'direct'}),false);assert.match(await shell("document.getElementById('message').textContent"),/仍在使用/);
 heldResponse.end('done');await until(()=>evaluate('window.holdDone'));
 await evaluate("window.siteSocket=new WebSocket('ws://site.test/socket');window.socketOpened=false;window.socketClosed=false;siteSocket.onopen=()=>window.socketOpened=true;siteSocket.onclose=()=>window.socketClosed=true;void 0");await until(()=>evaluate('window.socketOpened'));
 assert.equal(await action('route',{value:'direct'}),false);await evaluate('siteSocket.close();void 0');await until(()=>evaluate('window.socketClosed'));
 assert.equal(await action('route',{value:'direct'}),true,'a closed website socket must not leave a permanent busy lock');assert.equal(await action('route',{value:'cloud'}),true);
 const lease=await evaluate('window.cloustraTaskBrowser.begin()',homeId),taskId=randomUUID(),beforeTask=forwarded;
 const taskJob=job=>evaluate(`window.cloustraTaskBrowser.execute(${JSON.stringify({id:randomUUID(),taskId,...job})},${JSON.stringify(lease)})`,homeId);
 const opened=await taskJob({kind:'open',url:web.url+'task'});assert.equal(opened.ok,true);
 assert.equal((await call('tabs')).find(t=>t.id===opened.info.pageId).context.mode,'local');assert.equal(forwarded,beforeTask);
 await action('select',{id:opened.info.pageId});assert.equal((await call('tabs')).find(t=>t.active).context.mode,'local');
 assert.equal((await taskJob({kind:'close'})).ok,true);await action('select',{id:remoteId});
 await action('select',{id:localId});assert.equal(await evaluate("document.getElementById('draft').value"),'keep my draft');
 assert.equal(await shell("document.getElementById('cloud').hidden"),true);
 await action('select',{id:remoteId});await evaluate("document.getElementById('popup').click()");await until(async()=>(await call('tabs')).find(t=>t.active)?.url==='http://site.test/popup');
 assert.equal((await call('tabs')).find(t=>t.active).context.mode,'connected');
 await evaluate("const f=document.createElement('form');f.method='POST';f.action='/post';f.target='_blank';f.innerHTML='<input name=payload value=original>';document.body.append(f);f.submit()");
 await until(()=>evaluate("document.title==='Posted'"));assert.equal(posted,'payload=original');
 console.log('PASS own computer B, path isolation, retained form and remote POST popup');

 setup.mobileUrl=hub.url;assert.equal(await action('connection'),true);await until(()=>evaluate("document.title==='Computer B'"));
 assert.equal((await call('tabs')).find(t=>t.active).url,hub.url);
 assert.equal((await call('tabs')).find(t=>t.id===remoteId).context.outdated,true);
 await action('select',{id:remoteId});assert.match(await shell("document.getElementById('route').textContent"),/旧入口/);
 assert.equal(await evaluate('location.href'),'http://site.test/');

 await action('home');setup={configured:false,name:'Computer B'};
 assert.equal(await action('connection'),false);
 assert.match(await shell("document.getElementById('message').textContent"),/尚未开通/);
 await until(()=>evaluate('window.connectionsOpened===true',homeId));
 assert.equal((await call('tabs')).filter(t=>t.gateway).length,2);
 await action('select',{id:localId});const localSave=join(profile,'local-download.txt');await call('select-save',{path:localSave});
 await evaluate("const a=document.createElement('a');a.href=URL.createObjectURL(new Blob(['exact local bytes']));a.download='local.txt';a.click()");
 await until(async()=>await readFile(localSave,'utf8')==='exact local bytes');
 console.log('PASS missing registration stays local and Blob download saves directly on this device');

 backendOffline=true;await action('home');await action('reload');await until(async()=>/网页加载失败/.test(await shell("document.getElementById('message').textContent")));
 const beforeOffline=forwarded;await action('new');await action('navigate',{value:web.url+'offline'});await until(()=>evaluate("document.title==='Website'"));assert.equal(forwarded,beforeOffline);
 assert.equal(await action('connection'),false);assert.match(await shell("document.getElementById('message').textContent"),/暂时无法读取/);backendOffline=false;
 await call('host-state',{value:'本机后台已就绪'});await until(()=>evaluate("document.title==='Workbench'",homeId));
 console.log('PASS active transfers block route switching, task routing stays local and backend outage does not block native websites');

 setup={configured:true,name:'Computer B',url:hub.url+bPath,mobileUrl:hub.url+bPath};
 await quit();const before=carrierConnections;await start();await until(()=>evaluate("document.title==='Workbench'"));
 assert.equal(carrierConnections,before);assert.ok((await call('tabs')).some(t=>t.id===remoteId&&t.context.mode==='connected'));
 await action('select',{id:localId});await until(()=>evaluate("document.title==='Website'"));assert.equal(await evaluate("localStorage.getItem('local-only')"),'yes');
 await action('select',{id:remoteId});await until(()=>evaluate("document.title==='Website'"));assert.ok(carrierConnections>before);
 assert.equal((await call('tabs')).filter(t=>t.home).length,1);assert.ok(homeId);
 await quit();console.log('PASS restart preserves context and local login without eager remote connections');
 remoteProfile=await mkdtemp(join(tmpdir(),'cloustra-client-'));
 const beforeClient=carrierConnections;await start({profile:remoteProfile,remoteOnly:true,gateway:undefined});
 assert.equal(await shell("document.getElementById('remote-entry').hidden"),false);assert.deepEqual(await call('tabs'),[]);assert.equal(carrierConnections,beforeClient);
 assert.equal(await action('new'),false);assert.equal(await action('configure-target',{value:hub.url+bPath}),true);
 await until(()=>evaluate("document.title==='Computer B'"));
 assert.deepEqual(JSON.parse(await readFile(join(remoteProfile,'browser-target.json'),'utf8')),{version:1,url:hub.url+bPath});
 await quit();await start({profile:remoteProfile,remoteOnly:true,gateway:undefined});await until(()=>evaluate("document.title==='Computer B'"));assert.equal((await call('tabs')).find(t=>t.home).url,hub.url+bPath);
 await quit();console.log('PASS standalone client requires and remembers an explicit own-computer URL');
 console.log('PASS local/connected browser acceptance');
}finally{
 if(child?.exitCode===null&&child.signalCode===null){const ended=once(child,'exit');child.kill('SIGTERM');const force=setTimeout(()=>child.kill('SIGKILL'),2000);await ended;clearTimeout(force);}for(const p of pending.values())clearTimeout(p.timer);
 network.close();for(const ws of wss.clients)ws.terminate();wss.close();for(const ws of siteSockets.clients)ws.terminate();siteSockets.close();for(const socket of sockets)socket.destroy();for(const s of servers)s.close();await rm(profile,{recursive:true,force:true,maxRetries:3,retryDelay:100});if(remoteProfile)await rm(remoteProfile,{recursive:true,force:true,maxRetries:3,retryDelay:100});
}
