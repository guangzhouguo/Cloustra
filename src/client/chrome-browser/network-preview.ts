import {decodeChromeInlineResource} from '../../shared/chrome-inline-resources';
import {safeChromeElement,safeChromeSvgAttribute} from '../../shared/chrome-dom-policy';
import type {DailyPreviewEvent,DailyPreviewToken,DailyStyleSheet} from '../../shared/daily-chrome-preview';
import {CHROME_TAGS,type ChromeNode} from '../../shared/chrome-browser';
import {safeDailyCss} from '../../shared/daily-chrome-css';
import {DailyPreviewAssembler} from '../../shared/daily-chrome-preview-wire';
/** Trusted nodes and safe, original styles. Website scripts and HTTP resource
 * URLs never execute or load in this local document. */
export function createNetworkPreview(){
 type StyleNode=HTMLElement|SVGElement;
 const assembler=new DailyPreviewAssembler();
 const tags=new Set([...CHROME_TAGS,'video','audio','source']);
 type Inline={text:string;url:string;links:Set<string>};let manifest:DailyStyleSheet[]|undefined;const cssResources=new Map<string,string>();
 const local=new Map<string,{id:string;url:string;mime:string}>(),completed=new Map<string,{id:string;size:number}>(),buffers=new Map<string,{url:string;mime:string;charset?:string;size:number;parts:Uint8Array[];at:number}>(),styles=new Map<string,Inline&{node:HTMLStyleElement;media?:string;disabled?:boolean}>(),pendingImages=new Map<StyleNode,{url:string;attribute:string}>(),inline=new Map<StyleNode,Inline>(),used=new WeakSet<Node>();
 let stack:StyleNode[]=[document.body],canonical=false,authoritativeInline=false,base='https://invalid.local/',bytes=0,styleSequence=0,minimumStyleSequence=0;
 const inlineResource=(url:string)=>{const known=local.get(url);if(known)return known.url;const value=decodeChromeInlineResource(url);if(!value||bytes+value.bytes.length>33554432)return;const owned=URL.createObjectURL(new Blob([new Uint8Array(value.bytes)],{type:value.mime}));local.set(url,{id:'inline-data',url:owned,mime:value.mime});completed.set(url,{id:'inline-data',size:value.bytes.length});bytes+=value.bytes.length;return owned;};
 const css=(item:Inline,text=item.text)=>{item.links.clear();return safeDailyCss(text,item.url,url=>{item.links.add(url);return local.get(url)?.url??inlineResource(url);});};
 const paintInline=(node:StyleNode,item:Inline)=>{const text=css(item,'x{'+item.text+'}');node.style.cssText=text.slice(text.indexOf('{')+1,text.lastIndexOf('}'));};
 const paintImage=(node:StyleNode,item:{url:string;attribute:string})=>{const resource=local.get(item.url);if(resource&&node.getAttribute(item.attribute)!==resource.url)node.setAttribute(item.attribute,resource.url);};
 const bindInline=(node:StyleNode,text:string)=>{if(!text){inline.delete(node);node.style.cssText='';return;}const item:Inline={text,url:base,links:new Set()};inline.set(node,item);paintInline(node,item);};
 const bindResource=(node:StyleNode,url:string,attribute='src')=>{inlineResource(url);const item={url,attribute};pendingImages.set(node,item);paintImage(node,item);};
 const shadowSheets=new Map<ShadowRoot,Array<Inline&{sheet:CSSStyleSheet;href?:string;media:string;disabled:boolean}>>();
 const paintShadowSheet=(item:Inline&{sheet:CSSStyleSheet;href?:string;media:string;disabled:boolean})=>{const text=css(item,item.href?cssResources.get(item.href)??'':item.text),media=item.media&&!/[{};]/.test(item.media)?item.media:'';item.sheet.replaceSync(item.disabled?'':media?'@media '+media+'{'+text+'}':text);};
 const shadow=(root:ShadowRoot,values:NonNullable<ChromeNode['shadowStyles']>)=>{const previous=shadowSheets.get(root)??[],next=values.slice(0,128).map((value,index)=>{let item=previous[index];if(!item)item={...value,sheet:new CSSStyleSheet(),links:new Set()};if(item.text!==value.text||item.url!==value.url||item.href!==value.href||item.media!==value.media||item.disabled!==value.disabled||!previous[index]){Object.assign(item,value);paintShadowSheet(item);}return item;});shadowSheets.set(root,next);if(root.adoptedStyleSheets.length!==next.length||next.some((item,index)=>root.adoptedStyleSheets[index]!==item.sheet))root.adoptedStyleSheets=next.map(item=>item.sheet);};
 const paintSheet=(item:Inline&{node:HTMLStyleElement;media?:string;disabled?:boolean})=>{const text=css(item);if(item.node.textContent!==text)item.node.textContent=text;if(item.node.media!==(item.media??''))item.node.media=item.media??'';if(item.node.disabled!==!!item.disabled)item.node.disabled=!!item.disabled;};
 const refreshUrl=(url:string)=>{for(const [root,items]of shadowSheets){if(!root.host.isConnected){shadowSheets.delete(root);continue;}for(const item of items)if(item.links.has(url))paintShadowSheet(item);}for(const item of styles.values())if(item.links.has(url))paintSheet(item);for(const [node,item]of inline){if(!node.isConnected){inline.delete(node);continue;}if(item.links.has(url))paintInline(node,item);}for(const [node,item]of pendingImages){if(!node.isConnected){pendingImages.delete(node);continue;}if(item.url===url)paintImage(node,item);}};
 const style=(id:string,text:string,url:string,options?:{media?:string;disabled?:boolean})=>{let item=styles.get(id);const changed=!item||item.text!==text||item.url!==url;if(!item){const node=document.createElement('style');document.head.append(node);item={node,text,url,links:new Set()};styles.set(id,item);}item.text=text;item.url=url;if(options){item.media=options.media;item.disabled=options.disabled;}if(changed)paintSheet(item);else{if(item.node.media!==(item.media??''))item.node.media=item.media??'';if(item.node.disabled!==!!item.disabled)item.node.disabled=!!item.disabled;}};
 const attributes=(node:StyleNode,attrs:Record<string,string>,resources?:Record<string,string>)=>{
  if(node instanceof HTMLAnchorElement&&attrs.href==='#')node.setAttribute('href','#');
  for(const [name,value]of Object.entries(attrs)){if(node instanceof SVGElement&&safeChromeSvgAttribute(name,value)){if(name==='xlink:href')node.setAttributeNS('http://www.w3.org/1999/xlink',name,value);else node.setAttribute(name,value);continue;}if(name.startsWith('data-chrome-')||name.startsWith('data-butler-')&&name!=='data-butler-style')continue;if(name==='data-butler-style'){bindInline(node,value);continue;}if(!/^(?:id|class|name|type|placeholder|title|alt|role|enterkeyhint|aria-[\w-]+|data-[\w-]+|disabled|hidden|readonly|required|multiple|rows|cols|colspan|rowspan|min|max|step|maxlength|for|open|slot|value|dir|lang)$/.test(name)||name.startsWith('on')||value.length>8000)continue;if(name==='type'&&['file','hidden'].includes(value))continue;node.setAttribute(name,value);}
  if(node instanceof HTMLInputElement||node instanceof HTMLTextAreaElement)node.readOnly=true;if(node instanceof HTMLSelectElement||node instanceof HTMLButtonElement||node instanceof HTMLInputElement&&['checkbox','radio'].includes(node.type))node.disabled=true;
  for(const [attribute,url]of Object.entries(resources??{}))if((node instanceof HTMLImageElement&&attribute==='src')||(node instanceof HTMLVideoElement&&attribute==='poster'))bindResource(node,url,attribute);
 };
 const token=(t:DailyPreviewToken)=>{
  if(t.kind==='style'){if(!authoritativeInline)style(t.id,t.text,t.url);return;}if(t.kind==='stylesheet'){if(!styles.has(t.url))style(t.url,'',t.url);return;}if(canonical)return;
  if(t.kind==='text'){if(stack.at(-1)?.tagName!=='HEAD')stack.at(-1)!.append(document.createTextNode(t.text));return;}if(t.kind==='end'){const at=stack.findLastIndex(n=>n.localName.toLowerCase()===t.tag.toLowerCase());if(at>0)stack.length=at;return;}
  if(t.tag==='html'){attributes(document.documentElement,t.attrs);return;}if(t.tag==='head'){stack.push(document.head);return;}if(t.tag==='body'){stack=[document.body];attributes(document.body,t.attrs);return;}
  if(!safeChromeElement(t.tag,t.namespace)||stack.at(-1)===document.head)return;const node=t.namespace==='svg'?document.createElementNS('http://www.w3.org/2000/svg',t.tag):document.createElement(t.tag);attributes(node,t.attrs,t.resources);stack.at(-1)!.append(node);if(!t.void)stack.push(node);
 };
 const root=(value:NonNullable<ChromeNode['documentElement']>)=>{const html=document.documentElement,attrs=Object.fromEntries(Object.entries(value.attrs??{}).filter(([name,text])=>/^(id|class|dir|lang)$/.test(name)&&typeof text==='string'));for(const name of ['id','class','dir','lang'])if(!(name in attrs))html.removeAttribute(name);attributes(html,attrs);bindInline(html,Object.entries(value.style??{}).filter(([name,text])=>name.length<100&&typeof text==='string'&&text.length<4096).map(([name,text])=>name+':'+text).join(';'));};
 const apply=(raw:DailyPreviewEvent)=>{
  const event=assembler.read(raw);if(!event)return;if(event.kind==='html'){for(const t of event.tokens)token(t);return;}
  // A retained page already has the latest styles. Reconnecting may replay the
  // resource history, but must not repaint older layouts on that same document.
  if(event.kind==='inline-styles'&&event.sequence!==undefined){if(!Number.isSafeInteger(event.sequence)||event.sequence<1)throw Error('Style sequence');if(event.sequence<minimumStyleSequence||event.sequence<=styleSequence)return;styleSequence=event.sequence;}
  if(event.kind==='inline-styles'){authoritativeInline=true;if(event.manifest){manifest=event.styles;const keep=new Set(manifest.map(s=>s.id));for(const [id,item]of styles)if(!keep.has(id)){item.node.remove();styles.delete(id);}let previous:Node|null=null;for(const s of manifest){style(s.id,s.href?cssResources.get(s.href)??'':s.text,s.href??s.url,s);const node=styles.get(s.id)!.node,at:Node|null=previous?previous.nextSibling:[...document.head.children].find(n=>n instanceof HTMLStyleElement&&[...styles.values()].some(v=>v.node===n))??null;if(node!==at)document.head.insertBefore(node,at);if(node.disabled!==!!s.disabled)node.disabled=!!s.disabled;previous=node;}return;}const keep=new Set(event.styles.map(s=>s.id));for(const [id,item]of styles)if((id.startsWith('inline-')||id.startsWith('source-inline-'))&&!keep.has(id)){item.node.remove();styles.delete(id);}for(const s of event.styles)style(s.id,s.text,s.url);return;}
  if(event.kind!=='resource'||completed.get(event.url)?.id===event.id||!(/^(?:text\/css|image\/(?:png|jpeg|gif|webp|svg\+xml|avif)|font\/|application\/(?:font|x-font))/.test(event.mime)))return;
  let buffer=buffers.get(event.id);if(!buffer){const old=completed.get(event.url);if(event.offset||event.size>4194304||bytes+event.size>33554432+(old?Math.min(old.size,event.size):0))return;buffer={url:event.url,mime:event.mime,charset:event.charset,size:event.size,parts:[],at:0};buffers.set(event.id,buffer);bytes+=event.size;}
  if(buffer.at!==event.offset||buffer.size!==event.size)return;const binary=atob(event.data),data=Uint8Array.from(binary,c=>c.charCodeAt(0));if(buffer.at+data.length>buffer.size)return;buffer.parts.push(data);buffer.at+=data.length;if(buffer.at!==buffer.size)return;
  const whole=new Uint8Array(buffer.size);let at=0;for(const part of buffer.parts){whole.set(part,at);at+=part.length;}buffers.delete(event.id);const prior=completed.get(event.url);if(prior)bytes-=prior.size;completed.set(event.url,{id:event.id,size:buffer.size});
  if(event.mime==='text/css'){let text:string;try{text=new TextDecoder(buffer.charset??'utf-8').decode(whole);}catch{text=new TextDecoder().decode(whole);}cssResources.set(event.url,text);for(const items of shadowSheets.values())for(const item of items)if(item.href===event.url)paintShadowSheet(item);if(manifest){for(const s of manifest)if(s.href===event.url)style(s.id,text,event.url,s);}else style(event.url,text,event.url);}
  else{const old=local.get(event.url);if(old)URL.revokeObjectURL(old.url);local.set(event.url,{id:event.id,mime:event.mime,url:URL.createObjectURL(new Blob([whole],{type:event.mime}))});refreshUrl(event.url);}
 };
 return {apply,root,shadow,setBase:(url:string)=>{base=url;},canonical:()=>{canonical=true;stack=[document.body];},
  requireStyles:(sequence:number)=>{minimumStyleSequence=Math.max(minimumStyleSequence,sequence);},
  stylesReady:()=>styleSequence>=minimumStyleSequence&&(!manifest||manifest.every(s=>!s.href||s.disabled||s.media&&!matchMedia(s.media).matches||cssResources.has(s.href))),
  // Keep the first streamed tree when the authoritative snapshot takes over.
  // Replacing already visible elements restarts CSS animations and image paint.
  // The caller supplies only an unclaimed node at this exact sibling position;
  // keyed elements still require their HTML id, never a same-tag substitute.
  take:(value:ChromeNode,candidate?:Node)=>{
   let node:Node|undefined;
   if(typeof value.text==='string'){if(candidate?.nodeType===Node.TEXT_NODE)node=candidate;}
   else if(value.tag==='body')node=document.body;
   // A live replacement can insert the same HTML id before retiring its
   // previous owner. Only hydrate the unclaimed sibling supplied by the
   // renderer. A document-wide lookup can transfer an already bound node.
   else if(value.attrs?.id){if(candidate instanceof Element&&candidate.id===value.attrs.id&&candidate.localName===value.tag)node=candidate;}
   else if(candidate instanceof Element&&!candidate.id&&candidate.localName===value.tag&&(candidate.getAttribute('class')??'')===(value.attrs?.class??''))node=candidate;
   if(node instanceof Element&&node.namespaceURI!==(value.namespace==='svg'?'http://www.w3.org/2000/svg':'http://www.w3.org/1999/xhtml'))return;
   if(node&&!used.has(node)){used.add(node);return node;}
  },
  inline:bindInline,resource:bindResource,forget:(node:Node)=>{if(node instanceof ShadowRoot){node.adoptedStyleSheets=[];shadowSheets.delete(node);}if(node instanceof HTMLElement||node instanceof SVGElement){inline.delete(node);pendingImages.delete(node);}},
  beginReplay:()=>{assembler.clear();for(const value of buffers.values())bytes-=value.size;buffers.clear();},
  reset:()=>{root({attrs:{},style:{}});assembler.clear();for(const r of local.values())URL.revokeObjectURL(r.url);for(const s of styles.values())s.node.remove();styles.clear();for(const root of shadowSheets.keys())root.adoptedStyleSheets=[];shadowSheets.clear();manifest=undefined;cssResources.clear();local.clear();completed.clear();buffers.clear();pendingImages.clear();inline.clear();stack=[document.body];canonical=false;authoritativeInline=false;bytes=0;styleSequence=0;minimumStyleSequence=0;},
 };
}
