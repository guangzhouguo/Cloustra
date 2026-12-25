/** Source cascade order, media and disabled state; no computed desktop layout. */
export function observeDailyStyles(documentId:string,send:(value:unknown)=>void){
 const prior=(window as any).__butlerDailyStyles;prior?.dispose();let timer:ReturnType<typeof setTimeout>|undefined,last='',disposed=false;const restores:Array<()=>void>=[];
 // Preserve live CSSOM, including declarations edited before first attachment.
 // Cut only between complete rules; truncating one big sheet hides later ones.
 // Top-level style manifests have their own compressed preview transport.
 // Subframes share their budget with the frame document and keep the old cap.
 const maxBytes=window===window.top?8*1024*1024-4096:3*1024*1024;
 const ids=new WeakMap<CSSStyleSheet,string>();let nextId=0;
 const chunks=(sheet:CSSStyleSheet)=>{
  const result:string[]=[];let text='',length=0;
  // A single @media or @supports block may contain almost the whole inbox.
  // Split it only at child-rule boundaries, keeping the condition on every part.
  function append(rule:CSSRule,prefix='',suffix=''):boolean{
   const value=rule.cssText,bytes=prefix.length+value.length+suffix.length+1;
   if(bytes>524288&&(rule instanceof CSSMediaRule||rule instanceof CSSSupportsRule)){
    const head=prefix+(rule instanceof CSSMediaRule?'@media ':'@supports ')+rule.conditionText+'{';
    for(const child of rule.cssRules)if(!append(child,head,'}'+suffix))return false;
    return true;
   }
   // A single unsplittable inline asset must not hide all subsequent layout rules.
   // External sheets can still fall back to their original URL.
   if(bytes>1048576)return !sheet.href;
   if((length+=bytes)>maxBytes)return false;
   if(text.length+bytes>524288&&text){result.push(text);text='';}
   text+=prefix+value+suffix+'\n';return true;
  }
  try{for(const rule of sheet.cssRules)if(!append(rule))return null;}catch{return null;}
  if(text)result.push(text);return result;
 };
 const flush=()=>{timer=undefined;if(disposed)return;let budget=0;const styles:Array<{id:string;url:string;text:string;href?:string;media:string;disabled:boolean}>=[];
  for(const sheet of [...document.styleSheets,...document.adoptedStyleSheets]){if(styles.length>=128)break;let href:string|undefined;if(sheet.href&&/^https?:\/\//.test(sheet.href)){try{const url=new URL(sheet.href);if(url.username||url.password||url.href.length>4096)continue;href=url.href;}catch{continue;}}let id=ids.get(sheet);if(!id){id='source-inline-'+nextId++;ids.set(sheet,id);}const base=href??document.baseURI,parts=chunks(sheet),options={url:base,media:sheet.media.mediaText.slice(0,2048),disabled:sheet.disabled};
   if(parts){if(!parts.length)continue;const entries=parts.map((text,part)=>({id:id+'-'+part,...options,text})),size=new TextEncoder().encode(JSON.stringify(entries)).length;if(budget+size<=maxBytes&&styles.length+entries.length<=128){budget+=size;styles.push(...entries);continue;}}
   if(href){
    const entry={id,...options,text:'',href},size=new TextEncoder().encode(JSON.stringify(entry)).length+1;
    if(budget+size<=maxBytes){budget+=size;styles.push(entry);}
   }
  }
  const digest=JSON.stringify(styles);if(digest!==last){last=digest;send({kind:'styles',documentId,manifest:true,styles});}
 };
 const schedule=()=>{(window as any).__butlerChromeCollector?.styleChanged?.();if(!disposed&&!timer)timer=setTimeout(flush,16);},related=(node:Node)=>node instanceof Element&&(node.matches('style,link[rel~="stylesheet"]')||!!node.querySelector('style,link[rel~="stylesheet"]'));
 const observer=new MutationObserver(records=>{if(records.some(r=>r.target instanceof Element&&r.target.matches('style,link[rel~="stylesheet"]')||r.type==='characterData'&&r.target.parentElement?.tagName==='STYLE'||[...r.addedNodes,...r.removedNodes].some(related)))schedule();});observer.observe(document.documentElement,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['disabled','media','href','rel']});const loaded=(event:Event)=>{if(event.target instanceof HTMLLinkElement&&event.target.relList.contains('stylesheet'))schedule();};document.addEventListener('load',loaded,true);
 for(const name of ['insertRule','deleteRule','replaceSync','replace'] as const){const original=CSSStyleSheet.prototype[name] as (...args:any[])=>any;if(typeof original!=='function')continue;const wrapped=function(this:CSSStyleSheet,...args:any[]){const result=original.apply(this,args);schedule();if(result&&typeof result.then==='function')void result.then(schedule,()=>{});return result;};(CSSStyleSheet.prototype as any)[name]=wrapped;restores.push(()=>{if(CSSStyleSheet.prototype[name]===wrapped)(CSSStyleSheet.prototype as any)[name]=original;});}
 for(const [prototype,name]of [[StyleSheet.prototype,'disabled'],[MediaList.prototype,'mediaText']] as const){const descriptor=Object.getOwnPropertyDescriptor(prototype,name);if(!descriptor?.configurable||!descriptor.set)continue;const setter=function(this:unknown,value:unknown){descriptor.set!.call(this,value);schedule();};Object.defineProperty(prototype,name,{...descriptor,set:setter});restores.push(()=>{if(Object.getOwnPropertyDescriptor(prototype,name)?.set===setter)Object.defineProperty(prototype,name,descriptor);});}
 for(const prototype of [Document.prototype,ShadowRoot.prototype]){const adopted=Object.getOwnPropertyDescriptor(prototype,'adoptedStyleSheets');if(adopted?.configurable&&adopted.set){const setter=function(this:Document,value:CSSStyleSheet[]){adopted.set!.call(this,value);schedule();};Object.defineProperty(prototype,'adoptedStyleSheets',{...adopted,set:setter});restores.push(()=>{if(Object.getOwnPropertyDescriptor(prototype,'adoptedStyleSheets')?.set===setter)Object.defineProperty(prototype,'adoptedStyleSheets',adopted);});}
 }
 (window as any).__butlerDailyStyles={documentId,dispose:()=>{disposed=true;clearTimeout(timer);observer.disconnect();document.removeEventListener('load',loaded,true);for(const restore of restores)restore();}};flush();
}
