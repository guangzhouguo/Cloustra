import {execFile} from 'node:child_process';
import {createServer,type Socket} from 'node:net';
import {join} from 'node:path';
import {Writable} from 'node:stream';
import WebSocket,{createWebSocketStream} from 'ws';

const protocol='cloustra.ssh.v1';
const frameLimit=65536;
type Registration={id:string;origin:string;keyPath:string};
type Failure='upgrade'|'challenge'|'proof'|'stream'|'timeout'|'network';

// Only the device, endpoint and key of a validated enrollment enter this adapter.
// The server never chooses a signing namespace, key file, SSH port or destination.
export function openSshWss(enrollment:Registration, signal:AbortSignal, ready:(port:number)=>void,
                           failed:(reason:Failure,status?:number)=>void) {
  signal.throwIfAborted();
  const {id,origin,keyPath}=enrollment;
  const site=new URL(origin);
  if(site.protocol!=='https:' || site.origin!==origin || site.port || !/^[a-f0-9-]{36}$/.test(id))
    throw Error('Invalid WSS enrollment');
  const endpoint='wss://'+site.host+'/api/hub/ssh';
  const ws=new WebSocket(endpoint,protocol,{
    headers:{'X-Cloustra-Device':id},perMessageDeflate:false,agent:false,followRedirects:false,
    handshakeTimeout:9000,maxPayload:frameLimit,rejectUnauthorized:true,
  });
  let stage:'challenge'|'signing'|'proof'|'stream'|'closed'='challenge';
  let peer:Socket|undefined;
  const listener=createServer();
  const lifetime=new AbortController();
  const deadline=setTimeout(()=>fail('timeout'),15000);
  function close(){
    if(stage==='closed')return;
    stage='closed';
    clearTimeout(deadline);
    signal.removeEventListener('abort',close);
    lifetime.abort();
    listener.close();
    peer?.destroy();
    ws.terminate();
  }
  function fail(reason:Failure,status?:number){
    if(stage==='closed')return;
    close();
    failed(reason,status);
  }
  signal.addEventListener('abort',close,{once:true});
  listener.on('error',()=>fail('stream'));
  ws.on('unexpected-response',(_req,response)=>{
    response.destroy();
    fail('upgrade',response.statusCode);
  });
  ws.on('error',()=>fail('network'));
  ws.on('close',code=>fail(stage==='proof'?'proof':'stream',code));
  ws.on('message',(bytes,binary)=>{
    if(stage==='closed')return;
    if(stage==='stream'){
      if(!binary)fail('stream');
      return;
    }
    if(binary || !Buffer.isBuffer(bytes) || bytes.length>1024 || ws.protocol!==protocol)return fail('challenge');
    const text=bytes.toString('utf8');
    if(stage==='challenge'){
      let nonce:unknown;
      try{nonce=JSON.parse(text).nonce;}catch{return fail('challenge');}
      // Match the exact v1 wire image, including the audience. Sign original bytes once.
      if(typeof nonce!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(nonce)||
          Buffer.from(nonce,'base64url').toString('base64url')!==nonce||
          text!==JSON.stringify({type:'challenge',protocol,device:id,aud:endpoint,nonce}))return fail('challenge');
      stage='signing';
      const executable=process.platform==='win32'?join(process.env.SystemRoot||'C:\\Windows','System32','OpenSSH','ssh-keygen.exe'):'/usr/bin/ssh-keygen';
      const signer=execFile(executable,['-Y','sign','-q','-n','cloustra-ssh-wss-v1','-f',keyPath],
        {signal:lifetime.signal,timeout:4500,windowsHide:true,maxBuffer:2048,encoding:'utf8',
         env:{...process.env,SSH_ASKPASS_REQUIRE:'never'}},(error,signature)=>{
          if(stage==='closed')return;
          if(error || stage!=='signing' || ws.readyState!==WebSocket.OPEN)return fail('proof');
          stage='proof';
          ws.send(signature,err=>{if(err)fail('proof');});
        });
      signer.stdin?.on('error',()=>fail('proof'));
      signer.stdin?.end(bytes);
      return;
    }
    if(stage!=='proof' || text!=='{"type":"ready"}')return fail('proof');
    stage='stream';
    // Start buffering immediately: the SSH banner may follow ready in the same TLS read.
    const incoming=createWebSocketStream(ws);
    incoming.on('error',()=>fail('stream'));
    listener.on('connection',socket=>{
      if(peer || stage!=='stream'){socket.destroy();return;}
      peer=socket;
      listener.close();
      clearTimeout(deadline);
      socket.on('error',()=>fail('stream'));
      socket.once('close',()=>fail('stream'));
      const outgoing=new Writable({
        write(chunk:Buffer,_encoding,done){
          let offset=0;
          function send(err?:Error){
            if(err || offset>=chunk.length)return done(err);
            if(ws.readyState!==WebSocket.OPEN)return done(Error('WSS closed'));
            const data=chunk.subarray(offset,offset+frameLimit);
            offset+=data.length;
            ws.send(data,{binary:true},send);
          }
          send();
        },
      });
      outgoing.on('error',()=>fail('stream'));
      incoming.pipe(socket).pipe(outgoing);
    });
    listener.listen({host:'127.0.0.1',port:0,signal:lifetime.signal},()=>{
      const address=listener.address();
      if(stage==='stream' && address && typeof address==='object')ready(address.port);
      else fail('stream');
    });
  });
}
