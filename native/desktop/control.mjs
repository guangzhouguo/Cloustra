import {createServer} from 'node:net';
import {chmod,writeFile,unlink} from 'node:fs/promises';
import {randomBytes,timingSafeEqual} from 'node:crypto';
import {join} from 'node:path';

export async function startControl(directory,handler){
 const windows=process.platform==='win32';
 const token=randomBytes(32).toString('base64url'),path=windows?'\\\\.\\pipe\\cloustra-control-'+randomBytes(16).toString('hex'):join(directory,'control.sock'),descriptor=join(directory,'control.json');
 if(!windows)await unlink(path).catch(()=>{});const clients=new Set();
 const server=createServer(socket=>{
  clients.add(socket);socket.on('close',()=>clients.delete(socket));socket.on('error',()=>{});socket.setTimeout(10000,()=>socket.destroy());
  let data='',handled=false;
  socket.on('data',part=>{if(handled)return;data+=part;if(data.length>2048){socket.destroy();return;}if(!data.includes('\n'))return;handled=true;
   void(async()=>{
    try{
     const request=JSON.parse(data.split('\n')[0]),actual=Buffer.from(typeof request.token==='string'?request.token:'');
     if(actual.length!==token.length||!timingSafeEqual(actual,Buffer.from(token)))throw Error('Unauthorized');
     if(!['status','tabs','read'].includes(request.command)||request.command==='read'&&(typeof request.id!=='string'||request.id.length>64))throw Error('Unsupported read command');
     socket.end(JSON.stringify(await handler(request.command,request.id))+'\n');
    }catch(e){socket.end(JSON.stringify({error:e.message})+'\n');}
   })();
  });
 });
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(path,resolve);});if(!windows)await chmod(path,0o600);await writeFile(descriptor,JSON.stringify({path,token}),{mode:0o600});await chmod(descriptor,0o600);
 return async()=>{for(const socket of clients)socket.destroy();await new Promise(r=>server.close(r));if(!windows)await unlink(path).catch(()=>{});await unlink(descriptor).catch(()=>{});};
}
