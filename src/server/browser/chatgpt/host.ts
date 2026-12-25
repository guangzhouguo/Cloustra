import type {Page} from 'playwright-core';
import {HumanChromeHost,type HumanChromeOptions} from '../chrome/host.js';
import {allowChatGptUrl} from './policy.js';
import {browserError} from '../network.js';
export class ChatGptBrowserHost {
 private readonly host:HumanChromeHost;
 private tab?:{tabId:string;page:Page};
 private tail:Promise<unknown>=Promise.resolve();
 private active=false;private closed=false;
 constructor(private readonly options:HumanChromeOptions&{host?:HumanChromeHost}){this.host=options.host??new HumanChromeHost(options);}
 get busy():boolean{return this.active;}
 get entryUrl():string{return this.options.allowTestOrigins?.[0]??'https://chatgpt.com/';}
 allowsNavigation(url:string):boolean{return allowChatGptUrl(url,'navigation',this.options.allowTestOrigins);}
 withPage<T>(work:(page:Page)=>Promise<T>,options:{fresh?:()=>boolean}={}):Promise<T>{
  if(this.closed)return Promise.reject(browserError('ChatGPT 浏览器已关闭。',410));
  const run=this.tail.then(async()=>{if(this.closed)throw browserError('ChatGPT 浏览器已关闭。',410);this.active=true;try{if(options.fresh?.()&&this.tab){await this.host.closeTab(this.tab.tabId);this.tab=undefined;}if(!this.tab||this.tab.page.isClosed())this.tab=await this.host.createTab('chatgpt');return await work(this.tab.page);}finally{this.active=false;}});this.tail=run.catch(()=>{});return run;
 }
 async close():Promise<void>{if(this.closed)return;this.closed=true;await this.tail;if(this.tab)await this.host.closeTab(this.tab.tabId);if(!this.options.host)await this.host.close();}
}
