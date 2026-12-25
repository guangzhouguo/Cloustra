import {test,expect} from 'vitest';
import {createServer} from 'node:http';
import {WebSocketServer} from 'ws';
import {once} from 'node:events';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {prepareNativeBrowserBridge} from '../src/server/native-browser/runtime';
const require=createRequire(import.meta.url);
test('real desktop local navigation and remote host pages share the native session without projecting local login',async()=>{
 await promisify(execFile)(process.execPath,['scripts/prepare-desktop-browser.mjs'],{timeout:30000});const dir=await mkdtemp(join(tmpdir(),'native-host-browser-'));let sharedCookie=false;
 const commands:{kind:string;sourceId?:string}[]=[];
 const server=createServer((req,res)=>{
  if(req.url==='/fixture-command'){res.setHeader('Content-Type','application/json');res.end(JSON.stringify(commands.shift()??null));return;}
  if(req.url?.startsWith('/api/')){res.setHeader('Content-Type','application/json');res.end(JSON.stringify(req.url==='/api/bootstrap'?{csrfToken:'fixture-token'}:{configured:false}));return;}if(req.url==='/seed')res.setHeader('Set-Cookie','host_fixture=present; HttpOnly; SameSite=Lax; Path=/');if(req.url==='/remote')sharedCookie=(req.headers.cookie??'').includes('host_fixture=present');res.setHeader('Content-Type','text/html');res.end('<title>Ordinary native fixture</title><p>Shared session</p><a id="open-popup" href="/remote-popup" target="_blank">Open child</a>');});server.listen(0,'127.0.0.1');await once(server,'listening');const origin='http://127.0.0.1:'+(server.address()as{port:number}).port+'/',bridge=await prepareNativeBrowserBridge({dataDir:dir,port:(server.address()as{port:number}).port}),wss=new WebSocketServer({server});wss.on('connection',(socket,request)=>{
  if(request.url!=='/api/native/desktop-browser'){socket.close();return;}
  bridge.attach(socket,{authorization:request.headers.authorization,origin:request.headers.origin});
 });
 const config=join(dir,'config.json');await writeFile(config,JSON.stringify({profile:join(dir,'profile'),origin,commandURL:origin+'fixture-command',sourceConfig:join(dir,'native-browser.json')}),{mode:0o600});const env={...process.env};for(const key of ['ELECTRON_RUN_AS_NODE','NODE_OPTIONS','NODE_PATH','NODE_TEST_CONTEXT'])delete env[key];const child=spawn(require('../native/desktop/node_modules/electron'),['native/desktop/test/native-host-browser-driver.mjs',config],{env,stdio:['pipe','pipe','pipe']});const timer=setTimeout(()=>child.kill(),35000);let stdout='',stderr='';child.stdout.on('data',value=>stdout+=value);child.stderr.on('data',value=>stderr=(stderr+value).slice(-4000));
 try{await expect.poll(()=>stdout.includes('"ready":true'),{timeout:15000}).toBe(true).catch(error=>{throw Error(stderr+'\n'+stdout+'\n'+error.message);});await expect.poll(()=>bridge.state.connected,{timeout:5000}).toBe(true);const source=await bridge.create('paired-fixture',{viewport:{width:390,height:844}});await bridge.call('paired-fixture',source.sourceId,{kind:'navigate',url:origin+'remote'});await expect.poll(()=>sharedCookie).toBe(true);
 const evaluate=async(expression:string)=>((await bridge.call('paired-fixture',source.sourceId,{kind:'protocol',method:'Runtime.evaluate',params:{expression,returnByValue:true}}))as any).result?.value;
 await expect.poll(()=>evaluate('location.pathname==="/remote"&&!!window.__butlerChromeCollector?.active')).toBe(true);
 const documentId=await evaluate('window.__butlerChromeCollector.documentId'),nodeId=await evaluate('(()=>{const find=nodes=>{for(const node of nodes){if(node.attrs?.id==="open-popup")return node.id;const child=find(node.children||[]);if(child)return child;}};return find(window.__butlerChromeCollector.snapshot());})()');
 await bridge.call('paired-fixture',source.sourceId,{kind:'feedback',documentId,leaseId:randomUUID(),seq:1,action:{kind:'click',nodeId}},{requestId:randomUUID()});
 commands.push({kind:'check',sourceId:source.sourceId});await expect.poll(()=>stdout.includes('"sharedNativeSession":true'),{timeout:5000}).toBe(true).catch(error=>{throw Error(stderr+'\n'+stdout+'\n'+error.message);});commands.push({kind:'close'});const [code]=await once(child,'exit');expect(code,stderr+'\n'+stdout).toBe(0);
 }finally{clearTimeout(timer);if(child.exitCode===null&&child.signalCode===null){const exited=once(child,'exit');child.kill();await exited;}bridge.dispose();for(const socket of wss.clients)socket.terminate();wss.close();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));await rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});}
},40000);
