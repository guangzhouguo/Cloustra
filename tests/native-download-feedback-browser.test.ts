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
import {NativeNetworkGateway} from '../src/server/native-browser/network-gateway';
import {BrowserNetworkPolicy} from '../src/server/browser/network';
const require=createRequire(import.meta.url);

it('a connected console download shows its receipt instead of leaving an empty foreground tab',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'cloustra-download-feedback-'));
 let network:NativeNetworkGateway|undefined,child:ReturnType<typeof spawn>|undefined,timer:ReturnType<typeof setTimeout>|undefined;
 const uploads=new Map<string,{name:string,bytes:Buffer[]}>();let downloads=0;
 const file=Buffer.from('original attachment bytes');
 const site=createServer((req,res)=>{
  if(req.url==='/download'){res.writeHead(302,{Location:'/archive.zip'});res.end();return;}
  if(req.url==='/archive.zip'){
   downloads++;res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Disposition':'attachment; filename="archive.zip"','Content-Length':file.length});
   res.write(file.subarray(0,5));setTimeout(()=>res.end(file.subarray(5)),300);return;
  }
  res.writeHead(200,{'Content-Type':'text/html'});res.end('<title>Ordinary website</title><input value="keep website">');
 });
 const home=createServer(async(req,res)=>{
  const path=req.url??'';res.setHeader('Content-Type','application/json');
  if(path==='/api/bootstrap'){res.end(JSON.stringify({csrfToken:'fixture'}));return;}
  if(path.startsWith('/api/upload-transfers')){
   const chunks:Buffer[]=[];for await(const part of req)chunks.push(part);const bytes=Buffer.concat(chunks);
   if(path==='/api/upload-transfers'){const meta=JSON.parse(bytes.toString());uploads.set(meta.id,{name:meta.name,bytes:[]});res.end(JSON.stringify({status:'uploading',nextIndex:0}));return;}
   const record=uploads.get(path.split('/')[3])!;
   if(path.endsWith('/complete')){res.end(JSON.stringify({status:'complete',savedPath:'/host/Downloads/Cloustra/'+record.name}));return;}
   record.bytes.push(bytes);res.end(JSON.stringify({receivedBytes:Buffer.concat(record.bytes).length}));return;
  }
  res.setHeader('Content-Type','text/html');res.end('<!doctype html><title>Guo console fixture</title><input id="draft" value="keep console"><a id="download" href="http://download.test/download" target="_blank" rel="noopener noreferrer">Download</a>');
 });
 const wss=new WebSocketServer({server:home});
 try{
  site.listen(0,'127.0.0.1');home.listen(0,'127.0.0.1');await Promise.all([once(site,'listening'),once(home,'listening')]);
  const policy=new BrowserNetworkPolicy(['http://download.test'],{lookup:async()=>[{address:'127.0.0.1',family:4}]});
  network=new NativeNetworkGateway({authorized:()=>true,policy:{validate:policy.validate.bind(policy),connect:async()=>{const socket=connect((site.address()as{port:number}).port,'127.0.0.1');await once(socket,'connect');return socket;}}});
  wss.on('connection',ws=>network!.attach(ws,'download-fixture'));
  const origin=`http://127.0.0.1:${(home.address()as{port:number}).port}/`,config=join(dir,'fixture.json');
  await writeFile(config,JSON.stringify({profile:join(dir,'profile'),home:origin,carrier:origin.replace('http:','ws:')}));
  const env={...process.env};for(const key of ['ELECTRON_RUN_AS_NODE','NODE_OPTIONS','NODE_PATH','NODE_TEST_CONTEXT'])delete env[key];
  child=spawn(require('../native/desktop/node_modules/electron'),['native/desktop/test/download-feedback-driver.mjs',config],{env,stdio:['ignore','pipe','pipe']});
  let stdout='',stderr='';child.stdout!.on('data',d=>stdout+=d);child.stderr!.on('data',d=>stderr=(stderr+d).slice(-5000));timer=setTimeout(()=>child?.kill(),30000);
  const [code]=await once(child,'exit');expect(code,stderr+'\n'+stdout).toBe(0);expect(stdout).toContain('download-feedback:passed');
  expect(downloads,'one request per click; feedback must not replay downloads').toBe(4);expect(uploads.size).toBe(3);
  for(const upload of uploads.values())expect(Buffer.concat(upload.bytes)).toEqual(file);
 }finally{clearTimeout(timer);child?.kill();network?.close();for(const ws of wss.clients)ws.terminate();wss.close();site.closeAllConnections();home.closeAllConnections();await Promise.all([new Promise<void>(r=>site.close(()=>r())),new Promise<void>(r=>home.close(()=>r()))]);await rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});}
},40000);
