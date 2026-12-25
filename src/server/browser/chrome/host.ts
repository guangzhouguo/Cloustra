import {windowsBrowser} from '../executable.js';
import type {BrowserContext,Page,CDPSession} from 'playwright-core';
import {mkdir,chmod} from 'node:fs/promises';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {BrowserNetworkPolicy,browserError,createBrowserProxy} from '../network.js';
import {humanBrowserUpstream} from '../upstream.js';
import {allowChatGptUrl} from '../chatgpt/policy.js';
export interface HumanChromeOptions {dataDir:string;headless?:boolean;executablePath?:string;allowTestOrigins?:string[]}
type Purpose='human'|'chatgpt';
interface Tab {tabId:string;page:Page;purpose:Purpose;tail:Promise<unknown>}
/** One context owns the existing login profile; pages carry their own purpose. */
export class HumanChromeHost {
 private context?:BrowserContext;private opening?:Promise<BrowserContext>;
 private proxy?:Awaited<ReturnType<typeof createBrowserProxy>>;
 private tabs=new Map<string,Tab>();private purposes=new WeakMap<Page,Purpose>();private closed=false;
 private policy:BrowserNetworkPolicy;
 private pendingHumans=0;private targetPages=new Map<string,{purpose:Purpose;session:CDPSession}>();
 onPopup?: (tab:{tabId:string;page:Page},opener:Page)=>void;
 constructor(readonly options:HumanChromeOptions){options.executablePath??=windowsBrowser();this.policy=new BrowserNetworkPolicy(options.allowTestOrigins??[],{upstreamProxy:options.allowTestOrigins?.length?undefined:humanBrowserUpstream()});}
 private async purpose(page:Page):Promise<Purpose|undefined>{return this.purposes.get(page)??this.purposes.get(await page.opener() as Page);}
 private permits(purpose:Purpose|undefined,url:string,kind:'navigation'|'resource'|'socket'):boolean{
  if(!purpose)return false;if(purpose==='chatgpt')return allowChatGptUrl(url,kind,this.options.allowTestOrigins);
  try{const u=new URL(url);return !u.username&&!u.password&&(kind==='socket'?['ws:','wss:']:['http:','https:']).includes(u.protocol);}catch{return false;}
 }
 private async earlyPopupPurpose():Promise<Purpose|undefined>{
  // The first popup request precedes Playwright's Page/Frame association. CDP
  // still identifies its opener; only unambiguous human openers may navigate.
  const session=this.targetPages.values().next().value?.session;if(!session)return;
  const {targetInfos}=await session.send('Target.getTargets');const pending=targetInfos.filter(target=>target.type==='page'&&!target.url&&target.openerId);
  if(pending.length&&pending.every(target=>this.targetPages.get(target.openerId!)?.purpose==='human'))return 'human';
 }
 private async setupPage(page:Page,purpose:Purpose){
  this.purposes.set(page,purpose);const session=await page.context().newCDPSession(page),{targetInfo}=await session.send('Target.getTargetInfo');this.targetPages.set(targetInfo.targetId,{purpose,session});page.once('close',()=>{this.targetPages.delete(targetInfo.targetId);void session.detach().catch(()=>{});});page.on('dialog',dialog=>{void dialog.dismiss().catch(()=>{});});page.on('download',download=>{void download.cancel().catch(()=>{});});
  await page.routeWebSocket('**/*',async socket=>{try{if(!this.permits(purpose,socket.url(),'socket'))throw Error();await this.policy.validate(socket.url().replace(/^ws/,'http'));socket.connectToServer();}catch{socket.close();}});
 }
 private async getContext():Promise<BrowserContext>{
  if(this.closed)throw browserError('Chrome 已关闭。',410);if(this.context)return this.context;if(this.opening)return this.opening;
  this.opening=(async()=>{
   const base=join(this.options.dataDir,'browser'),site=join(base,'chatgpt'),profile=join(site,'profile');await mkdir(profile,{recursive:true,mode:0o700});for(const dir of [base,site,profile])await chmod(dir,0o700);
   const proxy=await createBrowserProxy(this.policy);this.proxy=proxy;
   try{
    const {chromium}=await import('playwright-core');
    const context=await chromium.launchPersistentContext(profile,{...(this.options.executablePath?{executablePath:this.options.executablePath}:{channel:'chrome'}),headless:this.options.headless??true,serviceWorkers:'block',acceptDownloads:false,viewport:{width:480,height:800},proxy:{server:proxy.server,username:proxy.username,password:proxy.password},args:['--proxy-bypass-list=<-loopback>','--disable-quic','--force-webrtc-ip-handling-policy=disable_non_proxied_udp','--disable-save-password-bubble'],timeout:20000});
    context.setDefaultTimeout(10000);context.setDefaultNavigationTimeout(20000);
    await context.route('**/*',async route=>{try{const req=route.request();let purpose:Purpose|undefined,top:boolean;try{const frame=req.frame(),page=frame.page();purpose=await this.purpose(page);top=req.isNavigationRequest()&&frame===page.mainFrame();}catch{if(!req.isNavigationRequest())throw Error();purpose=await this.earlyPopupPurpose();top=true;}if(!this.permits(purpose,req.url(),top?'navigation':'resource'))throw Error();await this.policy.validate(req.url());await route.continue();}catch{await route.abort('blockedbyclient').catch(()=>{});}});
    await Promise.all(context.pages().map(p=>p.close()));
    context.on('page',page=>{void(async()=>{const opener=await page.opener();if(!opener)return;const purpose=this.purposes.get(opener);if(purpose!=='human'||this.pendingHumans+[...this.tabs.values()].filter(t=>t.purpose==='human').length>=8){await page.close();return;}this.pendingHumans++;try{await this.setupPage(page,purpose);const tabId=randomUUID();this.tabs.set(tabId,{tabId,page,purpose,tail:Promise.resolve()});page.once('close',()=>this.tabs.delete(tabId));this.onPopup?.({tabId,page},opener);}finally{this.pendingHumans--;}})().catch(()=>page.close().catch(()=>{}));});
    context.on('close',()=>{if(this.context===context){this.context=undefined;this.tabs.clear();}});this.context=context;return context;
   }catch{await proxy.close();this.proxy=undefined;throw browserError('无法启动主机 Chrome，请检查 Chrome 安装及专用配置。',503);}
  })();try{return await this.opening;}finally{this.opening=undefined;}
 }
 async createTab(purpose:Purpose):Promise<{tabId:string;page:Page}>{
  const human=purpose==='human';if(human&&this.pendingHumans+[...this.tabs.values()].filter(t=>t.purpose==='human').length>=8)throw browserError('最多打开 8 个 Chrome 标签。',429);
  if(human)this.pendingHumans++;
  try{const context=await this.getContext(),page=await context.newPage();try{await this.setupPage(page,purpose);}catch(e){await page.close();throw e;}const tabId=randomUUID();this.tabs.set(tabId,{tabId,page,purpose,tail:Promise.resolve()});page.once('close',()=>this.tabs.delete(tabId));return {tabId,page};}finally{if(human)this.pendingHumans--;}
 }
 async validateNavigation(url:string):Promise<void>{await this.policy.validate(url);}
 withTab<T>(tabId:string,work:(page:Page)=>Promise<T>):Promise<T>{const tab=this.tabs.get(tabId);if(!tab||tab.page.isClosed()||this.closed)return Promise.reject(browserError('Chrome 标签已关闭。',410));const run=tab.tail.then(()=>{if(tab.page.isClosed()||this.closed)throw browserError('Chrome 标签已关闭。',410);return work(tab.page);});tab.tail=run.catch(()=>{});return run;}
 async closeTab(tabId:string):Promise<void>{const tab=this.tabs.get(tabId);if(tab){this.tabs.delete(tabId);await tab.page.close();}}
 async close():Promise<void>{if(this.closed)return;this.closed=true;await this.opening?.catch(()=>{});await this.context?.close().catch(()=>{});await this.proxy?.close();this.policy.close();this.tabs.clear();this.targetPages.clear();this.context=undefined;}
}
