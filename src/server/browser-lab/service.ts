import type {BrowserLabStatus,BrowserLabOpenResult} from '../../shared/browser-lab.js';
import type {BrowserLabOwner,BrowserLabRuntime} from './types.js';
import {createBrowserLabSessions,LAB_ORIGIN,type BrowserLabSessions} from './sessions.js';
import {startBrowserLabProxy} from './proxy.js';

export type BrowserLabService={status(owner:BrowserLabOwner):Promise<BrowserLabStatus>;open(owner:BrowserLabOwner):Promise<BrowserLabOpenResult>;stop(owner:BrowserLabOwner):Promise<BrowserLabStatus>;closeInvalid():void;close():Promise<void>};
type Proxy={close():Promise<void>};
type Options={runtime:BrowserLabRuntime;channel:()=>string|undefined;previewEnabled:()=>boolean;computerId:()=>string|null;publicOrigin:()=>string|null;isSessionValid:(sessionId:string)=>boolean;proxyFactory?:typeof startBrowserLabProxy};
const error=(message:string,status=403)=>Object.assign(Error(message),{status});
const same=(a:BrowserLabOwner,b:BrowserLabOwner)=>a.kind==='local'?b.kind==='local':b.kind==='paired'&&a.principal.computerId===b.principal.computerId&&a.principal.sessionId===b.principal.sessionId&&a.principal.origin===b.principal.origin&&a.principal.preview===b.principal.preview;
export function createBrowserLabService(options:Options):BrowserLabService{
 const runtime=options.runtime,proxyFactory=options.proxyFactory??startBrowserLabProxy;
 let controller:BrowserLabOwner|undefined,sessions:BrowserLabSessions|undefined,proxy:Proxy|undefined,opening:Promise<void>|undefined,epoch=0,closed=false,stopping:Promise<void>|undefined,closing:Promise<void>|undefined;
 function assertOwner(owner:BrowserLabOwner){
  if(closed||options.channel()!=='development')throw error('此功能仅供开发版试验。');
  if(owner.kind==='local')return;
  const p=owner.principal;
  if(!p.preview||!options.previewEnabled()||p.computerId!==options.computerId()||p.origin!==options.publicOrigin()||!options.isSessionValid(p.sessionId))throw error('该电脑的开发预览配对已失效。');
 }
 function controls(owner:BrowserLabOwner){if(controller&&owner.kind!=='local'&&!same(owner,controller))throw error('试验浏览器正由另一配对设备使用；请由原设备或本机停止。');}
 async function halt(){
  epoch++;const prior=proxy,priorSessions=sessions,priorStop=stopping;proxy=undefined;sessions=undefined;controller=undefined;priorSessions?.close();
  const stoppingNow=Promise.all([priorStop,prior?.close(),runtime.stop()]).then(()=>{});stopping=stoppingNow;
  try{await stoppingNow;}finally{if(stopping===stoppingNow)stopping=undefined;}
 }
 async function boot(generation:number,ownedSessions:BrowserLabSessions,owner:BrowserLabOwner){
  const current=()=>{if(closed||generation!==epoch)throw error('试验启动已取消。',409);assertOwner(owner);};
  let created:Proxy|undefined;
  try{await runtime.start();current();const password=await runtime.getUpstreamPassword();current();created=await proxyFactory({sessions:ownedSessions,upstreamUrl:'http://127.0.0.1:4384',upstreamPassword:password,assertOwner:scopedOwner=>{assertOwner(scopedOwner);controls(scopedOwner);}});current();proxy=created;}
  catch(cause){
   await created?.close();ownedSessions.close();
   if(generation===epoch){controller=undefined;sessions=undefined;await runtime.stop();}
   if(closed||generation!==epoch)throw error('试验启动已取消。',409);
   if((cause as {status?:number}).status)throw cause;
   const message=(cause as Error).message;
   throw error(/端口 \d+ 已占用|启动超时|进程.*退出/.test(message)?message:'独立浏览器未能启动，请检查试验运行环境。',503);
  }
 }
 const service:BrowserLabService={
  async status(owner){
   if(options.channel()!=='development')return {available:false,state:'stopped',separateLogin:true};
   assertOwner(owner);return {available:true,state:await runtime.status(),separateLogin:true};
  },
  async open(owner){
   assertOwner(owner);controls(owner);if(stopping)throw error('试验正在停止，请稍后重新打开。',409);
   const generation=epoch;
   if(proxy&&!opening){
    const state=await runtime.status();assertOwner(owner);controls(owner);
    if(generation!==epoch)throw error('试验启动已取消。',409);
    if(state!=='running')throw error('独立浏览器进程已退出，请先停止试验浏览器，再重新打开。',503);
   }
   if(!proxy&&!opening){
    if(await runtime.status()==='not-installed')throw error('此主机尚未安装独立浏览器试验环境。',503);assertOwner(owner);controls(owner);
    // Re-check after the asynchronous status read; another open may own boot.
    if(generation!==epoch)throw error('试验启动已取消。',409);
    if(!proxy&&!opening){controller=structuredClone(owner);const ownedSessions=createBrowserLabSessions({assertOwner:scopedOwner=>{assertOwner(scopedOwner);controls(scopedOwner);}});sessions=ownedSessions;
     const work=boot(generation,ownedSessions,owner);opening=work;void work.finally(()=>{if(opening===work)opening=undefined;}).catch(()=>{});
    }
   }
   await opening;assertOwner(owner);controls(owner);if(generation!==epoch||!sessions||!proxy)throw error('试验启动已取消。',409);
   const issued=sessions.issue(owner);return {url:`${LAB_ORIGIN}/#launch=${issued.ticket}`,expiresAt:issued.expiresAt};
  },
  async stop(owner){assertOwner(owner);controls(owner);await halt();return service.status(owner);},
  closeInvalid(){sessions?.closeInvalid();if(controller){try{assertOwner(controller);}catch{void halt().catch(()=>{});}}},
  close(){if(closing)return closing;closed=true;const pending=opening;return closing=halt().then(async()=>{try{await pending;}catch{/* boot already cleaned cancelled resources */}});},
 };
 return service;
}
