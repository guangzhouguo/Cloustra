// Synthetic end-to-end fixture: private CLI -> native tab -> human -> same native tab.
import assert from 'node:assert/strict';import {createServer} from 'node:http';import {connect} from 'node:net';import {once} from 'node:events';import {spawn} from 'node:child_process';import {createInterface} from 'node:readline';import {createRequire} from 'node:module';import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';import {build} from 'esbuild';import {WebSocketServer} from 'ws';
import {createApp} from '../src/server/app.ts';import {Store} from '../src/server/store.ts';import {CodexAdapter} from '../src/server/adapters/codex.ts';import {HumanBrowserService} from '../src/server/browser/human/service.ts';import {callHumanBrowserTool} from '../src/server/browser/human/tools.ts';import {startSessionBridge} from '../src/server/session-mcp/transport.ts';import {humanBrowserCli} from '../src/server/browser/human/cli.ts';import {NativeNetworkGateway} from '../src/server/native-browser/network-gateway.ts';import {BrowserNetworkPolicy} from '../src/server/browser/network.ts';
const dir=await mkdtemp(join(tmpdir(),'cloustra-native-handoff-')),humanBrowser=new HumanBrowserService({directory:join(dir,'handoff')}),store=new Store(join(dir,'state.sqlite'));
const bridge=await startSessionBridge(dir,(name,args)=>callHumanBrowserTool(humanBrowser,name,args));
const app=createApp({store,humanBrowser,adapter:new CodexAdapter({codexHome:join(dir,'empty')}),projectRoot:process.cwd(),dataDir:dir,credentialConfigured:false,token:'fixture-token',runtime:{send:async()=>{throw Error('unused');},stop:async()=>{},close:async()=>{}}});
await build({entryPoints:['tests/fixtures/human-handoff.tsx'],loader:{'.png':'dataurl'},bundle:true,format:'esm',outfile:join(dir,'home.js'),define:{'process.env.NODE_ENV':'"production"'},logLevel:'silent'});
let siteActions=0,exchangeOnline=true;const observed=[];
const source=createServer(async(req,res)=>{
 observed.push(req.url);
 if(req.headers.host?.startsWith('app.test')){
  if(req.url==='/submit'){siteActions++;res.end('submitted');return;}
  res.setHeader('content-type','text/html; charset=utf-8');
  if(req.url==='/popup'){res.end('<title>Native popup</title><h1>Popup original</h1><p id="result">pending</p><input id="secret" type="password"><button id="confirm" onclick="document.cookie=\'loggedIn=yes;path=/\';document.querySelector(\'p\').textContent=\'human complete\'">confirm</button>');return;}
  res.end(`<title>Native original</title><style>body{margin:30px;font:20px system-ui}input,button{font:inherit;padding:10px}</style><h1>Native original</h1><p id="result">initial</p><input id="search"><input id="password" type="text" value="SECRET_MARKER"><textarea>SECRET_MARKER</textarea><div contenteditable>SECRET_MARKER</div><button id="once" onclick="fetch('/submit');document.querySelector('p').textContent='agent clicked'">once</button><button id="popup" onclick="window.open('/popup')">popup</button><div id="drag" style="margin-top:30px;background:teal;width:400px;height:100px">drag</div><script>window.lastClick='none';addEventListener('click',e=>lastClick=e.target.id);window.tick=0;function step(){tick++;requestAnimationFrame(step)}step();let held=false;document.querySelector('#drag').onpointerdown=()=>held=true;onpointerup=()=>held=false;onpointermove=e=>{if(held)document.querySelector('#drag').textContent='moving '+e.clientX};</script>`);return;
 }
 if(req.url==='/home.js'){res.setHeader('content-type','text/javascript');res.end(await readFile(join(dir,'home.js')));return;}
 if(req.url==='/home.css'){res.setHeader('content-type','text/css');res.end(await readFile(join(dir,'home.css')));return;}
 if(req.url==='/'){res.setHeader('content-type','text/html');res.end('<div id="root"></div><link rel="stylesheet" href="/home.css"><script type="module" src="/home.js"></script>');return;}
 if(!exchangeOnline&&req.url?.endsWith('/human/client')){req.socket.destroy();return;}
 app(req,res);
});source.listen(0,'127.0.0.1');await once(source,'listening');const port=source.address().port;
const policy=new BrowserNetworkPolicy(['http://app.test'],{lookup:async()=>[{address:'127.0.0.1',family:4}]});const gateway=new NativeNetworkGateway({policy:{validate:policy.validate.bind(policy),connect:async()=>{const socket=connect(port,'127.0.0.1');await once(socket,'connect');return socket;}},authorized:()=>true});
const relay=createServer(),wss=new WebSocketServer({server:relay,maxPayload:16384,perMessageDeflate:false});wss.on('connection',ws=>gateway.attach(ws,'fixture'));relay.listen(0,'127.0.0.1');await once(relay,'listening');
const config=join(dir,'config.json');await writeFile(config,JSON.stringify({profile:join(dir,'profile'),home:`http://127.0.0.1:${port}/`,carrier:`ws://127.0.0.1:${relay.address().port}`}),{mode:0o600});
const require=createRequire(import.meta.url),env={...process.env};delete env.ELECTRON_RUN_AS_NODE;const child=spawn(require('../native/desktop/node_modules/electron'),['native/desktop/test/app-driver.mjs',config],{stdio:['pipe','pipe','pipe'],env});
let errors='',seq=0,readyResolve;const ready=new Promise(r=>readyResolve=r),pending=new Map();child.stderr.on('data',v=>errors=(errors+v).slice(-5000));
createInterface({input:child.stdout}).on('line',line=>{try{const m=JSON.parse(line);if(m.ready)readyResolve();const p=pending.get(m.id);if(p){clearTimeout(p.timer);pending.delete(m.id);m.error?p.reject(Error(m.error)):p.resolve(m.value);}}catch{}});
const call=(op,rest={})=>new Promise((resolve,reject)=>{const id=++seq,timer=setTimeout(()=>{pending.delete(id);reject(Error(op+' timeout '+errors));},25000);pending.set(id,{resolve,reject,timer});child.stdin.write(JSON.stringify({id,op,...rest})+'\n');});
const action=(type,rest={})=>call('action',{action:{type,...rest}}),evaluate=(script,tab)=>call('evaluate',{script,tab});
async function until(check){const end=Date.now()+20000;while(Date.now()<end){if(await check().catch(()=>false))return;await new Promise(r=>setTimeout(r,80));}throw Error('Condition timeout '+check+'\n'+errors);}
const cli=(...args)=>humanBrowserCli(['--data-dir',dir,...args]);let task;
try{
 await Promise.race([ready,new Promise((_,reject)=>setTimeout(()=>reject(Error('Startup '+errors)),15000).unref())]);
 await until(async()=>((await cli('clients')).clients.length===1));
 task=await cli('open',JSON.stringify({label:'Native synthetic task',url:'http://app.test/'}));
 const command=(cmd,data)=>cli('--task',task.taskId,cmd,...(data?[JSON.stringify(data)]:[]));
 console.log('native task opened');const initial=await command('read');assert.ok(initial.text.includes('Native original'));assert.ok(!JSON.stringify(initial).includes('SECRET_MARKER'));
 await command('act',{kind:'click',selector:'#once'});await until(()=>Promise.resolve(siteActions===1));
 const tab=(await call('tabs')).find(t=>t.url==='http://app.test/');assert.ok(tab);assert.equal(tab.taskId,undefined);
 await action('select',{id:tab.id});
 assert.equal(await evaluate("typeof window.cloustraTaskBrowser",tab.id),'undefined');
 assert.equal(await evaluate("typeof window.cloustraPages",tab.id),'undefined');
 if(!process.argv.includes('--contract-only')){
 const point=await evaluate("(()=>{const r=document.querySelector('#drag').getBoundingClientRect();return {x:Math.round(r.x+20),y:Math.round(r.y+20)}})()",tab.id);
 await call('human-input',{event:{type:'mouseDown',button:'left',clickCount:1,...point}});await call('human-input',{event:{type:'mouseMove',x:point.x+70,y:point.y}});
 await until(()=>evaluate("document.querySelector('#drag').textContent.startsWith('moving')",tab.id));await call('human-input',{event:{type:'mouseUp',button:'left',clickCount:1,x:point.x+70,y:point.y}});
 const before=await evaluate('window.tick',tab.id);await new Promise(r=>setTimeout(r,150));assert.ok(await evaluate('window.tick',tab.id)>before);
 }
 await evaluate("document.querySelector('#popup').click()",tab.id);
 await until(async()=>(await call('tabs')).some(t=>t.url==='http://app.test/popup'));
 const popup=(await call('tabs')).find(t=>t.url==='http://app.test/popup');
 assert.equal(await evaluate("typeof window.cloustraTaskBrowser",popup.id),'undefined');
 assert.ok((await command('read')).text.includes('agent clicked'));
 assert.equal(siteActions,1);
 assert.ok(!observed.some(p=>/human\/(frame|input|claim|release)/.test(p)));
 await command('close');
 console.log('PASS: native ordinary tab, private CLI, popup does not retarget commands, no takeover service');
 await call('quit');
}catch(error){console.error('native stderr',errors);console.error('native tabs',await call('tabs').catch(()=>[]));console.error('native tasks',await call('task-state').catch(()=>[]));if(task)console.error('server task',await cli('--task',task.taskId,'status').catch(e=>e.message));console.error('recent fixture requests',observed.slice(-8));throw error;}finally{
 if(child.exitCode===null){const exited=once(child,'exit');child.kill();await exited;}for(const p of pending.values())clearTimeout(p.timer);await bridge.close();await humanBrowser.close();app.locals.closeUploadTransfers();store.close();gateway.close();for(const ws of wss.clients)ws.terminate();wss.close();relay.closeAllConnections();relay.close();source.closeAllConnections();await new Promise(r=>source.close(r));await rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});
}
