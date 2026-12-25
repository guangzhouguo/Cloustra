import {afterAll,beforeAll,expect,it} from 'vitest';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import {request,type Server} from 'node:https';
import {once} from 'node:events';
import {pathToFileURL} from 'node:url';
import {connect} from 'node:net';

let dir:string,server:Server,port:number;
const files:Record<string,Buffer>={};
const origin='https://probe.example';
const initialize={jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'https-probe-test',version:'1'}}};
const accept='application/json, text/event-stream';

beforeAll(async()=>{
 dir=mkdtempSync(join(tmpdir(),'uw-chat-probe-tls-'));
 const openssl=(command:string,...args:string[])=>execFileSync('openssl',[command,...(['req','x509'].includes(command)?['-sha256']:[]),...args],{cwd:dir,stdio:['ignore','ignore','pipe']});
 writeFileSync(join(dir,'extensions.cnf'),'[req]\ndistinguished_name=dn\n[dn]\nCN=fixture\n[ca]\nbasicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign\n[server]\nbasicConstraints=CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:localhost\n[client]\nbasicConstraints=CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=clientAuth\nsubjectAltName=DNS:mtls.prod.connectors.openai.com\n[wildcard]\nbasicConstraints=CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=clientAuth\nsubjectAltName=DNS:*.prod.connectors.openai.com\n[wrong]\nbasicConstraints=CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=clientAuth\nsubjectAltName=DNS:other.example\n');
 for(const name of ['root','ca','server','client','wrong','wildcard','rootclient','untrusted']){
  openssl('genpkey','-algorithm','EC','-pkeyopt','ec_paramgen_curve:P-256','-pkeyopt','ec_param_enc:named_curve','-out',`${name}.key`);
  openssl('req','-new','-key',`${name}.key`,'-subj',`/CN=fixture-${name}`,'-out',`${name}.csr`);
  if(name==='root'||name==='untrusted')openssl('req','-x509','-new','-key',`${name}.key`,'-subj',`/CN=fixture-${name}`,'-days','1','-out',`${name}.crt`,'-config','extensions.cnf','-extensions','ca');
  else if(name==='ca')openssl('x509','-req','-in','ca.csr','-CA','root.crt','-CAkey','root.key','-set_serial','1','-days','1','-out','ca.crt','-extfile','extensions.cnf','-extensions','ca');
  else if(name==='rootclient')openssl('x509','-req','-in','rootclient.csr','-CA','root.crt','-CAkey','root.key','-set_serial','6','-days','1','-out','rootclient.crt','-extfile','extensions.cnf','-extensions','client');
  else openssl('x509','-req','-in',`${name}.csr`,'-CA','ca.crt','-CAkey','ca.key','-set_serial',String(name==='server'?2:name==='client'?3:name==='wrong'?4:5),'-days','1','-out',`${name}.crt`,'-extfile','extensions.cnf','-extensions',name);
  for(const ext of ['key','crt'])files[`${name}.${ext}`]=readFileSync(join(dir,`${name}.${ext}`));
 }
 const modulePath=pathToFileURL(resolve('diagnostics/uw-ordinary-chat/https.mjs')).href;
 const {createHttpsProbe}=await import(modulePath);
 server=createHttpsProbe({key:files['server.key'],cert:Buffer.concat([files['server.crt'],files['ca.crt']]),clientCa:files['ca.crt'],clientRootCa:files['root.crt'],publicOrigin:origin});
 server.listen(0,'127.0.0.1');await once(server,'listening');port=(server.address() as {port:number}).port;
},10000);
afterAll(async()=>{if(server){server.closeAllConnections();await new Promise<void>((done,reject)=>server.close(error=>error?reject(error):done()));}if(dir)rmSync(dir,{recursive:true,force:true});});

function send(body:unknown,options:{client?:'client'|'wrong'|'wildcard'|'rootclient'|'server'|'untrusted'|'none';method?:string;path?:string;headers?:Record<string,string>;raw?:string}={}){
 const client=options.client??'client',raw=options.raw??JSON.stringify(body);
 return new Promise<{status:number;headers:Record<string,unknown>;body:string}>((done,reject)=>{
  const req=request({hostname:'127.0.0.1',port,servername:'localhost',ca:files['root.crt'],...(client==='none'?{}:{key:files[`${client}.key`],cert:Buffer.concat([files[`${client}.crt`],files['ca.crt']])}),agent:false,method:options.method??'POST',path:options.path??'/mcp',headers:{Host:'probe.example',Accept:accept,'Content-Type':'application/json',...options.headers}},res=>{
   let text='';res.on('data',chunk=>text+=chunk);res.on('error',reject);res.on('end',()=>done({status:res.statusCode!,headers:res.headers,body:text}));
  });req.on('error',reject);req.end(raw);
 });
}

