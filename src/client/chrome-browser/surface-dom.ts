import {inlinePngBackground} from '../../shared/chrome-wire';
import {startInlinePlayback} from './inline-playback';
import {websiteLoginForm} from '../../shared/website-login-form';
import {createEmbeddedSurfaces} from './embedded-surfaces';
import {DailyPreviewAssembler} from '../../shared/daily-chrome-preview-wire';
import {validateChromeBackground,type ChromeBackgroundLayer} from '../../shared/chrome-background';
import type {ChromeAction,ChromeDelta,ChromeNode,ChromeSnapshot,ChromeFont} from '../../shared/chrome-browser';
import type {createLocalEdits} from './local-edits';
import type {createNetworkPreview} from './network-preview';
import {safeChromeElement,safeChromeSvgAttribute} from '../../shared/chrome-dom-policy';
/** Serialized trusted renderer, never website JavaScript. No closure dependencies. */
export function runChromeSurface(config:{tags:string[];attrs:string[];styles:string[]},editsFactory:typeof createLocalEdits,networkFactory?:typeof createNetworkPreview){
 const tags=new Set(config.tags),attrs=new Set(config.attrs),styles=new Set(config.styles),nodes=new Map<number,Node>(),edits=editsFactory(),resources=new Map<string,string>(),images=new Map<number,string>(),backgrounds=new Map<number,ChromeBackgroundLayer[]>(),composing=new Set<Node>(),remoteEnter=new WeakSet<Node>();
 let inlineVideo=false,stopPlayback:(()=>void)|undefined;
 let websiteUrl='',observeLogin:(()=>void)|undefined;
 let port:MessagePort|undefined,documentId='',revision=0,rootId=0,applying=false,actionId=0;
 const modalDialogs=new Map<HTMLDialogElement,boolean>(),controlledDialogs=new WeakSet<HTMLDialogElement>();
 const childDrafts=new Map<string,number>(),assembler=new DailyPreviewAssembler(),embedded=createEmbeddedSurfaces(m=>{if(m.type==='drafts'){childDrafts.set(m.frameDocumentId,m.count);notifyDrafts();}else port?.postMessage({...m,documentId});});
 let demandGeneration=0;const demanded=new Map<number,number>();
 let localScroll=false,canonical=true,network:ReturnType<typeof createNetworkPreview>|undefined;
 // Snapshot and stylesheet packets travel separately. A newly attached replica
 // must not paint naked DOM, or replay obsolete layouts before the source's
 // current cascade arrives. This is a first-paint barrier, not a page-load wait.
 let paintBarrier:HTMLStyleElement|undefined,paintTimer:ReturnType<typeof setTimeout>|undefined,paintStarted=false,paintFrame:number|undefined;
 const reveal=()=>{paintBarrier?.remove();paintBarrier=undefined;clearTimeout(paintTimer);};
 // Streaming can show the body before its canonical snapshot arrives. Once
 // content has reached a paint opportunity, a later snapshot must not hide it.
 const observePaint=()=>{if(!network||paintStarted||paintFrame!==undefined)return;const scope=documentId;paintFrame=requestAnimationFrame(()=>{paintFrame=undefined;if(scope!==documentId||paintStarted)return;paintStarted=[...document.body.childNodes].some(node=>node.nodeType===Node.TEXT_NODE?!!node.textContent?.trim():node instanceof Element&&!['SCRIPT','STYLE','LINK','META','TEMPLATE'].includes(node.tagName));});};
 const waitForStyles=(sequence:number|undefined)=>{if(!network||paintStarted||!Number.isSafeInteger(sequence)||!sequence||sequence<1)return;paintStarted=true;network.requireStyles(sequence);if(network.stylesReady())return;paintBarrier=document.createElement('style');paintBarrier.textContent='html:root{opacity:0!important}';document.head.append(paintBarrier);
  // Missing/unsupported CSS must not turn the entire document permanently
  // blank. Normal delivery reveals immediately; only resource failure uses
  // the same best-effort unstyled fallback as an ordinary browser.
  paintTimer=setTimeout(reveal,5000);
 };
 const allowedAttr=(name:string)=>!name.startsWith('data-chrome-')&&!name.startsWith('data-butler-')&&(attrs.has(name)||localScroll&&/^(data-[\w-]+|aria-[\w-]+|hidden|name|dir|lang|href)$/.test(name));
 const interactions=new WeakMap<Element,string>(),metadata=new WeakMap<Node,number>(),sentValues=new Map<number,string>(),drafts=new Map<number,ChromeAction>(),unsynced=new Set<number>();
 const fontSpecs=new Map<string,ChromeFont>(),fontLoads=new Map<string,FontFace>();
 const fontKey=(font:ChromeFont)=>JSON.stringify([font.resourceId,font.family,font.style,font.weight,font.stretch,font.unicodeRange]);
 const loadFont=(resourceId:string)=>{const url=resources.get(resourceId);if(!url)return;for(const [id,font] of fontSpecs){if(font.resourceId!==resourceId||fontLoads.has(id))continue;try{const face=new FontFace(font.family,`url("${url}")`,{style:font.style,weight:font.weight,stretch:font.stretch,unicodeRange:font.unicodeRange}),scope=documentId;fontLoads.set(id,face);void face.load().then(()=>{if(documentId===scope&&fontLoads.get(id)===face)document.fonts.add(face);}).catch(()=>{if(fontLoads.get(id)===face)fontLoads.delete(id);});}catch{/* Unsupported fonts retain the browser fallback. */}}};
 const draftCount=()=>drafts.size+composing.size+[...childDrafts.values()].reduce((n,v)=>n+v,0);
 const notifyDrafts=()=>port?.postMessage({type:'drafts',documentId,count:draftCount()});
 let switching=false;const frozen=new Map<HTMLInputElement|HTMLTextAreaElement|HTMLSelectElement,{readOnly?:boolean;disabled?:boolean}>();
 const freezeNode=(node:Node)=>{if(node instanceof HTMLSelectElement||node instanceof HTMLInputElement&&['checkbox','radio','button','submit','reset'].includes(node.type)){if(!frozen.has(node))frozen.set(node,{disabled:node.disabled});node.disabled=true;}else if(node instanceof HTMLInputElement||node instanceof HTMLTextAreaElement){if(!frozen.has(node))frozen.set(node,{readOnly:node.readOnly});node.readOnly=true;}};
 const resumeEditing=()=>{switching=false;for(const [node,value]of frozen){if(value.disabled!==undefined)node.disabled=value.disabled;if(value.readOnly!==undefined&&!(node instanceof HTMLSelectElement))node.readOnly=value.readOnly;}frozen.clear();};
 const scrolls=new Map<number,Extract<ChromeAction,{kind:'scroll'}>>();let scrollTimer:ReturnType<typeof setTimeout>|undefined;
 const flushScrolls=():void=>{clearTimeout(scrollTimer);const pending=[...scrolls.values()];scrolls.clear();for(const action of pending)emit(action);};
 const emit=(action:ChromeAction):void=>{if(switching||localScroll&&(!canonical||action.kind==='scroll'))return;if(action.kind!=='scroll')flushScrolls();if(unsynced.size&&['drag','click','submit','key'].includes(action.kind)){notifyDrafts();return;}if('nodeId'in action){edits.draft(action.nodeId);if(['edit','select','toggle'].includes(action.kind))drafts.set(action.nodeId,action);notifyDrafts();}port?.postMessage({type:'action',id:++actionId,documentId,action});};
 // Recreate native top-layer semantics, rather than guessing a website z-index.
 // Repeated source updates must not reopen a modal and steal its field focus.
 const syncDialogs=()=>{for(const [node,modal]of modalDialogs){
  if(!node.isConnected){modalDialogs.delete(node);continue;}
  if(modal&&!node.matches(':modal')){if(node.open)node.close();node.showModal();}
 }};
 const projectedScroll=new WeakMap<Element,{top:number;left:number}>();
 const restoreScroll=(node:Element,top?:number,left?:number)=>{const id=node===document.scrollingElement?rootId:metadata.get(node);if(id&&scrolls.has(id)||top===undefined&&left===undefined)return;const beforeTop=node.scrollTop,beforeLeft=node.scrollLeft;node.scrollTo(left??beforeLeft,top??beforeTop);if(node.scrollTop!==beforeTop||node.scrollLeft!==beforeLeft)projectedScroll.set(node,{top:node.scrollTop,left:node.scrollLeft});};
 const deliveredScoped=new WeakSet<Event>();
 const scopedEvents:Array<{type:string;handler:EventListener;options?:boolean|AddEventListenerOptions}>=[],boundShadows=new WeakSet<ShadowRoot>();
 const bindShadow=(root:ShadowRoot)=>{if(boundShadows.has(root))return;boundShadows.add(root);for(const item of scopedEvents)root.addEventListener(item.type,event=>{if(!event.composed&&!deliveredScoped.has(event)){deliveredScoped.add(event);item.handler(event);}},item.options);};
 const listen=<K extends keyof DocumentEventMap>(type:K,handler:(event:DocumentEventMap[K])=>void,options?:boolean|AddEventListenerOptions)=>{document.addEventListener(type,event=>{if(!deliveredScoped.has(event)){deliveredScoped.add(event);handler(event);}},options);scopedEvents.push({type,handler:handler as EventListener,options});};
 const eventTarget=(event:Event):EventTarget|null=>event.composedPath()[0]??event.target;
 const editable=(n:Node):n is HTMLInputElement|HTMLTextAreaElement=>n instanceof HTMLInputElement||n instanceof HTMLTextAreaElement;
 const paintBackground=(id:number,node:HTMLElement)=>{const layers=backgrounds.get(id);if(!layers)return;node.style.backgroundImage=layers.map(layer=>{if('css'in layer)return layer.css;const url=resources.get(layer.resourceId);if(url)return `url("${url}")`;port?.postMessage({type:'resource-needed',documentId,id:layer.resourceId});return 'none';}).join(',')||'none';};
 const usedResources=()=>new Set([...images.values(),...[...fontSpecs.values()].map(font=>font.resourceId),...[...backgrounds.values()].flatMap(layers=>layers.flatMap(layer=>'resourceId'in layer?[layer.resourceId]:[]))]);
 // Only renderer-created fallback text belongs to Cloustra. Never translate
 // a website's own DOM, even when its words match one of these labels.
 let language:'en'|'zh-CN'='zh-CN';
 const placeholders=new WeakMap<Node,{en:string;'zh-CN':string}>();
 function fallback(node:Node,zh:string,en:string){
  const labels={'zh-CN':zh,en};
  placeholders.set(node,labels);
  node.textContent=labels[language];
 }
 function paint(node:HTMLElement,value:ChromeNode,delta?:ChromeDelta){
  placeholders.delete(node);
  if(value.interaction==='touch-drag'||value.interaction==='pointer-drag')interactions.set(node,value.interaction);else interactions.delete(node);
  node.removeAttribute('data-chrome-unsupported');node.removeAttribute('data-chrome-media');
  if(node instanceof HTMLIFrameElement&&value.frameDocumentId){for(const name of ['width','height','frameborder']){const size=value.attrs?.[name];if(size&&(name==='frameborder'?/^[01]$/:/^\d{1,5}%?$/).test(size))node.setAttribute(name,size);else node.removeAttribute(name);}embedded.attach(node,value.frameDocumentId);}
  if(localScroll&&value.id===rootId&&value.documentElement)network?.root(value.documentElement);
  if(value.id===rootId&&Array.isArray(value.fonts)){
   const valid=value.fonts.slice(0,32).filter(font=>font&&typeof font.family==='string'&&font.family.length<=200&&typeof font.resourceId==='string'&&font.resourceId.length<=100&&[font.style,font.weight,font.stretch].every(v=>typeof v==='string'&&v.length<=100)&&typeof font.unicodeRange==='string'&&font.unicodeRange.length<=1024),keep=new Set(valid.map(font=>fontKey(font)));
   for(const [id,face] of fontLoads)if(!keep.has(id)){document.fonts.delete(face);fontLoads.delete(id);}for(const id of fontSpecs.keys())if(!keep.has(id))fontSpecs.delete(id);
   for(const font of valid){fontSpecs.set(fontKey(font),font);if(resources.has(font.resourceId))loadFont(font.resourceId);else port?.postMessage({type:'resource-needed',documentId,id:font.resourceId});}
  }
  if(localScroll&&typeof HTMLDialogElement!=='undefined'&&node instanceof HTMLDialogElement){
   const modal=value.modal===true;
   if(!modal&&node.matches(':modal'))node.close();
   modalDialogs.set(node,modal);
   if(!controlledDialogs.has(node)){
    controlledDialogs.add(node);node.addEventListener('cancel',event=>{
     event.preventDefault();const id=metadata.get(node);
     if(!applying&&id&&modalDialogs.get(node))emit({kind:'key',nodeId:id,key:'Escape'});
    });
   }
  }
  for(const name of [...node.attributes].map(a=>a.name))if((value.namespace==='svg'?name!=='style':allowedAttr(name))&&!(name in (value.attrs??{})))node.removeAttribute(name);
  for(const [name,text] of Object.entries(value.attrs??{}))if(typeof text==='string'&&(value.namespace==='svg'?safeChromeSvgAttribute(name,text):allowedAttr(name)||name==='value'&&node instanceof HTMLOptionElement)){
   if(name==='href'&&value.namespace!=='svg'){if(localScroll&&node instanceof HTMLAnchorElement&&text==='#')node.setAttribute(name,text);continue;}
   if(name==='type'&&!['text','password','email','search','tel','url','number','date','time','datetime-local','month','week','checkbox','radio','button','submit','reset'].includes(text))continue;node.setAttribute(name,text.slice(0,value.namespace==='svg'?64000:8000));
  }
  node.style.cssText='';if(localScroll&&network)network.inline(node,Object.entries(value.style??{}).filter(([name,text])=>typeof text==='string'&&name.length<100&&(text.length<16384||inlinePngBackground(name,text))).map(([name,text])=>name+':'+text).join(';'));for(const [name,text] of Object.entries(value.style??{}))if(!localScroll&&styles.has(name)&&typeof text==='string'&&text.length<4096&&!/url\s*\(|[\\<>]|expression\s*\(/i.test(text))node.style.setProperty(name,text);
  const background=validateChromeBackground(value.backgroundImages);if(!localScroll&&background&&!value.unsupported){backgrounds.set(value.id,background);paintBackground(value.id,node);}else backgrounds.delete(value.id);
  if(value.remoteEnter===true)remoteEnter.add(node);else remoteEnter.delete(node);
  if(node.getAttribute('role')==='button'||node.style.cursor==='pointer')node.onclick=()=>{};
  if(editable(node)||node instanceof HTMLSelectElement)node.style.setProperty('--chrome-field-font-size',node.style.fontSize||'16px');
  if(switching)freezeNode(node);
  if(inlineVideo&&value.unsupported==='media'&&node instanceof HTMLVideoElement){
   node.playsInline=true;
   const id=value.attrs?.['data-butler-media'];if(id)node.dataset.chromeMedia=id;
  }else if(value.unsupported==='media'){if(value.attrs?.['data-butler-media']){fallback(node,'▶ 播放视频','▶ Play video');node.setAttribute('data-chrome-media',value.attrs['data-butler-media']);}else fallback(node,'视频正在准备…','Preparing video…');node.style.setProperty('min-height','100px');}
  else if(value.unsupported){node.setAttribute('data-chrome-unsupported','');fallback(node,'此嵌入内容暂未支持','This embedded content isn’t supported yet.');node.removeAttribute('role');node.removeAttribute('tabindex');node.removeAttribute('aria-label');node.style.setProperty('min-height','40px');node.style.setProperty('background-color','#f1f3f4');node.style.setProperty('background-size','contain');node.style.setProperty('background-repeat','no-repeat');node.style.setProperty('background-position','center');}
  const protectedLocal=delta&&edits.protect(value.id,delta.appliedLeaseId,delta.appliedSeq);
  if(!protectedLocal&&!composing.has(node)){
   if(editable(node)||node instanceof HTMLSelectElement){if(typeof value.value==='string'&&node.value!==value.value){const focused=document.activeElement===node,start=editable(node)?node.selectionStart:null,end=editable(node)?node.selectionEnd:null;node.value=value.value;if(focused&&editable(node)&&start!==null&&end!==null)try{node.setSelectionRange(Math.min(start,node.value.length),Math.min(end,node.value.length));}catch{}}sentValues.set(value.id,node.value);}
   if(node instanceof HTMLInputElement&&typeof value.checked==='boolean')node.checked=value.checked;
   if(!localScroll&&value.id!==rootId)restoreScroll(node,value.scrollTop,value.scrollLeft);
  }
  if(localScroll&&network&&node instanceof HTMLImageElement&&value.resourceUrl){network.resource(node,value.resourceUrl);}
  else if(node instanceof HTMLImageElement||value.unsupported){if(value.resourceId){images.set(value.id,value.resourceId);const url=resources.get(value.resourceId);if(url){if(node instanceof HTMLImageElement)node.src=url;else node.style.backgroundImage=`url("${url}")`;}else{if(node instanceof HTMLImageElement)node.removeAttribute('src');port?.postMessage({type:'resource-needed',documentId,id:value.resourceId});}}else{images.delete(value.id);if(node instanceof HTMLImageElement)node.removeAttribute('src');}}
 }
 function hydrate(node:Node,values:ChromeNode[],depth:number,delta?:ChromeDelta,seen?:Set<number>){
  // The trusted bridge bootstrap lives in body, before any streamed content.
  // It has finished running and is not part of the source document's children.
  if(localScroll&&canonical)for(const child of [...node.childNodes])if(child instanceof HTMLScriptElement&&!metadata.has(child))child.remove();
  let cursor=node.firstChild;for(const child of values){const next=build(child,depth+1,delta,seen,node,cursor&&!metadata.has(cursor)?cursor:undefined);if(next instanceof ShadowRoot)continue;if(next!==cursor)node.insertBefore(next,cursor);cursor=next.nextSibling;}if(canonical){const forgetRaw=(old:Node)=>{if(!metadata.has(old))network?.forget(old);for(const child of old.childNodes)forgetRaw(child);};while(cursor){const next=cursor.nextSibling;forgetRaw(cursor);node.removeChild(cursor);cursor=next;}}}
 function build(value:ChromeNode,depth=0,delta?:ChromeDelta,seen?:Set<number>,parent?:Node,rawCandidate?:Node):Node{
  seen?.add(value.id);
  if(depth>128||!nodes.has(value.id)&&nodes.size>=20000||!Number.isSafeInteger(value.id)||value.id<1)throw Error('surface-limit');
  let node=nodes.get(value.id);
  if(value.namespace==='shadow'){if(value.tag!=='#shadow-root'||!(parent instanceof Element))throw Error('surface-shadow');if(node&&node!==parent.shadowRoot)throw Error('surface-shadow-owner');node=parent.shadowRoot??parent.attachShadow({mode:'open'});nodes.set(value.id,node);metadata.set(node,value.id);bindShadow(node as ShadowRoot);network?.shadow(node as ShadowRoot,value.shadowStyles??[]);hydrate(node,value.children??[],depth,delta,seen);return node;}
  if(typeof value.text==='string'){if(node&&node.nodeType!==Node.TEXT_NODE)throw Error('surface-node-kind');node??=localScroll?network?.take(value,rawCandidate):undefined;node??=document.createTextNode('');if(node.textContent!==value.text)node.textContent=value.text;}
  else{
   if(!value.tag||!(localScroll?(safeChromeElement(value.tag,value.namespace)||value.tag==='iframe'&&typeof value.frameDocumentId==='string'):tags.has(value.tag))){node??=document.createElement('div');fallback(node,'此网页组件暂不支持','This page element isn’t supported yet.');nodes.set(value.id,node);metadata.set(node,value.id);return node;}
   const tag=inlineVideo&&value.unsupported==='media'?'video':value.tag==='body'?(localScroll?'body':'div'):value.tag;
   const namespace=value.namespace==='svg'?'http://www.w3.org/2000/svg':'http://www.w3.org/1999/xhtml';
   // A replay may skip the state delta which upgrades an early iframe
   // placeholder. Rebuild that inert node; hydrate keeps its sibling position.
   if(localScroll&&tag==='iframe'&&value.frameDocumentId&&node instanceof HTMLElement&&node.localName!=='iframe'&&node.hasAttribute('data-chrome-unsupported')){drop(node);node=undefined;}
   if(node&&(!(node instanceof Element)||node.localName!==tag||node.namespaceURI!==namespace))throw Error('surface-node-kind');
   if(!node&&localScroll){const raw=network?.take(value,rawCandidate);if(raw instanceof Element&&raw.namespaceURI===namespace&&raw.localName===tag)node=raw;}
   node??=tag==='body'&&localScroll?document.body:value.namespace==='svg'?document.createElementNS(namespace,tag):document.createElement(tag);nodes.set(value.id,node);metadata.set(node,value.id);paint(node as HTMLElement,value,delta);
   if(!value.unsupported&&value.tag!=='iframe')hydrate(node,value.children??[],depth,delta,seen);
   if(node instanceof HTMLSelectElement&&typeof value.value==='string'&&(!delta||!edits.protect(value.id,delta.appliedLeaseId,delta.appliedSeq)))node.value=value.value;
  }
  nodes.set(value.id,node);metadata.set(node,value.id);return node;
 }
 const drop=(node:Node)=>{if(typeof HTMLDialogElement!=='undefined'&&node instanceof HTMLDialogElement)modalDialogs.delete(node);embedded.forget(node);network?.forget(node);for(const child of [...node.childNodes,...(node instanceof Element&&node.shadowRoot?[node.shadowRoot]:[])])drop(child);const id=metadata.get(node);if(id){nodes.delete(id);images.delete(id);backgrounds.delete(id);sentValues.delete(id);}};
 const scrollRoot=(value:ChromeNode,delta?:ChromeDelta)=>{if(!localScroll&&(!delta||!edits.protect(value.id,delta.appliedLeaseId,delta.appliedSeq))&&typeof value.scrollTop==='number')restoreScroll(document.scrollingElement??document.body,value.scrollTop,value.scrollLeft??0);};
 const snapshot=(value:ChromeSnapshot)=>{
  if(!Array.isArray(value.nodes)||value.nodes.length!==1)throw Error('surface-root');
  const same=documentId===value.documentId,top=scrollY,left=scrollX;localScroll=value.projection?.localScroll===true;canonical=value.projection?.canonical!==false;if(!same){stopPlayback?.();stopPlayback=undefined;reveal();if(paintFrame!==undefined)cancelAnimationFrame(paintFrame);paintFrame=undefined;paintStarted=false;modalDialogs.clear();embedded.reset();childDrafts.clear();assembler.clear();network?.reset();network=localScroll?networkFactory?.():undefined;}network?.setBase(value.url);if(canonical)network?.canonical();waitForStyles(value.projection?.styleSequence);
  // Managed snapshots place a computed source body inside this wrapper. Its
  // margins already belong to that source node; local documents use real body.
  if(!localScroll)document.body.style.margin='0';
  if(!same){demanded.clear();demandGeneration=0;clearTimeout(scrollTimer);scrolls.clear();resumeEditing();edits.clear();drafts.clear();unsynced.clear();sentValues.clear();nodes.clear();images.clear();backgrounds.clear();composing.clear();for(const font of fontLoads.values())document.fonts.delete(font);fontLoads.clear();fontSpecs.clear();for(const url of resources.values())URL.revokeObjectURL(url);resources.clear();}
  websiteUrl=value.url;documentId=value.documentId;revision=value.revision;rootId=value.nodes[0].id;
  const ack:ChromeDelta={documentId,revision,appliedLeaseId:value.appliedLeaseId??null,appliedSeq:value.appliedSeq??0,ops:[]},seen=new Set<number>();
  const root=build(value.nodes[0],0,same?ack:undefined,seen);if(root!==document.body&&document.body.firstChild!==root)document.body.replaceChildren(root);
  for(const [id,node] of nodes)if(!seen.has(id)){if(node!==root){embedded.forget(node);node.parentNode?.removeChild(node);network?.forget(node);}nodes.delete(id);images.delete(id);backgrounds.delete(id);sentValues.delete(id);drafts.delete(id);unsynced.delete(id);}
  for(const [id] of drafts)if(seen.has(id)&&edits.protect(id,ack.appliedLeaseId,ack.appliedSeq))unsynced.add(id);else{drafts.delete(id);unsynced.delete(id);}
  embedded.reconcile();notifyDrafts();if(same)restoreScroll(document.scrollingElement??document.body,top,left);else scrollRoot(value.nodes[0]);
 };
 const patch=(delta:ChromeDelta)=>{
  if(delta.documentId!==documentId||delta.revision!==revision+1)throw Error('surface-version');
  // Root replacement needs a snapshot. Do not remove the live body before
  // asking its owner for that snapshot, or the trusted renderer loses its root.
  if(delta.ops.some(op=>op.kind==='insert'&&op.parent===0||op.kind==='remove'&&op.id===rootId))throw Error('surface-root-replacement');
  for(const op of delta.ops){
   if(op.kind==='meta'){websiteUrl=op.url;continue;}
   if(op.kind==='insert'){const parent=nodes.get(op.parent),before=op.before?nodes.get(op.before):null;if(!parent||op.before&&!before)throw Error('surface-parent');const anchor=before instanceof ShadowRoot?null:before;if(before instanceof ShadowRoot?before.host!==parent:!!before&&before.parentNode!==parent)throw Error('surface-parent');const next=build(op.node,0,delta,undefined,parent);if(!(next instanceof ShadowRoot))parent.insertBefore(next,anchor??null);}
   else if(op.kind==='remove'){const node=nodes.get(op.id);if(node){drop(node);node.parentNode?.removeChild(node);}}
   // Even a same-position insertBefore destroys iframe browsing contexts.
   // Adjacent insertions can make an upstream move redundant; leave it intact.
   else if(op.kind==='move'){const node=nodes.get(op.id),parent=nodes.get(op.parent),before=op.before?nodes.get(op.before):null;if(!node||!parent||op.before&&!before)throw Error('surface-move');if(before instanceof ShadowRoot?before.host!==parent:!!before&&before.parentNode!==parent)throw Error('surface-move');if(!(node instanceof ShadowRoot)){const anchor=before instanceof ShadowRoot?null:before??null;if(node.parentNode!==parent||node.nextSibling!==anchor)parent.insertBefore(node,anchor);}}
   else if(op.kind==='text'){const node=nodes.get(op.id);if(!node||node.nodeType!==Node.TEXT_NODE)throw Error('surface-text');node.textContent=op.text;}
   else if(op.kind==='state'){let node=nodes.get(op.id);if(node instanceof Element&&op.node.tag==='iframe'&&node.localName!=='iframe'){const old=node;drop(old);node=build(op.node,0,delta);old.replaceWith(node);}if(node instanceof ShadowRoot){network?.shadow(node,op.node.shadowStyles??[]);continue;}if(!(node instanceof HTMLElement)&&!(node instanceof SVGElement))throw Error('surface-state');paint(node as HTMLElement,op.node,delta);if(op.id===rootId)scrollRoot(op.node,delta);}
  }embedded.reconcile();revision=delta.revision;for(const [id] of drafts)if(!edits.protect(id,delta.appliedLeaseId,delta.appliedSeq)){drafts.delete(id);unsynced.delete(id);}notifyDrafts();
 };
 function input(target:EventTarget|null){if(!(target instanceof Node)||!editable(target)||composing.has(target))return;const id=metadata.get(target);if(!id||sentValues.get(id)===target.value)return;sentValues.set(id,target.value);emit({kind:'edit',nodeId:id,value:target.value});}
 let reportedEditing:{documentId:string;active:boolean}|undefined;
 const reportEditing=()=>{let focused=document.activeElement;while(focused?.shadowRoot?.activeElement)focused=focused.shadowRoot.activeElement;const active=focused instanceof HTMLInputElement||focused instanceof HTMLTextAreaElement||focused instanceof HTMLSelectElement;if(port&&(reportedEditing?.documentId!==documentId||reportedEditing.active!==active)){reportedEditing={documentId,active};port.postMessage({type:'editing',documentId,active});}};
 listen('focusin',event=>{
  reportEditing();
  if(canonical&&event.isTrusted&&event.target instanceof HTMLInputElement&&event.target.type==='password'){
   port?.postMessage({type:'login-focus',documentId});
  }
 });listen('focusout',()=>queueMicrotask(reportEditing));
 listen('compositionstart',e=>{const target=eventTarget(e);if(target instanceof Node)composing.add(target);notifyDrafts();});listen('compositionend',e=>{const target=eventTarget(e);if(target instanceof Node)composing.delete(target);input(target);notifyDrafts();});
 listen('input',e=>{const target=eventTarget(e);if(!(e as InputEvent).isComposing)input(target);});
 listen('change',e=>{const target=eventTarget(e);const node=target;if(node instanceof HTMLSelectElement){const id=metadata.get(node);if(id)emit({kind:'select',nodeId:id,value:node.value});}else if(node instanceof HTMLInputElement&&['checkbox','radio'].includes(node.type)){const id=metadata.get(node);if(id)emit({kind:'toggle',nodeId:id,checked:node.checked});}});
 const clickTarget=(target:EventTarget|null):Element|null=>{if(!(target instanceof Element))return null;const path:Element[]=[];for(let node:Element|null=target;node&&node!==document.body;){path.push(node);const root=node.getRootNode();node=node.parentElement??(root instanceof ShadowRoot?root.host:null);}const field=path.find(node=>node.matches('input,textarea,select,label,option'));if(field&&!field.matches('input[type="submit"],input[type="button"],input[type="reset"]'))return null;return path.find(node=>node.matches('a,button,summary,input[type="submit"],input[type="button"],input[type="reset"],[role="button"],[role="checkbox"],[role="radio"],[role="switch"],[role="tab"],[role="menuitem"],[role="option"]'))??path.find(node=>getComputedStyle(node).cursor==='pointer')??null;};
 type HeldDrag={node:Element;id:number;doc:string;rect:DOMRect;x:number;y:number;at:number;touch?:number;points:Array<{x:number;y:number;t:number}>;preview?:HTMLElement;active:boolean;explicit:boolean};
 let heldDrag:HeldDrag|undefined,suppressClickUntil=0;
 const cancelDrag=()=>{heldDrag?.preview?.remove();heldDrag=undefined;};
 const dragTarget=(target:EventTarget|null)=>{if(!(target instanceof Element))return null;for(let n:Element|null=target;n&&n!==document.body;){if(interactions.has(n))return {node:n,explicit:n.matches('[role=slider],[draggable=true]')||getComputedStyle(n).touchAction==='none'};if(n.matches('input,textarea,select,a,button,[data-chrome-media]'))return null;const cursor=getComputedStyle(n).cursor;if(n.matches('[role="slider"],[draggable="true"]')||['grab','grabbing','ew-resize','col-resize'].includes(cursor))return {node:n,explicit:true};if(cursor==='pointer'&&metadata.has(n))return {node:n,explicit:false};const root=n.getRootNode();n=n.parentElement??(root instanceof ShadowRoot?root.host:null);}return null;};
 const beginDrag=(target:EventTarget|null,x:number,y:number,touch?:number)=>{cancelDrag();if(!localScroll||switching)return;const match=dragTarget(target),id=match&&metadata.get(match.node);if(!match||!id)return;const rect=match.node.getBoundingClientRect();if(rect.width<=0||rect.height<=0)return;heldDrag={...match,id,doc:documentId,rect,x,y,at:performance.now(),touch,points:[{x:(x-rect.x)/rect.width,y:(y-rect.y)/rect.height,t:0}],active:false};};
 const moveDrag=(x:number,y:number)=>{const h=heldDrag;if(!h)return false;const dx=x-h.x,dy=y-h.y,t=performance.now()-h.at;if(h.doc!==documentId||!h.node.isConnected||t>10000){cancelDrag();return false;}if(!h.active){if(Math.hypot(dx,dy)<6)return false;if(!h.explicit&&Math.abs(dy)>Math.abs(dx)){cancelDrag();return false;}h.active=true;const p=h.preview=document.createElement('div');p.setAttribute('data-chrome-drag-preview','');Object.assign(p.style,{position:'fixed',left:h.rect.x+'px',top:h.rect.y+'px',width:h.rect.width+'px',height:h.rect.height+'px',border:'2px solid #4285f4',background:'rgba(66,133,244,.25)',borderRadius:'10px',pointerEvents:'none',zIndex:'2147483647',boxSizing:'border-box'});document.documentElement.append(p);}const point={x:(x-h.rect.x)/h.rect.width,y:(y-h.rect.y)/h.rect.height,t};if(Math.abs(point.x)>100||Math.abs(point.y)>100){cancelDrag();return false;}if(h.points.length>=64)h.points=h.points.filter((_,i)=>i%2===0);h.points.push(point);h.preview!.style.transform=`translate(${dx}px,${dy}px)`;return true;};
 const finishDrag=(x:number,y:number)=>{const h=heldDrag;if(!h)return false;moveDrag(x,y);if(heldDrag!==h)return false;const active=h.active;if(active){suppressClickUntil=performance.now()+500;emit({kind:'drag',nodeId:h.id,points:h.points});}cancelDrag();return active;};
 listen('mousedown',e=>{if(e.button===0)beginDrag(eventTarget(e),e.clientX,e.clientY);});listen('mousemove',e=>{if(heldDrag?.touch===undefined&&moveDrag(e.clientX,e.clientY))e.preventDefault();});listen('mouseup',e=>{if(heldDrag?.touch===undefined&&finishDrag(e.clientX,e.clientY))e.preventDefault();});
 window.addEventListener('blur',cancelDrag);
 listen('click',e=>{if(performance.now()<suppressClickUntil){e.preventDefault();return;}const target=eventTarget(e);if(!(target instanceof Element))return;const media=target.closest('[data-chrome-media]');if(media instanceof HTMLVideoElement&&inlineVideo)return;if(media){e.preventDefault();port?.postMessage({type:'media-open',documentId,id:media.getAttribute('data-chrome-media')});return;}const node=clickTarget(target);if(!node)return;e.preventDefault();const id=metadata.get(node);if(id)emit({kind:'click',nodeId:id});});
 listen('submit',e=>{const target=eventTarget(e);e.preventDefault();const id=target instanceof Node?metadata.get(target):undefined;if(id)emit({kind:'submit',nodeId:id});});
 listen('keydown',e=>{const target=eventTarget(e);if(e.key==='Enter'&&!e.isComposing&&!e.shiftKey&&!e.ctrlKey&&!e.altKey&&!e.metaKey&&target instanceof Node&&!composing.has(target)&&(target instanceof HTMLInputElement||target instanceof HTMLTextAreaElement&&remoteEnter.has(target))){e.preventDefault();const id=metadata.get(target);if(id)emit({kind:'key',nodeId:id,key:'Enter'});}});
 // Scrolling an editable control cannot request another document batch.
 listen('scroll',e=>{const target=eventTarget(e);if(applying)return;if(localScroll){const node=target===document?document.scrollingElement:target,id=target===document?rootId:node instanceof Node?metadata.get(node):undefined;if(canonical&&node instanceof Element&&!node.matches('input,textarea,select')&&!(node instanceof HTMLElement&&node.isContentEditable)&&id&&node.scrollHeight>node.clientHeight+1&&node.scrollTop+node.clientHeight>=node.scrollHeight-80&&demanded.get(id)!==revision){demanded.set(id,revision);emit({kind:'loadMore',nodeId:id,generation:++demandGeneration});}return;}const node=target===document?document.scrollingElement:target;if(!(node instanceof Element))return;const projected=projectedScroll.get(node);if(projected){projectedScroll.delete(node);if(Math.abs(projected.top-node.scrollTop)<0.5&&Math.abs(projected.left-node.scrollLeft)<0.5)return;}const id=target===document?rootId:metadata.get(node);if(id){scrolls.set(id,{kind:'scroll',nodeId:id,top:node.scrollTop,left:node.scrollLeft});clearTimeout(scrollTimer);scrollTimer=setTimeout(flushScrolls,150);}},true);
 const editing=()=>{const node=document.activeElement;return composing.size>0||!!node&&(editable(node)||node instanceof HTMLSelectElement);};
 let pinch=0,tap:{node:Element;identifier:number;x:number;y:number;documentId:string}|undefined;
 const distance=(touches:TouchList)=>Math.hypot(touches[0].clientX-touches[1].clientX,touches[0].clientY-touches[1].clientY);
 listen('touchstart',e=>{const target=eventTarget(e);tap=undefined;if(e.touches.length===2){cancelDrag();}if(e.touches.length===1){const p=e.touches[0];beginDrag(target,p.clientX,p.clientY,p.identifier);}if(e.touches.length===2){pinch=distance(e.touches);e.preventDefault();}else if(e.touches.length===1&&!pinch&&!editing()){const node=clickTarget(target),point=e.touches[0];if(node&&!node.matches(':disabled,[aria-disabled="true"]'))tap={node,identifier:point.identifier,x:point.clientX,y:point.clientY,documentId};}},{passive:false});
 listen('touchmove',e=>{if(heldDrag&&e.touches.length===1){const p=e.touches[0];if(p.identifier===heldDrag.touch&&moveDrag(p.clientX,p.clientY)){tap=undefined;e.preventDefault();return;}}if(tap){const point=[...e.touches].find(t=>t.identifier===tap!.identifier);if(!point||Math.hypot(point.clientX-tap.x,point.clientY-tap.y)>6)tap=undefined;}if(e.touches.length!==2||!pinch)return;e.preventDefault();const next=distance(e.touches),factor=next/pinch;if(Number.isFinite(factor)&&factor>0){port?.postMessage({type:'zoom',documentId,factor});pinch=next;}},{passive:false});
 listen('touchend',e=>{if(heldDrag?.touch!==undefined){const p=[...e.changedTouches].find(p=>p.identifier===heldDrag?.touch);if(p&&finishDrag(p.clientX,p.clientY)){tap=undefined;e.preventDefault();return;}}const held=tap;tap=undefined;if(e.touches.length<2)pinch=0;if(!held||e.touches.length||editing()||held.documentId!==documentId||!held.node.isConnected||held.node.matches(':disabled,[aria-disabled="true"]'))return;const point=[...e.changedTouches].find(t=>t.identifier===held.identifier);if(!point||Math.hypot(point.clientX-held.x,point.clientY-held.y)>6)return;
  // Touch compatibility clicks are inconsistent in sandboxed mobile frames.
  // Activate only a settled control tap, replacing its native click once.
  e.preventDefault();held.node.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,clientX:point.clientX,clientY:point.clientY}));
 },{passive:false});
 listen('touchcancel',()=>{cancelDrag();pinch=0;tap=undefined;});listen('contextmenu',()=>{tap=undefined;});
 window.addEventListener('message',function connect(event){if(event.source!==parent||event.data?.type!=='chrome-handshake'||event.ports.length!==1||port)return;inlineVideo=event.data.inlineVideo===true;port=event.ports[0];port.onmessage=event=>{
  const value=event.data;
  if(value?.type==='ui-language'){
   if(value.language!=='zh-CN'&&value.language!=='en'||language===value.language)return;
   const previous=language;
   language=value.language;
   for(const node of nodes.values()){
    const labels=placeholders.get(node);
    if(labels&&node.textContent===labels[previous])node.textContent=labels[language];
   }
   embedded.setLanguage(language);
   return;
  }
  if(value?.type==='observe-login-result'){
   const reply=event.ports[0];if(!reply)return;
   let last='';
   const observe=()=>{
    let state='blocked';
    try{
     const url=new URL(websiteUrl);
     if(documentId===value.documentId&&url.protocol==='https:'&&url.origin===value.origin&&!url.username&&!url.password){
      state=canonical&&document.body.hasChildNodes()?loginResultState():'waiting';
     }
    }catch{}
    if(state!==last){last=state;reply.postMessage(state);}
   };
   const stop=()=>{if(observeLogin===observe)observeLogin=undefined;clearTimeout(timer);reply.close();};
   const timer=setTimeout(stop,16000);
   reply.onmessage=stop;observeLogin=observe;observe();return;
  }
  if(value?.type==='read-website-login'||value?.type==='arm-website-login'||value?.type==='intent-website-login'){
   const reply=event.ports[0];if(!reply)return;
   try{
    const url=new URL(websiteUrl),origin=url.origin;
    if(!canonical||url.protocol!=='https:'||url.username||url.password||origin!==value.origin||value.documentId!==documentId)throw Error();
    if(value.type==='read-website-login'){
     reply.postMessage(websiteLoginForm('read',origin,undefined,true));reply.close();return;
    }
    const respond=(result:unknown)=>{
     if(canonical&&value.documentId===documentId&&new URL(websiteUrl).origin===origin)reply.postMessage(result);
     clearTimeout(timer);reply.close();
    };
    // The intent channel never carries fields. Only the browser can arm a validated login.
    const stop=value.type==='intent-website-login'
     ?websiteLoginForm('intent',origin,undefined,true,undefined,()=>respond('intent'))
     :websiteLoginForm('arm',origin,undefined,true,respond);
    if(typeof stop!=='function')throw Error();
    const timer=setTimeout(()=>{stop();reply.close();},90000);
    reply.onmessage=()=>{clearTimeout(timer);stop();reply.close();};reply.postMessage('armed');
   }catch{reply.postMessage(null);reply.close();}
   return;
  }
  applying=true;
  try{if(value.type==='inline-media'&&inlineVideo&&value.documentId===documentId){
   stopPlayback?.();stopPlayback=undefined;
   if(event.ports.length===1)stopPlayback=startInlinePlayback(event.ports[0],key=>emit({kind:'key',nodeId:rootId,key}));
   return;
  }if(value.frameDocumentId&&value.documentId===documentId){embedded.forward(value);return;}if((value.type==='check-drafts'||value.type==='discard-drafts'||value.type==='prepare-mode'||value.type==='flush-actions')&&value.documentId===documentId&&typeof value.requestId==='string'){if(value.type==='prepare-mode'||value.type==='flush-actions')flushScrolls();embedded.broadcast(value);if(value.type==='discard-drafts'){childDrafts.clear();edits.clear();drafts.clear();unsynced.clear();composing.clear();notifyDrafts();}if(value.type==='prepare-mode'&&!draftCount()){switching=true;for(const node of nodes.values())freezeNode(node);}port?.postMessage({type:'draft-state',documentId,requestId:value.requestId,count:draftCount()});}else if(value.type==='resume-editing'&&value.documentId===documentId){embedded.broadcast(value);resumeEditing();}else if(value.type==='network'&&value.documentId===documentId){if(value.reset){network?.beginReplay();assembler.clear();}for(const raw of value.events??[]){const event=assembler.read(raw);if(event){embedded.apply(event);if(event.kind!=='frame')network?.apply(event);}}if(paintBarrier&&network?.stylesReady())reveal();}else if(value.type==='snapshot')snapshot(value.value);else if(value.type==='patch')patch(value.value);else if(value.type==='mark'&&value.documentId===documentId){edits.mark(value.nodeId,value.leaseId,value.seq);unsynced.delete(value.nodeId);notifyDrafts();}else if(value.type==='unavailable'&&value.documentId===documentId){if(drafts.has(value.nodeId))unsynced.add(value.nodeId);notifyDrafts();}else if(value.type==='sync-drafts'&&value.documentId===documentId){embedded.broadcast(value);for(const id of [...unsynced]){const action=drafts.get(id);if(action)emit(action);}}else if(value.type==='resource'&&value.documentId===documentId){if(!['image/png','image/jpeg','image/webp','image/gif','font/woff','font/woff2'].includes(value.mime)||!(value.bytes instanceof Uint8Array)||value.bytes.length>4194304)throw Error('surface-resource');if(!usedResources().has(value.id))return;const old=resources.get(value.id);if(old)URL.revokeObjectURL(old);const url=URL.createObjectURL(new Blob([value.bytes],{type:value.mime}));resources.set(value.id,url);if(value.mime.startsWith('font/'))loadFont(value.id);for(const [id,resource] of images)if(resource===value.id){const img=nodes.get(id);if(img instanceof HTMLImageElement)img.src=url;else if(img instanceof HTMLElement&&img.hasAttribute('data-chrome-unsupported'))img.style.backgroundImage=`url("${url}")`;}for(const [id,layers] of backgrounds)if(layers.some(layer=>'resourceId'in layer&&layer.resourceId===value.id)){const node=nodes.get(id);if(node instanceof HTMLElement)paintBackground(id,node);}}
  if(value.type==='snapshot'||value.type==='patch'||value.type==='network')syncDialogs();
  if(value.type==='snapshot'||value.type==='patch'){observeLogin?.();const used=usedResources();for(const [id,url] of resources)if(!used.has(id)){URL.revokeObjectURL(url);resources.delete(id);}reportEditing();port?.postMessage({type:'applied',documentId,revision});}
  if(value.type==='snapshot'||value.type==='patch'||value.type==='network')observePaint();
  }catch{port?.postMessage({type:'resync',documentId});}finally{applying=false;}
 };port.start();port.postMessage({type:'ready'});});
}

// Inspect structure only, never field values, cookies, response bodies, or screenshots.
function loginResultState(){
 const visible=(el:Element)=>el.getClientRects().length>0&&getComputedStyle(el).visibility==='visible';
 let form=false;
 for(const el of document.querySelectorAll('input,[role=alert],[role=alertdialog],[aria-invalid=true],[class*="captcha" i],[id*="captcha" i],[class*="error" i],[id*="error" i],[role=progressbar]')){
  if(!visible(el))continue;
  if(el.getAttribute('role')==='progressbar')return 'waiting';
  if(!(el instanceof HTMLInputElement))return 'blocked';
  const hint=[el.id,el.className,el.placeholder,el.getAttribute('aria-label'),el.autocomplete].join(' ');
  if(/otp|captcha|one-time-code|verification[ _-]?code|security[ _-]?code|验证码|校验码|动态码|二次验证/i.test(hint)||
     ['text','tel','number'].includes(el.type)&&el.maxLength>0&&el.maxLength<=8)return 'blocked';
  if(el.type==='password')form=true;
 }
 return form?'form':'clear';
}
