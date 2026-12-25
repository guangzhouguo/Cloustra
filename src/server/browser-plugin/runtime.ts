import {fork,type ChildProcess} from 'node:child_process';
import {readFile,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {X509Certificate,randomUUID} from 'node:crypto';
import type {BrowserPluginRuntime} from './service.js';
import type {BrowserPluginOpenResult} from '../../shared/browser-plugin.js';
export async function readPluginConfig(directory:string){
 const config=JSON.parse(await readFile(join(directory,'config.json'),'utf8'));
 if(typeof config.domain!=='string'||!/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(config.domain)||config.port!==8449||config.listenPort!==4383)throw Error('浏览器云端配置无效。');
 const certificate=await readFile(join(directory,'ca.cer'));const ca=new X509Certificate(certificate);
 if(!ca.ca||Date.parse(ca.validTo)<=Date.now())throw Error('浏览器测试证书已过期。');
 return {domain:config.domain,port:8449,listenPort:4383,origin:`https://browser.${config.domain}:8449`,certificateSha256:ca.fingerprint256,certificate};
}
export function createBrowserPluginRuntime({projectRoot,directory}:{projectRoot:string;directory:string}):BrowserPluginRuntime{
 let child:ChildProcess|undefined,starting:Promise<void>|undefined,closed=false;
 const pending=new Map<string,{resolve:(value:any)=>void;reject:(error:Error)=>void;timer:ReturnType<typeof setTimeout>}>();
 const fail=(message='浏览器网络服务已停止。')=>{for(const item of pending.values()){clearTimeout(item.timer);item.reject(Error(message));}pending.clear();};
 function command(op:string,owner?:string):Promise<any>{const running=child;if(!running?.connected)return Promise.reject(Error('浏览器网络服务未运行。'));return new Promise((resolve,reject)=>{const id=randomUUID(),timer=setTimeout(()=>{pending.delete(id);reject(Error('浏览器网络服务响应超时。'));running.kill('SIGTERM');},30000);pending.set(id,{resolve,reject,timer});running.send({id,op,owner},error=>{if(error){clearTimeout(timer);pending.delete(id);reject(Error('浏览器网络服务连接已中断。'));}});});}
 async function start(){
  if(closed)throw Error('浏览器服务已关闭。');if(child?.connected&&!starting)return;if(starting)return starting;
  const work=(async()=>{await readPluginConfig(directory);await stat(join(projectRoot,'experiments/cached-browser-plugin/cloud-child.mjs'));if(closed)throw Error('浏览器服务已关闭。');
   const next=fork(join(projectRoot,'experiments/cached-browser-plugin/cloud-child.mjs'),[directory],{cwd:projectRoot,execArgv:['--import','tsx'],env:{PATH:process.env.PATH,HOME:process.env.HOME,TMPDIR:process.env.TMPDIR,LANG:process.env.LANG},stdio:['ignore','ignore','ignore','ipc']});child=next;
   next.on('message',(message:any)=>{if(next!==child||!message||typeof message.id!=='string')return;const request=pending.get(message.id);if(!request)return;pending.delete(message.id);clearTimeout(request.timer);if(message.ok)request.resolve(message.value);else request.reject(Error('浏览器网络服务未能完成请求。'));});
   next.on('error',()=>{if(child===next){child=undefined;fail();}});next.on('exit',()=>{if(child===next){child=undefined;fail();}});
   try{await command('ready');}catch(error){next.kill('SIGTERM');throw error;}
  })();starting=work;try{await work;}finally{if(starting===work)starting=undefined;}
 }
 return {
  async status(){try{const config=await readPluginConfig(directory);return {available:true,state:starting?'starting':child?.connected?'running':'ready',origin:config.origin,certificateSha256:config.certificateSha256};}catch{return {available:false,state:'not-configured'};}},
  async issue(owner){await start();const config=await readPluginConfig(directory);const result=await command('issue',owner) as {ticket:string;expiresAt:string};if(!/^[-\w]{43}$/.test(result.ticket)||!Number.isFinite(Date.parse(result.expiresAt)))throw Error('浏览器启动响应无效。');return {url:config.origin+'/#launch='+result.ticket,expiresAt:result.expiresAt} satisfies BrowserPluginOpenResult;},
  async revoke(owner){if(starting)try{await starting;}catch{}if(child?.connected)await command('revoke',owner);},
  async close(){closed=true;const current=child;if(current){const exit=new Promise<void>(resolve=>current.once('exit',()=>resolve()));current.kill('SIGTERM');const timer=setTimeout(()=>current.kill('SIGKILL'),4000);await exit;clearTimeout(timer);}try{await starting;}catch{}fail();},
 };
}
