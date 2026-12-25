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

const profile=await mkdtemp(join(tmpdir(),'cloustra-octopus-')),servers=[],sockets=new Set(),pending=new Map();
const ids={local:'33333333-3333-4333-8333-333333333333',A:'11111111-1111-4111-8111-111111111111',B:'22222222-2222-4222-8222-222222222222'};
const messages={A:[],B:[]},files={A:0,B:0};
const projects={local:0,A:0,B:0},network={A:0,B:0},writes={A:[],B:[]};
let child,seq=0,errors='',pairedB=true,offlineB=false,removedA=false,delayA,postResponse;
async function serve(handler){const s=createServer(handler);s.on('connection',c=>{sockets.add(c);c.on('close',()=>sockets.delete(c));});s.listen(0,'127.0.0.1');await once(s,'listening');servers.push(s);return {server:s,url:`http://127.0.0.1:${s.address().port}/`};}
const web={};
for(const name of ['A','B'])web[name]=await serve((req,res)=>{
 res.setHeader('content-type','text/html; charset=utf-8');
 if(req.url==='/post'){let bytes='';req.on('data',b=>bytes+=b);req.on('end',()=>{writes[name].push(bytes);postResponse=()=>res.end('<title>Posted '+name+'</title>');});return;}
 res.end(`<title>Website ${name}</title><textarea id="draft"></textarea><button onclick="window.open('/popup')">Popup</button>`);
});
const projectPage=name=>`<title>Workspace ${name}</title><h1>${name} projects</h1><textarea id="draft"></textarea><script>fetch(new URL('api/projects',location.href)).then(r=>r.json()).then(v=>window.projectHost=v.host);window.webkit?.messageHandlers?.butlerApps?.postMessage({action:'ready'});window.addEventListener('butler-select-app',e=>window.selectedApp=e.detail.id)</script>`;
const hub=await serve((req,res)=>{
 const path=new URL(req.url,'http://fixture').pathname,name=path.includes(ids.A)?'A':path.includes(ids.B)?'B':null;
 if(!name){res.writeHead(404);res.end();return;}
 if(name==='B'&&offlineB){res.writeHead(503);res.end();return;}
 if(path.endsWith('/api/bootstrap')){
  const reply=()=>{res.setHeader('content-type','application/json');if(name==='B'&&!pairedB){res.writeHead(401);res.end('{}');}else res.end(JSON.stringify({csrfToken:'fixture-token',accessMode:'public'}));};
  if(name==='A'&&delayA){delayA.push(reply);return;}reply();return;
 }
 if(path.endsWith('/api/messages')){let body='';req.on('data',b=>body+=b);req.on('end',()=>{messages[name].push(body);res.setHeader('content-type','application/json');res.end(JSON.stringify({host:name}));});return;}
 if(path.endsWith('/api/files')){files[name]++;res.end('file from '+name);return;}
 if(path.endsWith('/api/projects')){projects[name]++;res.setHeader('content-type','application/json');res.end(JSON.stringify({host:name}));return;}
 res.setHeader('content-type','text/html; charset=utf-8');res.end(projectPage(name));
});
const target=name=>hub.url+'computers/'+ids[name]+'/';
const local=await serve((req,res)=>{
 const path=new URL(req.url,'http://fixture').pathname;
 if(path==='/api/computers/setup'){res.setHeader('content-type','application/json');res.end(JSON.stringify({configured:true,name:'Fixture local',url:target('local'),origin:hub.url.slice(0,-1),canManage:true}));return;}
 if(path==='/api/computers/admin'){res.setHeader('content-type','application/json');res.end(JSON.stringify({computers:['local','A','B'].map(name=>({id:ids[name],name:'Fixture '+name,platform:'darwin',enrolled:true,revoked:name==='A'&&removedA,online:name!=='B'||!offlineB}))}));return;}
 if(path==='/api/projects'){projects.local++;res.setHeader('content-type','application/json');res.end(JSON.stringify({host:'local'}));return;}
 res.setHeader('content-type','text/html; charset=utf-8');res.end(projectPage('local'));
});
const gateways={};
for(const name of ['A','B']){
 const policy=new BrowserNetworkPolicy(['http://site.test'],{lookup:async()=>[{address:'127.0.0.1',family:4}]});
 gateways[name]=new NativeNetworkGateway({policy:{validate:policy.validate.bind(policy),connect:async()=>{network[name]++;const s=connect(web[name].server.address().port,'127.0.0.1');await once(s,'connect');return s;}},authorized:()=>true});
}
const wss=new WebSocketServer({server:hub.server});wss.on('connection',(ws,req)=>{const name=req.url.includes(ids.A)?'A':req.url.includes(ids.B)?'B':null;assert.ok(name);gateways[name].attach(ws,'fixture');});
function call(op,rest={}){return new Promise((resolve,reject)=>{const id=++seq,timer=setTimeout(()=>{pending.delete(id);reject(Error(op+' timeout '+errors));},20000);pending.set(id,{resolve,reject,timer});child.stdin.write(JSON.stringify({id,op,...rest})+'\n');});}
const action=(type,rest={})=>call('action',{action:{type,...rest}}),evaluate=(script,tab)=>call('evaluate',{script,tab}),shell=script=>call('shell',{script});
const state=()=>shell('window.fixtureState');
async function until(check){const end=Date.now()+15000;while(Date.now()<end){if(await Promise.resolve().then(check).catch(()=>false))return;await new Promise(r=>setTimeout(r,60));}throw Error('condition timed out '+errors);}
async function start(){
 await writeFile(join(profile,'config.json'),JSON.stringify({profile,home:local.url}));
 const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
 child=spawn(createRequire(import.meta.url)('../native/desktop/node_modules/electron'),['native/desktop/test/unified-driver.mjs',join(profile,'config.json')],{env,stdio:['pipe','pipe','pipe']});
 let ready;const started=new Promise(r=>ready=r);child.stderr.on('data',b=>errors=(errors+b).slice(-5000));
 createInterface({input:child.stdout}).on('line',line=>{try{const m=JSON.parse(line);if(m.ready)ready();const p=pending.get(m.id);if(p){clearTimeout(p.timer);pending.delete(m.id);m.error?p.reject(Error(m.error)):p.resolve(m.value);}}catch{}});
 await Promise.race([started,new Promise((_,reject)=>setTimeout(()=>reject(Error('Startup '+errors)),20000).unref())]);
 await shell("window.butlerBrowser.onState(s=>window.fixtureState=s);window.butlerBrowser.action({type:'state'})");
}
async function quit(){await call('quit');if(child.exitCode===null)await once(child,'exit');assert.equal(child.exitCode,0,errors);assert.doesNotMatch(errors,/FIXTURE_FATAL/);}
try{
 await start();assert.equal(await shell("document.getElementById('device-avatar')?.getAttribute('aria-expanded')"),'false');assert.equal(await action('devices'),true,'octopus device discovery must be available');
 await until(async()=>(await state()).devices.length===3);
 assert.equal((await state()).managementOpen,false);
 assert.equal(await action('brain-device',{id:'local',label:'Mac mini'}),true);
 assert.equal(await shell("document.querySelector('[data-brain]').textContent.includes('Mac mini')"),true);
 if(process.env.CLOUSTRA_PROBE_SCREENSHOT_DIR){for(const width of [1280,650])await call('capture',{width,path:join(process.env.CLOUSTRA_PROBE_SCREENSHOT_DIR,'octopus-'+width+'.png')});}
 assert.equal(await shell("document.getElementById('device-picker').hidden"),false);
 await shell("document.getElementById('device-picker').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
 await until(()=>shell("document.getElementById('device-picker').hidden&&document.activeElement.id==='device-avatar'"));
 assert.equal(await shell("document.querySelector('[data-management-tab]')===null"),true);
 assert.equal(await action('select-device',{id:target('A')}),true);
 await until(()=>evaluate("window.projectHost==='A'"));assert.ok(projects.A>0);
 const aProject=(await call('tabs')).find(t=>t.active).id;
 assert.equal(await evaluate("fetch(new URL('api/messages',location.href),{method:'POST',body:'A draft'}).then(r=>r.json()).then(v=>v.host)"),'A');
 assert.equal(await evaluate("fetch(new URL('api/files',location.href)).then(r=>r.text())"),'file from A');
 assert.equal(await evaluate('typeof window.cloustraTaskBrowser'),'undefined');
 await assert.rejects(call('control-fetch',{url:target('B')+'api/bootstrap'}));
 await evaluate("document.getElementById('draft').value='A project draft'");
 assert.equal(await action('navigate',{value:'http://site.test/'}),true);await until(()=>evaluate("document.title==='Website A'"));
 const aSite=(await call('tabs')).find(t=>t.active).id;await evaluate("document.getElementById('draft').value='A site draft'");
 await call('set-test-cookie',{url:'http://site.test/'});
 assert.equal(await action('select-device',{id:target('B')}),true);await until(()=>evaluate("window.projectHost==='B'"));
 assert.equal(await evaluate("fetch(new URL('api/messages',location.href),{method:'POST',body:'B draft'}).then(r=>r.json()).then(v=>v.host)"),'B');
 assert.equal(await evaluate("fetch(new URL('api/files',location.href)).then(r=>r.text())"),'file from B');
 assert.deepEqual(messages,{A:['A draft'],B:['B draft']});assert.deepEqual(files,{A:1,B:1});
 assert.equal(await action('navigate',{value:'http://site.test/'}),true);await until(()=>evaluate("document.title==='Website B'"));
 assert.deepEqual(await call('get-test-cookie',{url:'http://site.test/'}),[]);
 assert.ok(network.A&&network.B);assert.equal((await state()).selectedDevice.id,target('B'));
 await action('local-management');assert.equal((await state()).selectedDevice.id,target('B'));assert.equal((await state()).managementOpen,true);
 await assert.rejects(call('read',{idToRead:(await call('tabs')).find(t=>t.active).id}),/网站标签/);
 assert.equal(await shell("document.getElementById('copy-read').disabled"),true);
 await action('local-management');assert.equal((await state()).selectedDevice.id,target('B'));await until(()=>evaluate("document.title==='Website B'"));
 await action('select-device',{id:target('A')});assert.equal(await evaluate("document.getElementById('draft').value"),'A site draft');
 assert.equal(await evaluate("document.getElementById('draft').value",aProject),'A project draft');
 assert.equal((await call('get-test-cookie',{url:'http://site.test/'}))[0].value,'local-only');
 console.log('PASS project and website host routing, independent cookies/drafts, collapsed local management');

 await evaluate("const f=document.createElement('form');f.method='POST';f.action='/post';f.target='_blank';f.innerHTML='<input name=payload value=once>';document.body.append(f);f.submit()");
 await until(()=>writes.A.length===1);await action('select-device',{id:target('B')});postResponse();
 await until(async()=>evaluate("document.title==='Posted A'",(await call('tabs')).find(t=>t.url.endsWith('/post')).id));
 assert.deepEqual(writes.A,['payload=once']);assert.deepEqual(writes.B,[]);assert.equal((await state()).selectedDevice.id,target('B'));
 console.log('PASS pending POST popup remains bound to A during B selection');

 delayA=[];const selectA=action('select-device',{id:target('A')});await until(()=>delayA.length>0);
 await action('select-device',{id:target('B')});for(const reply of delayA)reply();delayA=undefined;await selectA;
 assert.equal((await state()).selectedDevice.id,target('B'));
 pairedB=false;await action('select-device',{id:target('B')});assert.equal((await state()).workspaceStatus,'pairing');assert.match(await shell("document.getElementById('selected-device-status').textContent"),/配对/);assert.equal(await action('new'),false);
 pairedB=true;offlineB=true;await action('select-device',{id:target('B')});assert.equal((await state()).workspaceStatus,'offline');assert.equal(await action('navigate',{value:'http://site.test/'}),false);
 offlineB=false;await action('select-device',{id:'local'});await action('navigate',{value:web.A.url});await until(()=>evaluate("document.title==='Website A'"));
 await action('select-device',{id:target('A')});removedA=true;await action('devices');assert.equal((await state()).selectedDevice.id,target('A'));assert.equal(await action('new'),false);
 await quit();await start();assert.equal((await state()).selectedDevice.id,target('A'));assert.notEqual((await state()).workspaceStatus,'ready');
 const saved=await readFile(join(profile,'devices.json'),'utf8');assert.doesNotMatch(saved,/fixture-token/);
 for(let i=0;i<10;i++)await action('add-device',{url:'https://fixture-'+i+'.invalid/',name:'Fixture extra '+i});await action('devices',{open:true});
 assert.equal(await shell("document.querySelectorAll('#device-overflow button[data-device]').length>=4"),true);
 await quit();console.log('PASS rapid switches, pairing/offline/revoked targets, local browsing, restore without fallback');
}finally{
 for(const p of pending.values()){clearTimeout(p.timer);p.reject(Error('cleanup'));}pending.clear();
 if(child&&child.exitCode===null){child.kill('SIGTERM');await Promise.race([once(child,'exit'),new Promise(r=>setTimeout(r,3000))]);}
 for(const gateway of Object.values(gateways))gateway.close();for(const ws of wss.clients)ws.terminate();wss.close();for(const socket of sockets)socket.destroy();for(const s of servers)s.close();await rm(profile,{recursive:true,force:true});
}
