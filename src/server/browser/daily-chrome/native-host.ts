import {privatePath,secureDirectory,windowsScript} from '../../../shared/private-files.mjs';
import {z} from 'zod';
import {readFile,stat,lstat,mkdir,writeFile,copyFile,chmod,rename} from 'node:fs/promises';
import {dirname,isAbsolute,join} from 'node:path';
import {randomUUID} from 'node:crypto';
import type {Readable,Writable} from 'node:stream';
import {WebSocket} from 'ws';
import {DAILY_CHROME_LIMITS,DAILY_CHROME_VERSION,dailyChromePacketSchema} from '../../../shared/daily-chrome.js';

/** Chrome's stdio header counts UTF-8 bytes, not JS characters. Allocate at most
 * one bounded body and copy each input byte once, including split headers. */
export class NativeMessageDecoder {
 private header=Buffer.alloc(4);private headerAt=0;private body?:Buffer;private bodyAt=0;private failed=false;
 constructor(private receive:(value:unknown)=>void,private maxBytes:number=DAILY_CHROME_LIMITS.nativeMessageBytes){}
 push(value:Uint8Array){
  if(this.failed)throw Error('Native decoder is closed');let at=0;
  try{while(at<value.length){
   if(!this.body){const n=Math.min(4-this.headerAt,value.length-at);this.header.set(value.subarray(at,at+n),this.headerAt);this.headerAt+=n;at+=n;if(this.headerAt<4)continue;
    const size=this.header.readUInt32LE();if(!size||size>this.maxBytes)throw Error('Native message size limit');this.body=Buffer.allocUnsafe(size);this.bodyAt=0;
   }
   const n=Math.min(this.body.length-this.bodyAt,value.length-at);this.body.set(value.subarray(at,at+n),this.bodyAt);this.bodyAt+=n;at+=n;
   if(this.bodyAt===this.body.length){const text=new TextDecoder('utf-8',{fatal:true}).decode(this.body),message:unknown=JSON.parse(text);this.body=undefined;this.bodyAt=0;this.headerAt=0;this.receive(message);}
  }}catch(error){this.failed=true;this.body=undefined;throw error;}
 }
 finish(){if(this.headerAt||this.body){this.failed=true;this.body=undefined;throw Error('Incomplete native message');}}
}
export function encodeNativeMessage(value:unknown,maxBytes:number=DAILY_CHROME_LIMITS.nativeMessageBytes):Buffer{
 const text=JSON.stringify(value);if(text===undefined)throw Error('Invalid native message');const bytes=Buffer.from(text);if(!bytes.length||bytes.length>maxBytes)throw Error('Native message size limit');const header=Buffer.alloc(4);header.writeUInt32LE(bytes.length);return Buffer.concat([header,bytes]);
}
const configSchema=z.object({version:z.literal(DAILY_CHROME_VERSION),endpoint:z.string(),token:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
function registeredOrigin(origin:string,extensionId:string){
 if(!/^[a-p]{32}$/.test(extensionId)||origin!==`chrome-extension://${extensionId}/`)throw Error('Native extension origin is not registered');
}
export function validateNativeConnection(value:unknown,origin:string,extensionId:string){
 registeredOrigin(origin,extensionId);
 const config=configSchema.parse(value),url=new URL(config.endpoint);
 if(url.protocol!=='ws:'||!['127.0.0.1','[::1]'].includes(url.hostname)||url.username||url.password||url.search||url.hash||url.pathname!=='/api/native/daily-chrome'||!url.port)throw Error('Native connection must use the local bridge');
 return config;
}

/** No HTTP/page API can start this relay. Chrome launches it through the pinned
 * Native Messaging registration; the on-disk bearer is never sent to Chrome. */
export async function runNativeHost(options:{configPath:string;origin:string;extensionId:string;input:Readable;output:Writable}){
 registeredOrigin(options.origin,options.extensionId);
 const info=await lstat(options.configPath);if(!info.isFile()||info.size>8192||!privatePath(options.configPath,info))throw Error('Native connection configuration is not private');
 const config=validateNativeConnection(JSON.parse(await readFile(options.configPath,'utf8')),options.origin,options.extensionId);
 const socket=new WebSocket(config.endpoint,{headers:{Authorization:'Bearer '+config.token},maxPayload:DAILY_CHROME_LIMITS.nativeMessageBytes,handshakeTimeout:5000});
 let ended=false,finish!:(error?:Error)=>void;const closed=new Promise<Error|undefined>(resolve=>{finish=resolve;});
 const close=(error?:Error)=>{if(ended)return;ended=true;options.input.pause();options.input.off('data',data);options.input.off('end',end);options.input.off('error',inputError);options.output.off('error',inputError);options.output.off('drain',drain);socket.terminate();finish(error);};
 const decoder=new NativeMessageDecoder(raw=>{
  const message=dailyChromePacketSchema.parse(raw);if(message.type==='request')throw Error('Unexpected extension request');
  if(socket.readyState!==WebSocket.OPEN)throw Error('Native connection is not ready');
  if(socket.bufferedAmount>1024*1024)throw Error('Native bridge backpressure limit');
  socket.send(JSON.stringify(message),error=>{if(error)close(Error('Native transport failed'));else if(!ended&&socket.bufferedAmount<DAILY_CHROME_LIMITS.nativeMessageBytes)options.input.resume();});
  if(socket.bufferedAmount>=DAILY_CHROME_LIMITS.nativeMessageBytes)options.input.pause();
 });
 const data=(bytes:Uint8Array)=>{try{decoder.push(bytes);}catch{close(Error('Invalid native input'));}};
 const end=()=>{try{decoder.finish();close();}catch{close(Error('Incomplete native input'));}};
 const inputError=()=>close(Error('Native stdio failed')),drain=()=>{if(!ended)socket.resume();};
 socket.on('message',raw=>{try{const message=dailyChromePacketSchema.parse(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.from(raw as ArrayBuffer))));if(message.type!=='request'&&message.type!=='fragment')throw Error('Unexpected host message');if(!options.output.write(encodeNativeMessage(message)))socket.pause();}catch{close(Error('Invalid native host message'));}});
 socket.on('close',()=>close());socket.on('error',()=>close(Error('Native bridge connection failed')));
 await new Promise<void>((resolve,reject)=>{socket.once('open',resolve);socket.once('error',()=>reject(Error('Cannot connect to the local Chrome bridge')));});
 if(ended)throw Error('Native connection ended during startup');options.input.on('data',data);options.input.on('end',end);options.input.on('error',inputError);options.output.on('error',inputError);options.output.on('drain',drain);
 return {close:()=>close(),closed};
}

