import type {Page,CDPSession} from 'playwright-core';
import type {ChromeFont} from '../../../shared/chrome-browser.js';
/** CSS.enable reports the browser's loaded font faces, including cross-origin stylesheets. */
export class ChromeFonts {
 private cdp?:CDPSession;private active=true;private faces=new Map<string,Omit<ChromeFont,'resourceId'>&{url:string}>();private pending=new Set<string>();private tail:Promise<void>=Promise.resolve();
 constructor(private page:Page,private documentId:string,private resource:(url:string)=>string|undefined,private store:(url:string,mime:string,bytes:Buffer)=>void,private changed:()=>void){void this.attach().catch(()=>{});}
 private async attach(){const cdp=await this.page.context().newCDPSession(this.page);if(!this.active){await cdp.detach();return;}this.cdp=cdp;cdp.on('CSS.fontsUpdated',event=>{if(event.font)void this.capture(event.font).catch(()=>{});});await cdp.send('DOM.enable');if(this.active)await cdp.send('CSS.enable');}
 private async capture(font:{fontFamily:string;fontStyle:string;fontWeight:string;fontStretch:string;unicodeRange:string;src:string}){
  if(!this.active||this.faces.size>=32||font.src.length>4096||font.fontFamily.length>200||[font.fontStyle,font.fontWeight,font.fontStretch].some(v=>v.length>100)||font.unicodeRange.length>1024)return;
  let url:URL;try{url=new URL(font.src,this.page.url());if(!['http:','https:'].includes(url.protocol)||url.username||url.password)return;}catch{return;}
  const key=JSON.stringify([url.href,font.fontFamily,font.fontStyle,font.fontWeight,font.fontStretch,font.unicodeRange]);if(this.pending.has(key)||this.faces.has(key)||this.faces.size+this.pending.size>=32)return;this.pending.add(key);const previous=this.tail;let done=()=>{};this.tail=new Promise<void>(resolve=>done=resolve);
  try{await previous;if(!this.active)return;if(!this.resource(url.href)){
   const data=await this.page.evaluate(async({url,documentId})=>{if((window as any).__butlerChromeCollector?.documentId!==documentId)return;const c=(window as any).__butlerChromeCollector,abort=new AbortController(),timer=setTimeout(()=>abort.abort(),4000);c.fontRequests??=new Set();c.fontRequests.add(abort);try{const response=await fetch(url,{signal:abort.signal});if(!response.ok||!response.body)return;const reader=response.body.getReader(),chunks:Uint8Array[]= [];let size=0;for(;;){const next=await reader.read();if(next.done)break;size+=next.value.length;if(size>4194304){await reader.cancel();return;}chunks.push(next.value);}const bytes=new Uint8Array(size);let at=0;for(const chunk of chunks){bytes.set(chunk,at);at+=chunk.length;}let binary='';for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));return btoa(binary);}finally{clearTimeout(timer);c.fontRequests.delete(abort);}},{url:url.href,documentId:this.documentId});
   if(!this.active||!data||data.length>5592408)return;const bytes=Buffer.from(data,'base64'),magic=bytes.subarray(0,4).toString();if(bytes.length>4194304||!['wOFF','wOF2'].includes(magic))return;this.store(url.href,magic==='wOF2'?'font/woff2':'font/woff',bytes);
  }
  if(!this.active||this.faces.size>=32||!this.resource(url.href))return;this.faces.set(key,{url:url.href,family:font.fontFamily,style:font.fontStyle,weight:font.fontWeight,stretch:font.fontStretch,unicodeRange:font.unicodeRange});this.changed();
  }finally{this.pending.delete(key);done();}
 }
 manifest():ChromeFont[]{return [...this.faces.values()].flatMap(({url,...font})=>{const resourceId=this.resource(url);return resourceId?[{...font,resourceId}]:[];});}
 close(){this.active=false;void this.page.evaluate(documentId=>{const c=(window as any).__butlerChromeCollector;if(c?.documentId===documentId)for(const abort of c.fontRequests??[])abort.abort();},this.documentId).catch(()=>{});void this.cdp?.detach().catch(()=>{});this.faces.clear();}
}
