// Legacy wire format is exercised only against a disposable fixture.
import {desktopError,type ZCodeOwner} from '../../../src/server/zcode-desktop.js';
import {createHash} from 'node:crypto';
import {createConnection} from 'node:net';
import {join} from 'node:path';
import {lstatSync,readFileSync} from 'node:fs';
import {z} from 'zod';

 const checkPrivate=(path:string,kind:'dir'|'file'|'socket')=>{
  const s=lstatSync(path);
  if(!(kind==='dir'?s.isDirectory():kind==='file'?s.isFile():s.isSocket())||
    process.platform!=='win32'&&(s.uid!==process.getuid!()||(s.mode&0o077)!==0))throw desktopError('SETUP');
 };

function bindingReceipt(home:string,binding:string,cwd:string,requestId:string){
 const root=join(home,'.zcode','cloustra-desktop');
 const key=createHash('sha256').update(JSON.stringify([binding,cwd,requestId])).digest('hex');
 const file=join(root,key+'.receipt');
 checkPrivate(root,'dir');checkPrivate(file,'file');
 if(lstatSync(file).size>140)throw desktopError('SESSION');
 return readFileSync(file,'utf8');
}
function endpoint(home:string){
 const root=join(home,'.zcode','cloustra-desktop'),file=join(root,'current');
 checkPrivate(root,'dir');checkPrivate(file,'file');
 const instance=z.string().uuid().parse(readFileSync(file,'utf8'));
 if(process.platform==='win32')return '\\\\.\\pipe\\cloustra-zcode-'+instance;
 const address=join(root,instance.slice(0,12)+'.sock');
 checkPrivate(address,'socket');
 return address;
}
function desktopInstalled(home:string){
 try{return !!endpoint(home);}catch{return false;}
}
const reply=z.discriminatedUnion('ok',[
 z.object({ok:z.literal(true),data:z.unknown()}),
 z.object({ok:z.literal(false),code:z.enum(['PROJECT','SESSION','DENIED','BUSY','FAILED']),delivery:z.enum(['not-sent','unknown'])})
]);

/** One request per local connection. Once written, a disconnect is ambiguous. */
function desktopCall(home:string,body:{op:string;[key:string]:unknown},check=()=>{}):Promise<unknown>{
 return new Promise((resolve,reject)=>{
  let address;
  try{address=endpoint(home);}catch{return reject(desktopError('SETUP'));}
  let sent=false,done=false,input='';
  const socket=createConnection(address);
  const finish=(error:unknown,data?:unknown)=>{
   if(done)return;
   done=true;socket.destroy();clearTimeout(timer);
   if(error)reject(error);else resolve(data);
  };
  const lost=()=>finish(desktopError('SETUP',sent));
  const timer=setTimeout(lost,body.op==='status'?6000:25000);
  socket.once('error',lost).once('close',lost);
  socket.once('connect',()=>{
   try{
    const msg=JSON.stringify({...body,v:1})+'\n';
    check();
    socket.write(msg);sent=true;
   }catch(e){finish(Object.assign(e instanceof Error?e:desktopError('FAILED'),{delivery:'not-sent'}));}
  });
  socket.setEncoding('utf8');
  socket.on('data',chunk=>{
   input+=chunk;
   if(input.length>512*1024)return lost();
   if(!input.includes('\n'))return;
   try{
    const result=reply.parse(JSON.parse(input));
    if(result.ok)finish(null,result.data);
    else finish(desktopError(result.code,result.delivery==='unknown'));
   }catch{lost();}
  });
 });
}

export function fixtureOwner(home:string):ZCodeOwner{
 return {
  available:()=>desktopInstalled(home),
  recover:(binding,cwd,requestId)=>bindingReceipt(home,binding,cwd,requestId),
  request:(body,check)=>desktopCall(home,body,check)
 };
}
