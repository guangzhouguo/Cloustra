import {createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import {createServer,createConnection,type Socket} from 'node:net';
import {closeSync,lstatSync,mkdirSync,openSync,readFileSync,realpathSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {z} from 'zod';
import {localWorkspacePath} from './adapters/antigravity.js';
import type {AgentApiCommand} from './antigravity-agentapi.js';
import {sessionAgents} from '../shared/agent-workspace.js';
import {antigravityModelIds} from '../shared/antigravity-models.js';

// An enabled Antigravity sidecar owns the CLI environment. Only this narrow
// protocol crosses the per-user local socket. No HTTP listener, app credentials,
// arbitrary CLI arguments, paths to executables, or raw CLI output.
const id=z.string().regex(sessionAgents.antigravity.sourceId);
const prompt=z.string().min(1).max(32768).refine(s=>!!s.trim()&&!s.includes('\0'));
const model=z.enum(antigravityModelIds).optional();
// A worker can outlive a Cloustra update. Negotiate support for named models
// without changing the handshake when an older client connects.
const catalogVersion='models-v1';
const command=z.discriminatedUnion('op',[
  z.object({op:z.literal('status')}).strict(),
  z.object({op:z.literal('new'),text:prompt,title:z.string().max(200).optional(),model}).strict(),
  z.object({op:z.literal('send'),id,text:prompt,model}).strict(),
]);
export type SidecarCommand=z.infer<typeof command>;
type Run=(args:AgentApiCommand,expectedCwd?:string)=>Promise<{id:string;workspaceUri?:string}>;
type Response={workspace:string;id?:string;modelIds?:boolean};
const random=()=>randomBytes(32).toString('hex');
const hex=/^[0-9a-f]{64}$/;
const sign=(key:string,data:string)=>createHmac('sha256',key).update(data).digest('hex');
const matches=(actual:string,expected:string)=>typeof actual==='string'&&hex.test(actual)&&timingSafeEqual(Buffer.from(actual),Buffer.from(expected));
const directory=(home:string)=>join(home,'.cloustra-antigravity');
const channel=(dir:string,instance:string)=>process.platform==='win32'
  ?'\\\\.\\pipe\\cloustra-ag-'+instance:join(dir,instance.slice(0,16)+'.sock');
const lease=(dir:string)=>join(dir,'sidecar.json');
function owned(path:string,folder:boolean){
  const stat=lstatSync(path);
  return (folder?stat.isDirectory():stat.isFile()&&stat.nlink===1&&stat.size<2048)&&realpathSync(path)===path&&
    (process.platform==='win32'||stat.uid===process.getuid?.()&&!(stat.mode&0o077));
}
function readLease(dir:string){
  if(!owned(dir,true)||!owned(lease(dir),false))throw Error();
  const {instance,key}=JSON.parse(readFileSync(lease(dir),'utf8'));
  if(typeof instance!=='string'||!hex.test(instance)||typeof key!=='string'||!hex.test(key))throw Error();
  return {instance,key};
}
function workspace(uri:string|undefined){
  const path=localWorkspacePath(JSON.stringify([uri]));
  if(!path||realpathSync(path)!==path||!lstatSync(path).isDirectory())throw Error();
  return path;
}
function lines(socket:Socket,receive:(value:any)=>void){
  let data='';
  socket.setEncoding('utf8');
  socket.on('data',chunk=>{
    data+=chunk;
    if(data.length>240000){socket.destroy();return;}
    const i=data.indexOf('\n');
    if(i<0)return;
    try{
      if(i!==data.length-1)throw Error();
      const value=JSON.parse(data.slice(0,i));
      data='';
      receive(value);
    }catch{socket.destroy();}
  });
  socket.on('error',()=>socket.destroy());
}
const write=(socket:Socket,value:unknown)=>socket.write(JSON.stringify(value)+'\n');
const failure=(unknown:boolean)=>Object.assign(Error(unknown?'未确认发送结果，请刷新会话后核对。':'Antigravity 未连接。'),
  {status:unknown?502:409,delivery:unknown?'unknown':'not-sent'});

// Mutual proof is scoped to one worker lifetime and one fresh socket. In
// particular, a stale Windows pipe name cannot collect a new prompt.
export async function sidecarCall(home:string,request:SidecarCommand,check=()=>{},expectedWorkspace?:string):Promise<Response>{
  let sent=false;
  try{
    const dir=directory(home),{instance,key}=readLease(dir);
    const input=command.parse(request);
    if(input.op!=='status'&&!expectedWorkspace)throw Error();
    return await new Promise<Response>((resolve,reject)=>{
      const socket=createConnection(channel(dir,instance)),nonce=random();
      let authenticated=false;
      socket.on('connect',()=>write(socket,{nonce,catalog:catalogVersion}));
      socket.setTimeout(input.op==='status'?2000:30000,()=>socket.destroy());
      socket.on('close',()=>reject(failure(sent)));
      lines(socket,message=>{
        if(!authenticated){
          const {challenge,uri,proof,catalog}=message;
          const extended=catalog===catalogVersion;
          const signed=extended?[nonce,challenge,uri,catalog]:[nonce,challenge,uri];
          if(typeof challenge!=='string'||!hex.test(challenge)||typeof uri!=='string'||
             !matches(proof,sign(key,JSON.stringify(signed))))throw Error();
          const cwd=workspace(uri);
          if(expectedWorkspace!==undefined&&cwd!==expectedWorkspace)throw Error();
          if(input.op==='status'){resolve({workspace:cwd,modelIds:extended});socket.end();return;}
          if(!extended&&input.model&&!['flash_lite','flash','pro'].includes(input.model))throw Error();
          check();
          authenticated=true;
          sent=true;
          write(socket,{input,proof:sign(key,JSON.stringify([challenge,nonce,input]))});
          return;
        }
        if(message.error==='not-sent'){sent=false;reject(failure(false));}
        else if(!message.error&&expectedWorkspace&&id.safeParse(message.id).success)resolve({workspace:expectedWorkspace,id:message.id});
        else reject(failure(true));
        socket.end();
      });
    });
  }catch{throw failure(sent);}
}

export async function listenSidecar(home:string,uri:string,run:Run,available:()=>boolean){
  const cwd=workspace(uri),dir=directory(home),instance=random(),key=random();
  mkdirSync(dir,{recursive:true,mode:0o700});
  if(!owned(dir,true)||!available())throw Error('Antigravity unavailable');
  const sockets=new Set<Socket>(),busy=new Set<string>();
  const server=createServer(socket=>{
    sockets.add(socket);
    socket.on('close',()=>sockets.delete(socket));
    socket.setTimeout(32000,()=>socket.destroy());
    let nonce='',used=false;
    const challenge=random();
    lines(socket,message=>{
      if(used||!available()||readLease(dir).instance!==instance||workspace(uri)!==cwd)throw Error();
      if(!nonce){
        if(typeof message.nonce!=='string'||!hex.test(message.nonce))throw Error();
        nonce=message.nonce;
        const catalog=message.catalog===catalogVersion?catalogVersion:undefined;
        const signed=catalog?[nonce,challenge,uri,catalog]:[nonce,challenge,uri];
        write(socket,{uri,challenge,catalog,proof:sign(key,JSON.stringify(signed))});
        return;
      }
      used=true;
      if(!matches(message.proof,sign(key,JSON.stringify([challenge,nonce,message.input]))))throw Error();
      const input=command.parse(message.input);
      if(input.op==='status')throw Error();
      const target=input.op==='send'?input.id:undefined;
      if(target&&busy.has(target)){socket.end('{"error":"not-sent"}\n');return;}
      if(target)busy.add(target);
      void (async()=>{
        let started=false;
        try{
          if(target){
            // Only this worker's reviewed workspace can scope the metadata
            // selection. No client argument or new wire field overrides it.
            const meta=await run({op:'metadata',id:target},cwd);
            if(meta.id!==target||workspace(meta.workspaceUri)!==cwd)throw Error();
          }
          if(socket.destroyed||!available()||readLease(dir).instance!==instance||workspace(uri)!==cwd)throw Error();
          started=true;
          const result=await run(input);
          if(target&&result.id!==target)throw Error();
          write(socket,{id:id.parse(result.id)});
        }catch(cause){
          write(socket,{error:started&&(cause as {delivery?:string})?.delivery!=='not-sent'?'unknown':'not-sent'});
        }finally{
          if(target)busy.delete(target);
          socket.end();
        }
      })();
    });
  });
  server.maxConnections=16;
  const close=()=>{
    for(const socket of sockets)socket.destroy();
    server.close();
    try{if(readLease(dir).instance===instance)unlinkSync(lease(dir));}catch{/* Already stopped. */}
  };
  await new Promise<void>((resolve,reject)=>{
    server.once('error',reject);
    server.listen(channel(dir,instance),resolve);
  });
  const tmp=join(dir,instance+'.tmp');
  let fd:number|undefined;
  try{
    fd=openSync(tmp,'wx',0o600);
    try{writeFileSync(fd,JSON.stringify({instance,key}));}
    finally{closeSync(fd);}
    renameSync(tmp,lease(dir));
  }catch(error){
    if(fd!==undefined)try{unlinkSync(tmp);}catch{/* Preserve the publication error. */}
    close();
    throw error;
  }
  return close;
}