it('never serves the probe without a trusted client-auth certificate',async()=>{
 for(const client of ['none','untrusted','server'] as const)await expect(send(initialize,{client})).rejects.toThrow();
 for(const client of ['wrong','wildcard','rootclient'] as const){const wrong=await send(initialize,{client});expect(wrong.status).toBe(403);expect(wrong.body).not.toContain('fixture');}
});

it('reclaims a connection whose TLS handshake never completes',async()=>{
 const socket=connect({host:'127.0.0.1',port});
 try{
  await once(socket,'connect');socket.write(Buffer.from([0x16]));
  await once(socket,'close',{signal:AbortSignal.timeout(7000)});
  expect((await send(initialize)).status).toBe(200);
 }finally{socket.destroy();}
},10000);

it('supports a stateless MCP lifecycle and returns only the existing inert diagnostic',async()=>{
 const started=await send(initialize);expect(started.status).toBe(200);expect(JSON.parse(started.body).result.protocolVersion).toBe('2025-06-18');
 expect(started.headers['mcp-session-id']).toBeUndefined();
 const notified=await send({jsonrpc:'2.0',method:'notifications/initialized'});expect(notified.status).toBe(202);expect(notified.body).toBe('');
 const listed=await send({jsonrpc:'2.0',id:2,method:'tools/list',params:{_meta:{progressToken:'discover'}}});
 expect(JSON.parse(listed.body).result.tools.map((tool:{name:string})=>tool.name)).toEqual(['uw_open_chat_probe']);
 const opened=await send({jsonrpc:'2.0',id:3,method:'tools/call',params:{name:'uw_open_chat_probe',arguments:{}}});expect(JSON.parse(opened.body).result.structuredContent).toEqual({status:'not-verified'});
 const resource=await send({jsonrpc:'2.0',id:4,method:'resources/read',params:{uri:'ui://uw-ordinary-chat/probe-v1'}});
 expect(JSON.parse(resource.body).result.contents[0].mimeType).toBe('text/html;profile=mcp-app');expect(resource.body).toContain('创建一次测试会话');
 expect(resource.headers['cache-control']).toBe('no-store');
});

it('rejects cross-origin requests, wrong Host, unknown routes and unsupported transport negotiation',async()=>{
 expect((await send(initialize,{headers:{Origin:'https://other.example'}})).status).toBe(403);
 expect((await send(initialize,{headers:{Host:'other.example'}})).status).toBe(421);
 expect((await send(initialize,{path:'/api/host'})).status).toBe(404);
 expect((await send(initialize,{path:'/mcp?file=/etc/passwd'})).status).toBe(404);
 expect((await send(undefined,{method:'GET'})).status).toBe(405);
 expect((await send(initialize,{headers:{'Content-Type':'text/plain'}})).status).toBe(415);
 expect((await send(initialize,{headers:{Accept:'text/html'}})).status).toBe(406);
 expect((await send(initialize,{headers:{'MCP-Protocol-Version':'unsupported'}})).status).toBe(400);
});

it('bounds malformed and oversized bodies without exposing the input or granting host tools',async()=>{
 const bad=await send(undefined,{raw:'{not-json: "secret-marker"'});expect(bad.status).toBe(400);expect(JSON.parse(bad.body).error.code).toBe(-32700);expect(bad.body).not.toContain('secret-marker');
 const big=await send(undefined,{raw:'secret-marker'.repeat(6000)});expect(big.status).toBe(413);expect(big.body).not.toContain('secret-marker');
 expect((await send([{jsonrpc:'2.0',id:8,method:'ping'}])).status).toBe(400);
 const arbitrary=await send({jsonrpc:'2.0',id:5,method:'tools/call',params:{name:'shell',arguments:{command:'do not run'}}});expect(JSON.parse(arbitrary.body).result.isError).toBe(true);
 expect((await send(initialize)).status).toBe(200);
});

it('limits repeated authenticated requests instead of leaving an unbounded public diagnostic',async()=>{
 let status=200;
 for(let i=0;i<65&&status!==429;i++)status=(await send({jsonrpc:'2.0',id:10+i,method:'ping'})).status;
 expect(status).toBe(429);
});
