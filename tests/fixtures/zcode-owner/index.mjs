// Local-only transport. Nothing from the wire can select a plugin API method,
// read arbitrary history, approve a prompt, or change the permission mode.
import {createServer} from 'node:net';
import {chmodSync,lstatSync,mkdirSync,readFileSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {once} from 'node:events';

const methods=new Set(['status','create','send','wait','stop','open','state']);
const codes=new Set(['PROJECT','SESSION','DENIED','BUSY','FAILED']);

export async function listen(home,handle){
 const folder=join(home,'.zcode','cloustra-desktop');
 mkdirSync(folder,{recursive:true,mode:0o700});
 const local=process.platform!=='win32',dir=lstatSync(folder);
 if(!dir.isDirectory()||local&&(dir.uid!==process.getuid()||(dir.mode&0o077)!==0))throw Error('Private directory required');
 const instance=randomUUID(),pointer=join(folder,'current');
 const endpoint=local?join(folder,instance.slice(0,12)+'.sock'):'\\\\.\\pipe\\cloustra-zcode-'+instance;
 if(local&&Buffer.byteLength(endpoint)>102)throw Error('Socket path too long');
 const peers=new Set();
 const server=createServer(socket=>{
  peers.add(socket);
  socket.once('close',()=>peers.delete(socket));
  socket.on('error',()=>socket.destroy());
  socket.setTimeout(35000,()=>socket.destroy());
  let input='',started=false;
  socket.setEncoding('utf8');
  socket.on('data',async chunk=>{
   if(started)return;
   input+=chunk;
   if(input.length>512*1024)return socket.destroy();
   if(!input.includes('\n'))return;
   started=true;
   try{
    const request=JSON.parse(input);
    if(request?.v!==1||!methods.has(request.op))return socket.destroy();
    // Only retain a recovery receipt on first binding. A lost socket must
    // never require re-submitting a prompt. No message text is stored.
    const {binding,...payload}=request;
    if(binding!==undefined&&(!['create','send'].includes(request.op)||
      typeof binding!=='string'||!/^sess_[a-zA-Z0-9_-]{1,128}$/.test(binding)))return socket.destroy();
    const data=await handle(payload);
    if(binding&&data?.id){
     const key=createHash('sha256').update(JSON.stringify([binding,request.cwd,request.requestId])).digest('hex');
     try{writeFileSync(join(folder,key+'.receipt'),data.id,{flag:'wx',mode:0o600});}
     catch{/* Return the desktop's real result even when recovery storage is full. */}
    }
    socket.end(JSON.stringify({ok:true,data})+'\n');
   }catch(err){
    const denied=['not-granted','forbidden','not-declared'].includes(err?.code);
    const code=denied?'DENIED':codes.has(err?.code)?err.code:'FAILED';
    socket.end(JSON.stringify({ok:false,code,delivery:denied||err?.delivery==='not-sent'?'not-sent':'unknown'})+'\n');
   }
  });
 });
 try{
  server.listen(endpoint);await once(server,'listening');
  if(local)chmodSync(endpoint,0o600);
  const temp=join(folder,instance+'.tmp');
  writeFileSync(temp,instance,{mode:0o600,flag:'wx'});
  renameSync(temp,pointer);
 }catch(error){server.close();throw error;}
 return async()=>{
  try{if(readFileSync(pointer,'utf8')===instance)unlinkSync(pointer);}catch{}
  for(const socket of peers)socket.destroy();
  await new Promise(resolve=>server.close(resolve));
 };
}