const shellQuote=(value:string)=>"'"+value.replaceAll("'","'\\''")+"'";
async function backup(path:string){try{await stat(path);}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return;throw error;}const saved=path+'.backup-'+randomUUID();await copyFile(path,saved);await chmod(saved,0o600);return saved;}
async function replace(path:string,text:string,mode:number){const temp=path+'.tmp-'+randomUUID();await writeFile(temp,text,{mode,flag:'wx'});await rename(temp,path);await chmod(path,mode);}
const hostName='com.mac_butler.daily_chrome';
// Windows Chrome launches a binary. Pin both the installed runtime and caller
// in an executable generated at explicit install time, never a shell command.
async function installWindowsLauncher(path:string,node:string,entry:string,config:string,id:string){
 const temp=path+'.'+randomUUID()+'.exe';
 const quote=(s:string)=>'@"'+s.replaceAll('"','""')+'"';
 const origin='chrome-extension://'+id+'/';
 const args='"'+entry+'" --config "'+config+'" --extension '+id+' '+origin;
 const source='using System.Diagnostics; public class ChromeHost { public static int Main(string[] a){'+
  'if(a.Length<1 || a[0]!='+quote(origin)+') return 1;'+
  'var info=new ProcessStartInfo('+quote(node)+','+quote(args)+');info.UseShellExecute=false;info.CreateNoWindow=true;'+
  'using(var p=Process.Start(info)){p.WaitForExit();return p.ExitCode;} }}';
 windowsScript('Add-Type -TypeDefinition $env:CLOUSTRA_SOURCE -OutputAssembly $env:CLOUSTRA_EXE -OutputType ConsoleApplication',{env:{CLOUSTRA_SOURCE:source,CLOUSTRA_EXE:temp}});
 await rename(temp,path);
}
export async function installNativeHost(options:{home:string;dataDir:string;node:string;entry:string;extensionId:string;platform?:NodeJS.Platform;configHome?:string}){
 registeredOrigin(`chrome-extension://${options.extensionId}/`,options.extensionId);
 for(const path of [options.home,options.dataDir,options.node,options.entry])if(!isAbsolute(path)||/[\r\n\0]/.test(path))throw Error('Native install requires absolute local paths');
 for(const path of [options.node,options.entry])if(!(await stat(path)).isFile())throw Error('Native runtime file is missing');
 const platform=options.platform??process.platform;
 if(!['linux','darwin','win32'].includes(platform)||platform==='win32'&&process.platform!=='win32')throw Error('Unsupported host platform');
 const runtime=join(options.dataDir,'daily-chrome');
 const configHome=options.configHome&&isAbsolute(options.configHome)?options.configHome:join(options.home,'.config');
 const dir=platform==='linux'?join(configHome,'google-chrome/NativeMessagingHosts'):platform==='darwin'?join(options.home,'Library/Application Support/Google/Chrome/NativeMessagingHosts'):runtime;
 const manifestPath=join(dir,hostName+'.json'),launcherPath=join(runtime,platform==='win32'?'native-host.exe':'native-host');
 if(platform==='win32'){
  secureDirectory(runtime);
  for(const value of [options.entry,options.node,runtime])if(value.includes('"'))throw Error('Invalid native host path');
  const prior=windowsScript("$k=Get-Item 'HKCU:\\Software\\Google\\Chrome\\NativeMessagingHosts\\com.mac_butler.daily_chrome' -ErrorAction SilentlyContinue;if($k){$k.GetValue('')}");
  if(prior&&prior.toLowerCase()!==manifestPath.toLowerCase())throw Error('另一个安装已注册此扩展，未改写原有的连接。');
 }
 await mkdir(dirname(manifestPath),{recursive:true,mode:0o700});await mkdir(runtime,{recursive:true,mode:0o700});
 const backupPath=await backup(manifestPath),launcherBackupPath=await backup(launcherPath),configPath=join(options.dataDir,'daily-chrome-native.json');
 const launcher='#!/bin/sh\nexec '+shellQuote(options.node)+' '+shellQuote(options.entry)+' --config '+shellQuote(configPath)+' --extension '+shellQuote(options.extensionId)+' "$@"\n';
 if(platform==='win32')await installWindowsLauncher(launcherPath,options.node,options.entry,configPath,options.extensionId);
 else await replace(launcherPath,launcher,0o700);
 const manifest={name:hostName,description:'云舱日常 Chrome 并联连接',path:launcherPath,type:'stdio',allowed_origins:[`chrome-extension://${options.extensionId}/`]};
 await replace(manifestPath,JSON.stringify(manifest,null,2)+'\n',0o600);
 if(platform==='win32')windowsScript("$key='HKCU:\\Software\\Google\\Chrome\\NativeMessagingHosts\\com.mac_butler.daily_chrome';if(!(Test-Path $key)){New-Item -Path $key -Force|Out-Null};Set-Item -Path $key -Value $env:CLOUSTRA_MANIFEST",{env:{CLOUSTRA_MANIFEST:manifestPath}});
 return {manifestPath,launcherPath,backupPath,launcherBackupPath};
}
