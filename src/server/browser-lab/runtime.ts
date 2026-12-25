import {windowsBrowser} from '../browser/executable.js';
import {existsSync} from 'node:fs';
import {spawn as spawnProcess,type ChildProcess} from 'node:child_process';
import {access,chmod,link,mkdir,readFile,realpath,rm,symlink,writeFile} from 'node:fs/promises';
import {randomBytes,randomUUID} from 'node:crypto';
import {createServer} from 'node:net';
import {dirname,join,resolve} from 'node:path';
import type {BrowserLabRuntime,RuntimeManifest,RuntimeOptions,RuntimeState} from './types.js';

type Secrets={accessPassword:string;authSecret:string;accessSecret:string};
type Owned={child:ChildProcess;nonce:string;stopping?:Promise<void>};
const cancelled=()=>Error('浏览器启动已取消');
async function freePort(port:number){
 await new Promise<void>((resolve,reject)=>{
  const server=createServer();server.once('error',()=>reject(Error(`独立浏览器端口 ${port} 已占用`)));
  server.listen(port,'127.0.0.1',()=>server.close(error=>error?reject(error):resolve()));
 });
}
async function ready(child:ChildProcess){
 const end=Date.now()+30_000;
 while(Date.now()<end){
  if(child.exitCode!==null||child.signalCode!==null)throw Error('独立浏览器进程在启动时退出');
  try{const response=await fetch('http://127.0.0.1:4384/gate',{signal:AbortSignal.timeout(700),redirect:'manual'});await response.body?.cancel();if(response.status===200)return;}catch{/* startup polling */}
  await new Promise(resolve=>setTimeout(resolve,100));
 }
 throw Error('独立浏览器启动超时');
}
async function terminate(child:ChildProcess){
 if(!child.pid||child.exitCode!==null||child.signalCode!==null)return;
 await new Promise<void>(resolve=>{
  let finished=false;
  const done=()=>{if(finished)return;finished=true;clearTimeout(timer);resolve();};
  const timer=setTimeout(()=>{try{process.kill(-child.pid!,'SIGKILL');}catch{}done();},4000);
  child.once('exit',done);
  // Only the detached process group spawned by this runtime is signalled.
  try{process.kill(-child.pid!,'SIGTERM');}catch{done();}
 });
}
export function createBrowserLabRuntime(options:RuntimeOptions):BrowserLabRuntime{
 const root=resolve(options.root),recordPath=join(root,'process.json');
 let manifest=options.manifest,state:RuntimeState='stopped',generation=0,starting:Promise<void>|undefined,owned:Owned|undefined,secretsPromise:Promise<Secrets>|undefined;
 const spawn=options.spawn??spawnProcess,checkPorts=options.checkPorts??(()=>freePort(4384)),waitReady=options.waitReady??ready,kill=options.terminate??terminate;
 async function loadManifest():Promise<RuntimeManifest>{return manifest??=JSON.parse(await readFile(join(root,'manifest.json'),'utf8'));}
 async function secrets():Promise<Secrets>{
  return secretsPromise??= (async()=>{
   const directory=join(root,'secrets'),path=join(directory,'runtime.json');await mkdir(directory,{recursive:true,mode:0o700});await chmod(directory,0o700);
   const staging=join(directory,`.runtime-${randomUUID()}`);
   try{
    await writeFile(staging,JSON.stringify({accessPassword:randomBytes(32).toString('base64url'),authSecret:randomBytes(32).toString('base64url'),accessSecret:randomBytes(32).toString('base64url')}),{mode:0o600,flag:'wx'});
    // Link publishes a complete file without replacing another initializer's
    // credentials. Opening runtime.json with wx would expose an empty file
    // between open and write to a concurrent reader.
    try{await link(staging,path);}catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}
   }finally{await rm(staging,{force:true});}
   await chmod(path,0o600);const value=JSON.parse(await readFile(path,'utf8')) as Secrets;
   if(![value.accessPassword,value.authSecret,value.accessSecret].every(item=>typeof item==='string'&&item.length>=43))throw Error('独立浏览器凭据损坏；不会重置已保存的登录');
   return value;
  })();
 }
 async function removeRecord(nonce:string){try{const saved=JSON.parse(await readFile(recordPath,'utf8'));if(saved.nonce===nonce)await rm(recordPath,{force:true});}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}}
 async function stopOwned(item:Owned){
  return item.stopping??=(async()=>{await kill(item.child);await removeRecord(item.nonce);if(owned===item)owned=undefined;})();
 }
 async function reclaimDeadRecord(){
  let record:{pid:number;nonce:string};try{record=JSON.parse(await readFile(recordPath,'utf8'));}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return;throw error;}
  if(!Number.isSafeInteger(record.pid)||record.pid<=0)throw Error('现有浏览器进程记录无效，拒绝接管');
  try{process.kill(record.pid,0);}catch(error){if((error as NodeJS.ErrnoException).code==='ESRCH'){await removeRecord(record.nonce);return;}throw error;}
  throw Error('已有独立浏览器进程；拒绝接管或结束身份未核实的进程');
 }
 async function launch(epoch:number){
  let item:Owned|undefined;
  const valid=()=>{if(epoch!==generation)throw cancelled();};
  try{
   const installed=await loadManifest();await access(installed.gatewayEntry);valid();
   await checkPorts();valid();await reclaimDeadRecord();valid();const keys=await secrets();valid();
   for(const name of ['profile','cache','downloads'])await mkdir(join(root,name),{recursive:true,mode:0o700});valid();
   for(const [name,target] of [['asset-cache','cache'],['downloads','downloads']]){
    const path=join(root,'profile',name),destination=join(root,target);
    try{await symlink(destination,path,'dir');}catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}
    if(await realpath(path)!==await realpath(destination))throw Error('独立浏览器资料目录已有不同的缓存或下载位置；保留数据并拒绝替换');
   }valid();
   const chrome=process.platform==='darwin'?'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome':process.platform==='win32'?windowsBrowser():
    ['/usr/bin/google-chrome','/usr/bin/google-chrome-stable','/usr/bin/chromium','/usr/bin/chromium-browser'].find(path=>existsSync(path));
   const env:NodeJS.ProcessEnv={PATH:`${dirname(installed.nodePath)}:/usr/bin:/bin:/usr/sbin:/sbin`,HOME:process.env.HOME,TMPDIR:process.env.TMPDIR,LANG:process.env.LANG??'en_US.UTF-8',GATEWAY_HOST:'127.0.0.1',GATEWAY_PORT:'4384',PORT:'4384',CHROME_PATH:chrome,CHROME_USER_DATA_DIR:join(root,'profile'),XDG_CACHE_HOME:join(root,'cache'),VIEWER_DIST_ROOT:installed.viewerRoot,MIRROR_ACCESS_PASSWORD:keys.accessPassword,MIRROR_AUTH_SECRET:keys.authSecret,MIRROR_ACCESS_SECRET:keys.accessSecret};
   const child=spawn(installed.nodePath,[installed.gatewayEntry],{cwd:join(root,'source'),env,detached:true,stdio:'ignore'});
   item={child,nonce:randomUUID()};owned=item;const thisItem=item;
   const failed=new Promise<never>((_,reject)=>{child.once('error',()=>reject(Error('无法启动独立浏览器进程')));child.once('exit',()=>{if(!thisItem.stopping){if(owned===thisItem){owned=undefined;state=child.exitCode===0?'stopped':'failed';}void removeRecord(thisItem.nonce).catch(()=>{});}reject(Error('独立浏览器进程已退出'));});});
   // Observe early failures even if PID/file publication fails before the ready race.
   void failed.catch(()=>{});
   if(!child.pid)throw Error('无法启动独立浏览器进程');
   await writeFile(recordPath,JSON.stringify({pid:child.pid,nonce:item.nonce,gatewayEntry:installed.gatewayEntry}),{mode:0o600,flag:'wx'});valid();
   await Promise.race([waitReady(child),failed]);valid();state='running';
  }catch(error){if(item)await stopOwned(item);if(epoch===generation)state='failed';throw epoch!==generation?cancelled():error;}
 }
 return {
  async status(){if(state==='stopped'){try{await access((await loadManifest()).gatewayEntry);}catch{return 'not-installed';}}return state;},
  start(){if(starting)return starting;if(state==='running')return Promise.resolve();state='starting';const epoch=generation;starting=launch(epoch).finally(()=>{starting=undefined;});return starting;},
  async stop(){generation++;state='stopped';const item=owned;if(item)await stopOwned(item);},
  async getUpstreamPassword(){return (await secrets()).accessPassword;},
 };
}
