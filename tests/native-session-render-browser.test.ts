import {it,expect} from 'vitest';
import {createServer} from 'node:http';
import {connect} from 'node:net';
import {once} from 'node:events';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {createRequire} from 'node:module';
import {WebSocketServer} from 'ws';
import {NativeSessionGateway,NATIVE_SESSION_PROTOCOL} from '../src/server/native-browser/session-gateway';
import {NativeNetworkGateway} from '../src/server/native-browser/network-gateway';
import {BrowserNetworkPolicy} from '../src/server/browser/network';
const require=createRequire(import.meta.url);
it('native connected views stream original HTML, use host cookies, retain local state and close immediately',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'cloustra-native-session-')),token='a'.repeat(64),gateway=new NativeSessionGateway({token});let network:NativeNetworkGateway|undefined,child:ReturnType<typeof spawn>|undefined,timer:ReturnType<typeof setTimeout>|undefined;
 let streaming=false,incremental=false,authorized=true;
 const fixture=createServer(async(req,res)=>{if(req.url==='/progress'){incremental ||= streaming;res.end('ok');return;}let data='';for await(const part of req)data+=part;res.setHeader('Content-Type','text/html');res.write('<!doctype html><title>'+((req.url??'').includes('next')?'Next':'Host website')+'</title><p id="identity">'+(req.headers.cookie??'none')+'</p><input id="draft"><a id="next" href="/next">Next</a><p id="body">'+data.replace(/[<>]/g,'')+'</p>');if(req.url==='/stream'){streaming=true;res.write('<script>fetch("/progress")</script>'+(' '.repeat(8192)));await new Promise(r=>setTimeout(r,1500));streaming=false;}res.end('<p id="complete">Complete</p>');});
 const server=createServer((req,res)=>{if(req.url==='/fixture/revoke'){authorized=false;gateway.closeInvalid();}if(req.url==='/fixture/grant')authorized=true;res.setHeader('Content-Type','application/json');res.end(JSON.stringify(req.url==='/api/bootstrap'?{csrfToken:'fixture'}:{}));});const wss=new WebSocketServer({server,maxPayload:8*1024*1024});
 try{
  fixture.listen(0,'127.0.0.1');server.listen(0,'127.0.0.1');await Promise.all([once(fixture,'listening'),once(server,'listening')]);
  const home=`http://127.0.0.1:${(server.address()as{port:number}).port}/`,policy=new BrowserNetworkPolicy(['http://native.test'],{lookup:async()=>[{address:'127.0.0.1',family:4}]});
  network=new NativeNetworkGateway({authorized:()=>true,policy:{validate:policy.validate.bind(policy),connect:async()=>{const socket=connect((fixture.address()as{port:number}).port,'127.0.0.1');await once(socket,'connect');return socket;}}});
  wss.on('connection',(ws,req)=>{if(req.url==='/api/native/desktop-session')gateway.attachHost(ws,{authorization:req.headers.authorization,origin:req.headers.origin});else if(req.headers['sec-websocket-protocol']===NATIVE_SESSION_PROTOCOL)gateway.attachClient(ws,{nativeHeader:req.headers['x-cloustra-native-session'],authorized:()=>authorized});else network!.attach(ws,'fixture');});
  const configPath=join(dir,'native-browser.json');await writeFile(configPath,JSON.stringify({token,endpoint:home.replace('http:','ws:')+'api/native/desktop-browser'}),{mode:0o600});
  const config=join(dir,'fixture.json');await writeFile(config,JSON.stringify({profile:join(dir,'profile'),configPath,home}));
  const env={...process.env};for(const key of ['ELECTRON_RUN_AS_NODE','NODE_OPTIONS','NODE_PATH','NODE_TEST_CONTEXT'])delete env[key];
  child=spawn(require('../native/desktop/node_modules/electron'),['native/desktop/test/session-render-driver.mjs',config],{env,stdio:['ignore','pipe','pipe']});let output='',errors='';child.stdout!.on('data',d=>output+=d);child.stderr!.on('data',d=>errors=(errors+d).slice(-5000));timer=setTimeout(()=>child?.kill(),35000);
  const [code]=await once(child,'exit');expect(code,errors+'\n'+output).toBe(0);expect(output,errors).toContain('native-session-render:passed');expect(incremental,'HTML must execute before the original response finishes').toBe(true);
 }finally{clearTimeout(timer);child?.kill();gateway.close();network?.close();for(const ws of wss.clients)ws.terminate();wss.close();fixture.closeAllConnections();server.closeAllConnections();await Promise.all([new Promise<void>(r=>fixture.close(()=>r())),new Promise<void>(r=>server.close(()=>r()))]);await rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});}
},45000);
