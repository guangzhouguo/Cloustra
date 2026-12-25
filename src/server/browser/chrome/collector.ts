import {parseChromeBackground,projectChromeBackground,type ChromeBackgroundSource} from '../../../shared/chrome-background.js';
import type {ChromeNode,ChromeOp,ChromeFont} from '../../../shared/chrome-browser.js';
import {packChromeWire} from '../../../shared/chrome-wire.js';
import {safeChromeElement,safeChromeSvgAttribute} from '../../../shared/chrome-dom-policy.js';
export interface CollectorOptions {documentId:string;tags:string[];attrs:string[];styles:string[];nodeLimit:number;depthLimit:number;resources:Record<string,string>;fonts?:ChromeFont[];progressive?:boolean;localRendering?:boolean}
/** Runs in the website realm. Its output remains untrusted transport data. */
export function installChromeCollector(options:CollectorOptions){
 let root=document.body;const ids=new WeakMap<Node,number>(),refs=new Map<number,Node>(),tags=new Set(options.tags),attrs=new Set(options.attrs);
 let next=1,revision=0,timer:ReturnType<typeof setTimeout>|undefined,seedTimer:ReturnType<typeof setTimeout>|undefined,active=true,seeding=options.progressive===true,leaseId:string|null=null,seq=0,acknowledged=0;
 const emit=(value:unknown)=>(window as any).__butlerChromeEmit(JSON.stringify(packChromeWire({documentId:options.documentId,...value as object})));
 const failed=()=>{if(active){active=false;void emit({error:'页面超出当前支持范围'}).catch(()=>{});}};
 const identify=(node:Node)=>{if(!ids.has(node)){ids.set(node,next);next++;}const id=ids.get(node)!;refs.set(id,node);return id;};
 // Website components and named form controls can shadow the DOM style property.
 const htmlStyle=Object.getOwnPropertyDescriptor(HTMLElement.prototype,'style')!.get!,svgStyle=Object.getOwnPropertyDescriptor(SVGElement.prototype,'style')!.get!;
 const inlineStyle=(node:HTMLElement|SVGElement):CSSStyleDeclaration=>(node instanceof SVGElement?svgStyle:htmlStyle).call(node);
 const frames=new WeakMap<Element,string>(),sensitiveInputs=new WeakSet<HTMLInputElement>();
 const backgroundSources=new WeakMap<Node,ChromeBackgroundSource[]>();
 const visualSources=new WeakMap<Node,{source:string;version:number}>();
 const shadowObservers=new Map<ShadowRoot,{observer:MutationObserver;settled:()=>void}>(),capturedShadows=new WeakMap<Element,ShadowRoot>(),restores:(()=>void)[]=[];
 const mutations=(records:MutationRecord[])=>{for(const node of refs.values()){const value=visualSources.get(node);if(!value||!(node instanceof Element)||node instanceof HTMLImageElement)continue;if(records.some(record=>node===record.target||node.contains(record.target)||record.target instanceof Element&&record.target.contains(node)))value.version++;}schedule();};
 const observeShadow=(root:ShadowRoot)=>{if(shadowObservers.has(root))return;if(shadowObservers.size>=256)throw Error('shadow root limit');const observer=new MutationObserver(mutations);observer.observe(root,{subtree:true,childList:true,characterData:true,attributes:true});const settled=()=>schedule();root.addEventListener('load',settled,true);root.addEventListener('error',settled,true);shadowObservers.set(root,{observer,settled});};
 const shadow=(node:Element)=>node.shadowRoot??capturedShadows.get(node);
 const children=(node:Node)=>{const root=options.localRendering&&node instanceof Element?shadow(node):undefined;if(root)observeShadow(root);return [...node.childNodes,...(root?[root]:[])];};
 const attach=Element.prototype.attachShadow;const attachOwned=function(this:Element,options:ShadowRootInit){const root=attach.call(this,options);try{capturedShadows.set(this,root);observeShadow(root);schedule();}catch{failed();}return root;};if(options.localRendering){Element.prototype.attachShadow=attachOwned;restores.push(()=>{if(Element.prototype.attachShadow===attachOwned)Element.prototype.attachShadow=attach;});}
 const shadowStyles=(root:ShadowRoot)=>{let bytes=0;const result:Array<{url:string;href?:string;text:string;media:string;disabled:boolean}>=[];for(const sheet of [...root.styleSheets,...root.adoptedStyleSheets]){try{let text='';for(const rule of sheet.cssRules){if(rule.cssText.length>1048576)throw Error('shadow CSS rule limit');text+=rule.cssText+'\n';}bytes+=text.length;if(bytes>3145728)throw Error('shadow CSS limit');result.push({url:sheet.href??location.href,text,media:sheet.media.mediaText,disabled:sheet.disabled});}catch(error){if(!sheet.href)throw error;result.push({url:sheet.href,href:sheet.href,text:'',media:sheet.media.mediaText,disabled:sheet.disabled});}}return result;};
 const resourceKey=(node:Node)=>{const source=node instanceof HTMLImageElement?node.currentSrc||node.src:'',previous=visualSources.get(node),version=previous?.source===source?previous.version:(previous?.version??0)+1;visualSources.set(node,{source,version});return 'node:'+identify(node)+':'+version;};
 const state=(node:Node):ChromeNode|null=>{
  if(options.localRendering&&node instanceof ShadowRoot){observeShadow(node);return {id:identify(node),tag:'#shadow-root',namespace:'shadow',shadowStyles:shadowStyles(node)};}
  if(node.nodeType===Node.TEXT_NODE)return {id:identify(node),text:node.textContent??''};
  if(!(node instanceof HTMLElement)&&!(node instanceof SVGSVGElement)&&!(options.localRendering&&node instanceof SVGElement))return null;
  const namespace=options.localRendering&&node instanceof SVGElement?'svg' as const:undefined,tag=namespace?node.localName:node.tagName.toLowerCase();
  if(namespace&&!safeChromeElement(tag,namespace))return null;
  // source is inert selection metadata; img.currentSrc carries the chosen image.
  if(['script','style','link','meta','base','noscript','template','source'].includes(tag)||node instanceof HTMLInputElement&&node.type==='hidden')return null;
  const computed=options.localRendering?inlineStyle(node):getComputedStyle(node);if(!options.localRendering&&computed.display==='none'&&node!==root&&!['option','optgroup'].includes(tag))return null;
  const properties:Record<string,string>={};for(const a of node.attributes)if(!a.name.startsWith('data-chrome-')&&(!a.name.startsWith('data-butler-')||a.name==='data-butler-media'&&node instanceof HTMLMediaElement))if(namespace?safeChromeSvgAttribute(a.name,a.value):attrs.has(a.name)||options.localRendering&&/^(data-|aria-|name$|dir$|lang$|hidden$)/.test(a.name))properties[a.name]=a.value.slice(0,namespace?64000:8000);
  // Preserve link/attribute CSS semantics without giving the replica a URL to
  // navigate. The source node ID remains the only navigation target.
  if(options.localRendering&&node instanceof HTMLAnchorElement&&node.hasAttribute('href'))properties.href='#';
  if(node instanceof HTMLOptionElement)properties.value=node.value;
  const style:Record<string,string>={};for(const name of options.localRendering?[...computed].slice(0,128):options.styles){const value=computed.getPropertyValue(name);if(value&&(options.localRendering||!/url\s*\(|[\\<>]/i.test(value)))style[name]=value;}
  if(options.localRendering&&(node instanceof HTMLMediaElement||!safeChromeElement(tag,namespace)||node instanceof HTMLInputElement&&node.type==='file')){const rendered=getComputedStyle(node),rect=node.getBoundingClientRect();if(rendered.display==='none'||rendered.visibility==='hidden'||rect.width<1||rect.height<1)style.display='none';}
  if(options.localRendering&&node instanceof HTMLIFrameElement&&frames.has(node))return {id:identify(node),tag:'iframe',attrs:{...properties,...(node.hasAttribute('width')?{width:node.width}:{}),...(node.hasAttribute('height')?{height:node.height}:{}),...(/^[01]$/.test(node.frameBorder)?{frameborder:node.frameBorder}:{})},style,frameDocumentId:frames.get(node)};
  if(options.localRendering&&node instanceof HTMLMediaElement)return {id:identify(node),tag:'button',attrs:{...properties,type:'button'},style,unsupported:'media'};
  if(node instanceof SVGSVGElement&&!options.localRendering)return {id:identify(node),tag:'img',attrs:properties,style,resourceId:options.resources[resourceKey(node)]};
  if(!(options.localRendering?safeChromeElement(tag,namespace):tags.has(tag))||!options.localRendering&&(!!node.shadowRoot||node instanceof HTMLElement&&node.isContentEditable))return {id:identify(node),tag:'div',attrs:properties,style,resourceId:options.resources[resourceKey(node)],unsupported:'此网页组件暂不支持：'+tag};
  const layers=parseChromeBackground(computed.backgroundImage,location.href);if(layers)backgroundSources.set(node,layers);else backgroundSources.delete(node);
  const interaction=options.localRendering?(window as any).__butlerInteraction?.(node):undefined;
  const result:ChromeNode={...(interaction?{interaction}:{}),id:identify(node),tag,...(namespace?{namespace}:{}),...(layers?{backgroundImages:projectChromeBackground(layers,options.resources)}:{}),attrs:properties,style,scrollTop:node===root?document.scrollingElement?.scrollTop??0:node.scrollTop,scrollLeft:node===root?document.scrollingElement?.scrollLeft??0:node.scrollLeft};
  // An open dialog can be either nonmodal or in the browser top layer.
  if(options.localRendering&&typeof HTMLDialogElement!=='undefined'&&node instanceof HTMLDialogElement)result.modal=node.matches(':modal');
  if(node===root){result.fonts=options.fonts??[];
   // The body tree alone loses script-set rem sizing and html selectors.
   // Carry their live state with the root delta, without copying website code.
   if(options.localRendering){const html=document.documentElement,rootStyle=inlineStyle(html);result.documentElement={attrs:Object.fromEntries([...html.attributes].filter(a=>/^(id|class|dir|lang)$/.test(a.name)).map(a=>[a.name,a.value.slice(0,8000)])),style:Object.fromEntries([...rootStyle].slice(0,128).map(name=>[name,rootStyle.getPropertyValue(name)+(rootStyle.getPropertyPriority(name)?' !important':'')]).filter(([name,text])=>name.length<=100&&text.length<=4096))};}
  }
  if(node instanceof HTMLInputElement){if(node.type==='password'||/(^|\s)(one-time-code|current-password|new-password)(\s|$)/i.test(node.autocomplete))sensitiveInputs.add(node);if(node.type!=='file'&&!sensitiveInputs.has(node))result.value=node.value;result.checked=node.checked;if(node.type==='file')result.unsupported='暂不支持文件上传';}
  if(node instanceof HTMLTextAreaElement||node instanceof HTMLSelectElement)result.value=node.value;
  // Preserve source-owned Enter commands without copying any website code.
  if(node instanceof HTMLTextAreaElement)result.remoteEnter=['search','go','send','done'].includes(node.enterKeyHint)||['searchbox','combobox'].includes(node.getAttribute('role')??'')||node.rows===1&&typeof node.onkeydown==='function';
  if(node instanceof HTMLImageElement){result.resourceId=options.resources[node.currentSrc||node.src]??options.resources[resourceKey(node)];if(options.localRendering)result.resourceUrl=node.currentSrc||node.src;}
  return result;
 };
 const read=()=>{for(const [root,{observer,settled}]of shadowObservers)if(!root.host.isConnected){observer.disconnect();root.removeEventListener('load',settled,true);root.removeEventListener('error',settled,true);shadowObservers.delete(root);}root=document.body;if(!root)throw Error('页面正在变化');let count=0;const walk=(node:Node,depth:number):ChromeNode|null=>{const value=state(node);if(!value)return null;if(++count>options.nodeLimit||depth>options.depthLimit)throw Error('页面超出当前支持范围');if(!value.unsupported&&(options.localRendering||value.style?.display!=='none'||value.tag==='option'||value.tag==='optgroup')&&(node.nodeType===Node.ELEMENT_NODE||node instanceof ShadowRoot))value.children=children(node).map(child=>walk(child,depth+1)).filter((n):n is ChromeNode=>!!n);return value;};return [walk(root,0)!];};
 const indexed=(nodes:ChromeNode[])=>{const map=new Map<number,{node:ChromeNode;parent:number;before:number|null}>();const walk=(nodes:ChromeNode[],parent:number)=>nodes.forEach((node,i)=>{map.set(node.id,{node,parent,before:nodes[i+1]?.id??null});walk(node.children??[],node.id);});walk(nodes,0);return map;};
 let previous=seeding?[{...state(root)!,children:[]}]:read(),previousIndex=indexed(previous),title=document.title,url=location.href,dirty=false,resourcesDirty=false;const scrolled=new Set<number>();
 const shallow=(node:ChromeNode)=>{const {children,...rest}=node;return rest;};
 const publish=async(ops:ChromeOp[])=>{if(ops.length||!seeding&&acknowledged!==seq){if(!seeding)acknowledged=seq;await emit({revision:++revision,ops,appliedLeaseId:seeding?null:leaseId,appliedSeq:seeding?0:seq});}};
 const flush=async()=>{
  timer=undefined;if(!active||seeding)return;
  try{if(!dirty){const changed=new Set<number>();
   if(resourcesDirty){resourcesDirty=false;for(const [id,{node:prior}] of previousIndex){const source=refs.get(id);let resourceId:string|undefined;
    if(source instanceof HTMLImageElement)resourceId=options.resources[source.currentSrc||source.src]??options.resources[resourceKey(source)];
    else if(source instanceof SVGSVGElement||prior.unsupported)resourceId=options.resources[resourceKey(source!)];
    const background=source?backgroundSources.get(source):undefined;if(background){const next=projectChromeBackground(background,options.resources);if(JSON.stringify(prior.backgroundImages)!==JSON.stringify(next)){prior.backgroundImages=next;changed.add(id);}}
    if(prior.resourceId!==resourceId){prior.resourceId=resourceId;changed.add(id);}
   }const prior=previousIndex.get(ids.get(root)!)?.node,fonts=options.fonts??[];if(prior&&JSON.stringify(prior.fonts??[])!==JSON.stringify(fonts)){prior.fonts=fonts;changed.add(prior.id);}}
   for(const id of scrolled){const prior=previousIndex.get(id)?.node,node=refs.get(id),target=node===root?document.scrollingElement:node;if(!prior||!(target instanceof Element))continue;const top=target.scrollTop,left=target.scrollLeft;if(prior.scrollTop!==top||prior.scrollLeft!==left){prior.scrollTop=top;prior.scrollLeft=left;changed.add(id);}}scrolled.clear();await publish([...changed].map(id=>({kind:'state',id,node:shallow(previousIndex.get(id)!.node)})));return;}
   dirty=false;resourcesDirty=false;scrolled.clear();const current=read(),old=previousIndex,now=indexed(current),ops:ChromeOp[]=[];
   // Place parents first and siblings from right to left, so every anchor exists.
   // Move surviving descendants before deleting their old ancestors.
   const place=(values:ChromeNode[],parent:number)=>{for(let i=values.length-1;i>=0;i--){const node=values[i],id=node.id,before=values[i+1]?.id??null,prior=old.get(id),value=shallow(node);
    if(!prior)ops.push({kind:'insert',parent,before,node:{...value,children:[]}});
    else{if(parent!==prior.parent||before!==prior.before)ops.push({kind:'move',id,parent,before});if(JSON.stringify(value)!==JSON.stringify(shallow(prior.node)))ops.push('text'in value?{kind:'text',id,text:value.text??''}:{kind:'state',id,node:value});}
    place(node.children??[],id);
   }};place(current,0);
   for(const [id] of old)if(!now.has(id)){ops.push({kind:'remove',id});refs.delete(id);}
   if(document.title!==title||location.href!==url){title=document.title;url=location.href;ops.push({kind:'meta',title,url});}
   previous=current;previousIndex=now;await publish(ops);
  }catch{failed();}
 };
 const scheduleRead=()=>{if(active&&!seeding&&!timer)timer=setTimeout(()=>{void flush();},50);};
 const schedule=()=>{dirty=true;scheduleRead();};
 const scroll=(event:Event)=>{const node=event.target===document?root:event.target;if(node instanceof Node){const id=ids.get(node);if(id)scrolled.add(id);}scheduleRead();};
 const observer=new MutationObserver(mutations);observer.observe(document.documentElement,{subtree:true,childList:true,characterData:true,attributes:true});
 const loaded=(event:Event)=>{const node=event.target;if(node instanceof HTMLElement&&['IFRAME','EMBED','OBJECT'].includes(node.tagName)){const value=visualSources.get(node);if(value)value.version++;}schedule();};
 for(const event of ['input','change'])document.addEventListener(event,schedule,true);document.addEventListener('scroll',scroll,true);document.addEventListener('load',loaded,true);
 for(const [prototype,name] of [[HTMLInputElement.prototype,'value'],[HTMLInputElement.prototype,'checked'],[HTMLTextAreaElement.prototype,'value'],[HTMLSelectElement.prototype,'value'],[HTMLOptionElement.prototype,'selected']] as const){const d=Object.getOwnPropertyDescriptor(prototype,name);if(d?.set){const set=d.set;Object.defineProperty(prototype,name,{...d,set(value:unknown){set.call(this,value);schedule();}});restores.push(()=>Object.defineProperty(prototype,name,d));}}
 for(const name of ['pushState','replaceState'] as const){const original=history[name];history[name]=function(...args:Parameters<History[typeof name]>){const result=original.apply(this,args);schedule();return result;};restores.push(()=>{history[name]=original;});}
 window.addEventListener('popstate',schedule);window.addEventListener('hashchange',schedule);window.addEventListener('resize',schedule);
 // Snapshots must match the published revision, including while the initial tree is still seeding.
 (window as any).__butlerChromeCollector={documentId:options.documentId,get active(){return active;},get revision(){return revision;},get appliedLeaseId(){return leaseId;},get appliedSeq(){return seq;},flush:()=>{clearTimeout(timer);return flush();},styleChanged:()=>{if(shadowObservers.size)schedule();},snapshot:()=>{if(timer){clearTimeout(timer);void flush();}return previous;},node:(id:number)=>refs.get(id),interaction:(node:HTMLElement)=>(window as any).__butlerInteraction?.(node),frame:(node:HTMLIFrameElement,id:string)=>{if(!(node instanceof HTMLIFrameElement)||!node.isConnected)throw Error('frame owner');frames.set(node,id);schedule();return identify(node);},backgroundUrls:(offset=0)=>[...new Set([...refs.values()].flatMap(node=>(backgroundSources.get(node)??[]).flatMap(layer=>'url'in layer?[layer.url]:[])))].slice(offset,offset+129),resourceKey,visuals:(offset=0)=>[...refs].filter(([,node])=>node instanceof HTMLImageElement||node instanceof SVGSVGElement||node instanceof HTMLElement&&['CANVAS','EMBED','OBJECT','IFRAME'].includes(node.tagName)).slice(offset,offset+129).map(([id])=>id),mark:(lease:string,n:number)=>{leaseId=lease;seq=n;scheduleRead();},resources:(values:Record<string,string>,fonts:ChromeFont[])=>{const fontLayoutChanged=JSON.stringify(options.fonts??[])!==JSON.stringify(fonts);options.resources=values;options.fonts=fonts;resourcesDirty=true;if(fontLayoutChanged)schedule();else scheduleRead();},dispose:()=>{active=false;clearTimeout(timer);clearTimeout(seedTimer);observer.disconnect();for(const [root,{observer,settled}]of shadowObservers){observer.disconnect();root.removeEventListener('load',settled,true);root.removeEventListener('error',settled,true);}shadowObservers.clear();restores.forEach(r=>r());for(const event of ['input','change'])document.removeEventListener(event,schedule,true);document.removeEventListener('scroll',scroll,true);document.removeEventListener('load',loaded,true);window.removeEventListener('popstate',schedule);window.removeEventListener('hashchange',schedule);window.removeEventListener('resize',schedule);refs.clear();}};
 if(!seeding)return previous;
 const stack=[{nodes:children(root),index:0,parent:previous[0],depth:1}],seen=new Set([previous[0].id]);let total=1;
 const take=()=>{const ops:ChromeOp[]=[],deadline=performance.now()+4;let visits=0;
  while(stack.length&&visits++<128&&performance.now()<deadline){const frame=stack.at(-1)!;if(frame.index>=frame.nodes.length){stack.pop();continue;}const source=frame.nodes[frame.index++],value=state(source);if(!value||seen.has(value.id))continue;if(++total>options.nodeLimit||frame.depth>options.depthLimit)throw Error('collector-limit');seen.add(value.id);
   const descend=!value.unsupported&&(options.localRendering||value.style?.display!=='none'||value.tag==='option'||value.tag==='optgroup')&&(source.nodeType===Node.ELEMENT_NODE||source instanceof ShadowRoot);if(descend)value.children=[];(frame.parent.children??=[]).push(value);ops.push({kind:'insert',parent:frame.parent.id,before:null,node:{...shallow(value),...(descend?{children:[]}:{})}});if(descend)stack.push({nodes:children(source),index:0,parent:value,depth:frame.depth+1});
  }return ops;
 };
 const pump=async()=>{seedTimer=undefined;if(!active)return;try{const ops=take();await publish(ops);if(!active)return;if(stack.length){seedTimer=setTimeout(()=>{void pump();},0);return;}previousIndex=indexed(previous);seeding=false;await flush();if(active)await emit({ready:true});}catch{failed();}};
 take();previousIndex=indexed(previous);seedTimer=setTimeout(()=>{void pump();},0);
 return JSON.stringify(packChromeWire({documentId:options.documentId,revision:0,appliedLeaseId:null,appliedSeq:0,nodes:previous,title,url,sourceReadyState:document.readyState}));
}
