import {createServer,createConnection,type Socket} from 'node:net';
import {mkdir,readFile,writeFile,chmod,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash,randomBytes,timingSafeEqual} from 'node:crypto';
import {privatePath} from '../../../shared/private-files.mjs';
import type {StandaloneChromiumSource} from './source.js';

export type BrowserControlCommand='start'|'status'|'stop';
const commandValid=(value:unknown):value is BrowserControlCommand=>value==='start'||value==='status'||value==='stop';
const configPath=(dataDir:string)=>join(dataDir,'browser','control.json');
/** Local CLI only. OS socket permissions are the authority; no CDP or remote API. */
export async function startBrowserControl(dataDir:string,source:StandaloneChromiumSource){
 if(process.platform==='win32')return startWindowsBrowserControl(dataDir,source);
 const hash=createHash('sha256').update(resolve(dataDir)).digest('hex').slice(0,20),directory=join(tmpdir(),`butler-browser-${process.getuid?.()??'user'}`),path=join(directory,hash+'.sock');
 await mkdir(directory,{recursive:true,mode:0o700});await chmod(directory,0o700);await mkdir(join(dataDir,'browser'),{recursive:true,mode:0o700});
 // A second live owner must fail, never unlink its socket or stop its browser.
 const live=await new Promise<boolean>(resolve=>{const s=createConnection(path);s.once('connect',()=>{s.destroy();resolve(true);});s.once('error',()=>resolve(false));s.setTimeout(1000,()=>{s.destroy();resolve(true);});});
 if(live)throw Error('Browser CLI control is already running');await rm(path,{force:true});
 const sockets=new Set<Socket>();let tail:Promise<unknown>=Promise.resolve();
 const server=createServer(socket=>{sockets.add(socket);socket.once('close',()=>sockets.delete(socket));socket.setTimeout(15000,()=>socket.destroy());let input='';
  socket.on('data',bytes=>{input+=bytes.toString('utf8');if(Buffer.byteLength(input)>1024){socket.destroy();return;}if(!input.includes('\n'))return;socket.removeAllListeners('data');
   let command:unknown;try{command=JSON.parse(input.trim()).command;}catch{socket.end(JSON.stringify({ok:false,error:'Invalid CLI command'})+'\n');return;}
   if(!commandValid(command)){socket.end(JSON.stringify({ok:false,error:'Invalid CLI command'})+'\n');return;}
   const work=tail.catch(()=>{}).then(async()=>{if(command==='start')await source.start();else if(command==='stop')await source.close();return source.status();});tail=work;
   void work.then(status=>socket.end(JSON.stringify({ok:true,status})+'\n'),()=>socket.end(JSON.stringify({ok:false,error:'Browser lifecycle operation failed; see host diagnostics'})+'\n'));
  });
 });
 await new Promise<void>((done,reject)=>{server.once('error',reject);server.listen(path,()=>{server.off('error',reject);done();});});await chmod(path,0o600);
 await writeFile(configPath(dataDir),JSON.stringify({version:1,path}),{mode:0o600});
 return {async close(){for(const socket of sockets)socket.destroy();await new Promise<void>(r=>server.close(()=>r()));await tail.catch(()=>{});await rm(path,{force:true});await rm(configPath(dataDir),{force:true});}};
}
export async function requestBrowserControl(dataDir:string,command:BrowserControlCommand):Promise<ReturnType<StandaloneChromiumSource['status']>>{
 if(!commandValid(command))throw Error('Use start, status or stop');const config=JSON.parse(await readFile(configPath(dataDir),'utf8'));
 const windows=process.platform==='win32';
 if(config.version!==1||(!windows&&(typeof config.path!=='string'||config.path.length>103))||windows&&(!privatePath(configPath(dataDir))||config.path?.host!=='127.0.0.1'||!Number.isInteger(config.path?.port)||config.path.port<1024||config.path.port>65535||typeof config.token!=='string'||!/^[a-f0-9]{64}$/.test(config.token)))throw Error('Invalid local browser control');
 return new Promise((resolve,reject)=>{const socket=createConnection(config.path);let input='';const fail=(error:Error)=>{socket.destroy();reject(error);};
  socket.setTimeout(20000,()=>fail(Error('Browser CLI control timed out')));socket.once('error',fail);socket.once('connect',()=>socket.write(JSON.stringify({command,...(windows?{token:config.token}:{})})+'\n'));
  socket.on('data',bytes=>{input+=bytes.toString('utf8');if(input.length>8192){fail(Error('Invalid CLI response'));return;}if(!input.includes('\n'))return;
   try{const value=JSON.parse(input.trim());socket.destroy();if(!value.ok)reject(Error(value.error));else resolve(value.status);}catch{fail(Error('Invalid CLI response'));}
  });socket.once('end',()=>{if(!input.includes('\n'))reject(Error('Browser control closed before response'));});
 });
}

async function startWindowsBrowserControl(dataDir:string,source:StandaloneChromiumSource){
 await mkdir(join(dataDir,'browser'),{recursive:true,mode:0o700});
 const token=randomBytes(32).toString('hex'),clients=new Set<Socket>();
 let tail:Promise<unknown>=Promise.resolve();
 const server=createServer(socket=>{
  clients.add(socket);socket.once('close',()=>clients.delete(socket));socket.on('error',()=>{});socket.setTimeout(15000,()=>socket.destroy());let input='';
  socket.on('data',bytes=>{
   input+=bytes.toString('utf8');if(input.length>1024){socket.destroy();return;}if(!input.includes('\n'))return;socket.removeAllListeners('data');
   let request:any;try{request=JSON.parse(input.trim());}catch{socket.destroy();return;}
   const supplied=Buffer.from(typeof request.token==='string'?request.token:'');
   if(supplied.length!==token.length||!timingSafeEqual(supplied,Buffer.from(token))||!commandValid(request.command)){socket.destroy();return;}
   const work=tail.catch(()=>{}).then(async()=>{if(request.command==='start')await source.start();else if(request.command==='stop')await source.close();return source.status();});tail=work;
   void work.then(status=>socket.end(JSON.stringify({ok:true,status})+'\n'),()=>socket.end(JSON.stringify({ok:false,error:'Browser lifecycle operation failed'})+'\n'));
  });
 });
 await new Promise<void>((done,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',()=>{server.off('error',reject);done();});});
 server.on('error',()=>{});const address=server.address() as import('node:net').AddressInfo;
 await writeFile(configPath(dataDir),JSON.stringify({version:1,path:{host:'127.0.0.1',port:address.port},token}),{mode:0o600});
 return {async close(){for(const socket of clients)socket.destroy();await new Promise<void>(done=>server.close(()=>done()));await tail.catch(()=>{});await rm(configPath(dataDir),{force:true});}};
}
