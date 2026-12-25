import {createFormOffer,openWebsiteFill} from '../../../shared/website-fill.js';
import {websiteOrigin} from '../../../shared/web-passwords.js';
import {WEBSITE_LOGIN_FUNCTION} from '../../../shared/browser-source/website-login-script.js';
import {framePointMapper} from './frame-input.js';
import {StandaloneFrames} from './frames.js';
import {OriginalMp4Files} from './media-file.js';
import {randomUUID} from 'node:crypto';
import type {BrowserContext,Page,CDPSession} from 'playwright-core';
import type {ChromeSourcePort} from '../chrome/source.js';
import {dailyChromeBootstrap,DAILY_CHROME_BINDING} from '../chrome/source-bootstrap.js';
import {BrowserSourceNetwork} from '../chrome/source-network.js';
import {SOURCE_MEDIA_BYTES} from '../../../shared/browser-source/media-bytes-script.js';
import {BrowserSourceMedia} from '../../../shared/browser-source/media.js';
import {SourceFeedbackJournal} from '../../../shared/browser-source/feedback-journal.js';
import {DailyFeedbackExecutor} from '../../../shared/daily-chrome-feedback.js';
import {applyDailyRenderFeedback} from '../../../shared/daily-chrome-render-feedback.js';
import {dailyChromeCommandSchema,dailyChromeEventSchema,DAILY_CHROME_LIMITS,type DailyChromeCommand,type DailyChromeEvent} from '../../../shared/daily-chrome.js';
import {browserError} from '../network.js';

interface Source {
 id:string;owner:string;page:Page;cdp:CDPSession;network:BrowserSourceNetwork;media:BrowserSourceMedia;
 frames?:StandaloneFrames;frameId?:string;contextId?:number;contexts:Map<string,number>;documentId?:string;action?:{id:string;documentId:string;active:boolean;at:number;urls:Set<string>};
 journal:SourceFeedbackJournal;pointer:{x:number;y:number;down:boolean};closed:boolean;metadataGeneration:number;tail:Promise<unknown>;
 pending?:{parentId:string};
 loginOffer?:{ticket:string;key:CryptoKey;document:string;lease:string;origin:string;context:number;expires:number};
 viewport?:{width:number;height:number};viewportGeneration:number;paintTimer?:ReturnType<typeof setTimeout>;pendingPaint?:Record<string,unknown>;lastPaint?:number;
}
export interface OwnedBrowserSourceOptions {openContext:()=>Promise<BrowserContext>;clearStartupPages?:boolean;acceptNativePopups?:boolean;popupTarget?:(page:Page)=>string|undefined;onPage?:(id:string,page:Page)=>void;searchUrl?:string}

/** Capture and typed feedback for explicitly owned pages. The caller supplies
 * the runtime; this class never launches or imports another browser profile. */
export class OwnedBrowserSource implements ChromeSourcePort {
 readonly state={connected:false,epoch:randomUUID() as string,capabilities:{networkStream:true,feedbackProtocol:1 as const,renderProtocol:2 as const,styleProtocol:1 as const,media:['mp4','mse'] as Array<'mp4'|'mse'>}};
 private context?:BrowserContext;private starting?:Promise<void>;private closing?:Promise<void>;private version?:string;
 private sources=new Map<string,Source>();private pages=new Map<Page,Source>();private attaching=0;
 private listeners=new Set<(id:string,event:DailyChromeEvent)=>void>();private connections=new Set<()=>void>();
 constructor(private options:OwnedBrowserSourceOptions){}
 async start(){
  if(this.state.connected)return;if(this.closing)await this.closing;
  return this.starting??=(async()=>{
   const context=await this.options.openContext();
   await context.addInitScript({content:SOURCE_MEDIA_BYTES});this.context=context;this.version=context.browser()?.version();this.state.epoch=randomUUID();this.state.connected=true;
   context.on('close',()=>{if(this.context!==context)return;this.state.connected=false;this.context=undefined;for(const s of this.sources.values())this.forget(s);this.changed();});
   // Only this private profile's startup blank. Never attach/import daily tabs.
   if(this.options.clearStartupPages!==false)for(const page of context.pages())await page.close();this.changed();
  })().finally(()=>{this.starting=undefined;});
 }
 status(){return {running:this.state.connected,engine:'chromium' as const,transport:'pipe' as const,tabs:this.sources.size,...(this.version?{version:this.version}:{})};}
 onEvent(fn:(id:string,event:DailyChromeEvent)=>void){this.listeners.add(fn);return()=>this.listeners.delete(fn);}
 onConnection(fn:()=>void){this.connections.add(fn);return()=>this.connections.delete(fn);}
 private changed(){for(const fn of [...this.connections])fn();}
 private emit(source:Source,event:DailyChromeEvent){if(source.closed||this.sources.get(source.id)!==source)return;const validated=dailyChromeEventSchema.parse(event);for(const fn of [...this.listeners])fn(source.id,validated);}
 private get(owner:string,id:string){const source=this.sources.get(id);if(!source||source.closed)throw browserError('源网页已关闭。',410);if(source.owner!==owner)throw browserError('该网页不属于此设备。',403);return source;}
 async create(owner:string,input?:{url?:string;viewport?:{width:number;height:number}},assignedId?:string){
  if(!this.state.connected||!this.context)throw browserError('云舱浏览器后台尚未启动。',503);
  if(assignedId&&!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(assignedId))throw browserError('网页标识无效。',400);
  if(assignedId&&this.sources.has(assignedId))throw browserError('网页标识已登记。',409);
  if(this.sources.size+this.attaching>=DAILY_CHROME_LIMITS.sources)throw browserError('打开的网页过多，请先关闭部分标签。',429);
  // Reserve before creating a native page. Opening and immediately closing an
  // overflow target can interrupt concurrent bindings in Windows Chromium.
  this.attaching++;let reservation=true,page:Page|undefined,source:Source|undefined;
  try{page=await this.context.newPage();if(input?.viewport){const {width,height}=input.viewport;if(!Number.isSafeInteger(width)||!Number.isSafeInteger(height)||width<240||height<240||width>4096||height>4096)throw browserError('网页尺寸无效。',400);await page.setViewportSize({width,height});}reservation=false;source=await this.attach(owner,page,undefined,assignedId,true);if(input?.url)await this.call(owner,source.id,{kind:'navigate',url:input.url});return {sourceId:source.id,value:{url:input?.url??'about:blank'}};}
  catch(error){if(source)this.forget(source);await page?.close().catch(()=>{});throw error;}
  finally{if(reservation)this.attaching--;}
 }
 private async attach(owner:string,page:Page,pending?:{parentId:string},id=randomUUID() as string,reserved=false){
  if(!reserved){if(this.sources.size+this.attaching>=DAILY_CHROME_LIMITS.sources)throw browserError('打开的网页过多，请先关闭部分标签。',429);this.attaching++;}
  let cdp:CDPSession;
  try{cdp=await this.context!.newCDPSession(page);}finally{this.attaching--;}
  const command=(method:string,params?:Record<string,unknown>)=>cdp.send(method as any,params as any) as Promise<any>;
  const source:Source={id,owner,page,cdp,network:undefined!,media:undefined!,journal:new SourceFeedbackJournal(),pointer:{x:1,y:1,down:false},contexts:new Map(),closed:false,metadataGeneration:0,viewportGeneration:0,tail:Promise.resolve(),pending};
  source.network=new BrowserSourceNetwork(command,()=>source.frameId,event=>this.emit(source,event));
  // This independent process is speaker-muted at launch; only original media bytes are forwarded.
  source.media=new BrowserSourceMedia({command,getMuted:async()=>true,setMuted:async()=>{}},{originalContext:frameId=>source.contexts.get(frameId),files:new OriginalMp4Files(command)});
  this.sources.set(source.id,source);this.pages.set(page,source);
  page.on('close',()=>this.forget(source));page.on('crash',()=>this.emit(source,{kind:'source.error',message:'网页进程已停止，请重新加载。'}));
  page.on('popup',child=>{void this.popup(source,child).catch(()=>child.close().catch(()=>{}));});
  const methods=['Network.responseReceived','Network.dataReceived','Network.loadingFinished','Network.loadingFailed','Runtime.executionContextCreated','Runtime.executionContextsCleared','Runtime.bindingCalled','Page.frameNavigated','Page.domContentEventFired','Page.loadEventFired','Page.screencastFrame','Page.frameResized','Page.windowOpen'];
  for(const method of methods)cdp.on(method as any,(params:any)=>this.protocol(source,method,params));
  try{
   this.options.onPage?.(source.id,page);
   source.frames=new StandaloneFrames(page,()=>source.documentId,event=>this.emit(source,event),v=>{if(source.action?.active&&source.action.id===v.actionId&&this.web(v.url))source.action.urls.add(v.url);});await source.frames.install();
   await command('Page.enable');await command('Emulation.setFocusEmulationEnabled',{enabled:true});
   const tree=await command('Page.getResourceTree');source.frameId=tree.frameTree.frame.id;
   await command('Network.enable',{maxTotalBufferSize:16777216,maxResourceBufferSize:4194304,maxPostDataSize:0});
   await command('Runtime.enable');await command('Runtime.addBinding',{name:DAILY_CHROME_BINDING});
   const script=dailyChromeBootstrap();await command('Page.addScriptToEvaluateOnNewDocument',{source:script});await command('Runtime.evaluate',{expression:script});
   return source;
  }catch(error){this.forget(source);await cdp.detach().catch(()=>{});throw error;}
 }
 private async metadata(source:Source){
  const generation=++source.metadataGeneration;
  try{const result=await source.cdp.send('Runtime.evaluate',{expression:'({url:location.href,title:document.title,loading:document.readyState!=="complete"})',returnByValue:true}),value=result.result.value;
   if(generation!==source.metadataGeneration||!value||!this.web(value.url))return;
   this.emit(source,{kind:'source.metadata',url:value.url,title:String(value.title??'').slice(0,4096),loading:!!value.loading,viewport:source.page.viewportSize()??undefined});
  }catch{/* Navigations invalidate old execution contexts. */}
 }
 private web(url:string){try{const u=new URL(url);return url==='about:blank'||['http:','https:'].includes(u.protocol)&&!u.username&&!u.password;}catch{return false;}}
 private protocol(source:Source,method:string,p:any){
  if(source.closed)return;
  if(method.startsWith('Network.')){source.network.event(method,p);return;}
  if(method==='Runtime.executionContextsCleared'){source.contextId=undefined;source.documentId=undefined;source.contexts.clear();}
  if(method==='Runtime.executionContextCreated'&&p.context.auxData?.isDefault){source.contexts.set(p.context.auxData.frameId,p.context.id);if(p.context.auxData.frameId===source.frameId)source.contextId=p.context.id;}
  if(method==='Page.frameNavigated'&&!p.frame.parentId){source.frameId=p.frame.id;if(!this.web(p.frame.url)){this.emit(source,{kind:'source.error',message:'云舱浏览器仅支持普通网页。'});return;}void this.metadata(source);}
  if(method==='Runtime.bindingCalled'&&p.name===DAILY_CHROME_BINDING){
   if(p.executionContextId!==source.contextId)return;
   try{const v=JSON.parse(p.payload);
    if(v.kind==='navigation'&&this.web(v.url)&&typeof v.documentId==='string'){
     source.documentId=v.documentId;source.journal.prime(v.appliedLeaseId,v.appliedSeq);this.emit(source,{kind:'source.navigation',documentId:v.documentId,url:v.url});void this.metadata(source);if(v.restored===true){const documentId=v.documentId,contextId=source.contextId;void source.cdp.send('Page.getResourceTree').then(tree=>source.network.hydrate(tree.frameTree,()=>!source.closed&&source.documentId===documentId&&source.contextId===contextId)).catch(()=>{});}
    }else if(v.documentId===source.documentId){
     if(v.kind==='popup-intent'&&source.action&&source.action.id===v.actionId&&v.proven===true&&source.action.active&&this.web(v.url))source.action.urls.add(v.url);
     else if(v.kind==='styles'&&Array.isArray(v.styles))this.emit(source,{kind:'source.styles',documentId:v.documentId,...(v.manifest===true?{manifest:true as const}:{}),styles:v.styles});
     else if((v.kind==='initial'||v.kind==='delta')&&typeof v.data==='string')this.emit(source,{kind:v.kind==='initial'?'source.initial':'source.delta',documentId:v.documentId,data:v.data});
    }
   }catch{this.emit(source,{kind:'source.error',message:'网页数据暂不可读取，请重新连接。'});}return;
  }
  if(method==='Page.loadEventFired'||method==='Page.domContentEventFired')void this.metadata(source);
  if(method==='Page.screencastFrame'){
   void source.cdp.send('Page.screencastFrameAck',{sessionId:p.sessionId}).catch(()=>{});
   const viewport=source.viewport??source.page.viewportSize();if(!viewport)return;source.pendingPaint={...p,sourceViewport:viewport};
   if(!source.paintTimer)source.paintTimer=setTimeout(()=>{source.paintTimer=undefined;const frame=source.pendingPaint;source.pendingPaint=undefined;source.lastPaint=Date.now();if(frame)this.emit(source,{kind:'protocol',method,params:frame});},Math.max(0,100-(Date.now()-(source.lastPaint??0))));return;
  }
  if(method==='Page.frameResized'){const generation=++source.viewportGeneration;source.viewport=undefined;clearTimeout(source.paintTimer);source.paintTimer=undefined;source.pendingPaint=undefined;void source.cdp.send('Page.getLayoutMetrics').then(result=>{const v=result.cssVisualViewport;if(!source.closed&&source.viewportGeneration===generation&&v?.clientWidth>0&&v?.clientHeight>0)source.viewport={width:v.clientWidth,height:v.clientHeight};}).catch(()=>{});}
  this.emit(source,{kind:'protocol',method,params:p});
 }
 private async popup(parent:Source,page:Page){
  const action=parent.action;if(!action&&this.options.acceptNativePopups)return;if(!action||Date.now()-action.at>30000||this.sources.size>=DAILY_CHROME_LIMITS.sources){await page.close();return;}
  const size=parent.page.viewportSize();if(size)await page.setViewportSize(size);const source=await this.attach(parent.owner,page,{parentId:parent.id});
  // A proven semantic click may auto-follow; other popups require explicit selection.
  // Native attachment can finish after an HTTP redirect. Attribute the child
  // using the runtime's original window-open target, never the redirected URL.
  const proven=action.urls.has(this.options.popupTarget?.(page)??page.url());this.emit(parent,{kind:'source.child',childId:source.id,actionId:action.id,documentId:action.documentId,proven});
  if(source.closed)return;await this.metadata(source);
 }
 adopt(owner:string,parentId:string,sourceId:string){this.get(owner,parentId);const child=this.get(owner,sourceId);if(child.pending?.parentId!==parentId)throw browserError('新窗口来源已变化。',403);child.pending=undefined;}
 async releasePending(owner:string,parentId:string,sourceId:string){this.adopt(owner,parentId,sourceId);await this.call(owner,sourceId,{kind:'close'});}
 recover(owner:string,id:string,epoch:string){if(epoch!==this.state.epoch)throw browserError('后台实例已变化。',410);this.get(owner,id);}
 async call(owner:string,id:string,command:DailyChromeCommand,options:{signal?:AbortSignal;timeoutMs?:number;requestId?:string;beforeDispatch?:()=>void}={}){
  options.signal?.throwIfAborted();dailyChromeCommandSchema.parse(command);const source=this.get(owner,id);
  const work=source.tail.catch(()=>{}).then(()=>{options.signal?.throwIfAborted();this.get(owner,id);options.beforeDispatch?.();return this.perform(source,command,options.requestId??randomUUID());});
  source.tail=work.then(()=>{},()=>{});return work;
 }
 private async perform(source:Source,action:DailyChromeCommand,requestId:string):Promise<unknown>{
  const command=(method:string,params?:Record<string,unknown>)=>source.cdp.send(method as any,params as any) as Promise<any>;
  if(action.kind==='websiteFill'){
   const input=action.input;
   const current=()=>{if(source.closed||source.id!==input.tabId||source.documentId!==action.nativeDocumentId||
     !source.frameId||websiteOrigin(source.page.url())!==input.origin)throw browserError('请重新打开当前登录页面。',409);};
   current();
   const form=async(context:number,method:'probe'|'fill',login?:{username:string;password:string})=>{
    current();
    const result=await command('Runtime.callFunctionOn',{functionDeclaration:WEBSITE_LOGIN_FUNCTION,executionContextId:context,
     arguments:[{value:method},{value:input.origin},{value:login??null}],returnByValue:true});
    if(result.exceptionDetails||result.result?.value!==true)throw browserError('当前页面没有可填充的同站登录表单。',409);
   };
   if(input.action==='prepare'){
    const {executionContextId}=await command('Page.createIsolatedWorld',{frameId:source.frameId,worldName:'cloustra-website-passwords'});
    await form(executionContextId,'probe');const {offer,privateKey}=await createFormOffer();current();
    source.loginOffer={ticket:offer.ticket,key:privateKey,document:action.nativeDocumentId,lease:input.leaseId,origin:input.origin,context:executionContextId,expires:Date.now()+30000};
    return offer;
   }
   const saved=source.loginOffer;
   if(!saved||saved.ticket!==input.ticket||saved.document!==action.nativeDocumentId||saved.lease!==input.leaseId||saved.origin!==input.origin||saved.expires<=Date.now())throw browserError('填充已过期，请重新选择账号。',409);
   source.loginOffer=undefined;
   const login=await openWebsiteFill(saved.key,input);
   await form(saved.context,'fill',login);return {filled:true};
  }
  if(action.kind==='navigate'||action.kind==='search'){
   const url=action.kind==='navigate'?action.url:(this.options.searchUrl??'https://www.google.com/search?q={query}').replace('{query}',encodeURIComponent(action.query));
   this.emit(source,{kind:'source.metadata',url,title:'正在打开…',loading:true});
   // Page.navigate acknowledges starting navigation; never await DOMContentLoaded/load/idle.
   const result=await command('Page.navigate',{url});if(result.errorText)throw browserError('源网页无法打开：'+result.errorText,502);return {};
  }
  if(action.kind==='resync'){
   await command('Runtime.evaluate',{expression:dailyChromeBootstrap()});await source.frames?.resync();const documentId=source.documentId,contextId=source.contextId,tree=await command('Page.getResourceTree');void source.network.hydrate(tree.frameTree,()=>!source.closed&&source.documentId===documentId&&source.contextId===contextId);void this.metadata(source);return {};
  }
  if(action.kind==='feedback'||action.kind==='renderFeedback'){
   const guard=()=>{this.get(source.owner,source.id);if(source.documentId!==action.documentId)throw browserError('网页文档已变化。',409);};guard();
   return source.journal.run({requestId,digest:JSON.stringify(action),leaseId:action.leaseId,seq:action.seq},async()=>{
    const popup=['drag','click','key','submit','gesture','pointerUp'].includes(action.action.kind);if(popup)source.action={id:requestId,documentId:action.documentId,active:true,at:Date.now(),urls:new Set()};
    try{
     if(action.kind==='feedback'&&action.action.kind==='loadMore'){if(!action.action.frameDocumentId)throw browserError('嵌入页面标识缺失。',400);await source.frames!.loadMore(action.action.frameDocumentId,action.action.nodeId,action.action.generation,guard);}
     else if(action.kind==='renderFeedback')await applyDailyRenderFeedback(action.action,command,source.pointer,guard);
     else {const frameId='frameDocumentId'in action.action?action.action.frameDocumentId:undefined,frame=frameId?source.frames?.get(frameId):undefined;
      const frameGuard=()=>{guard();if(frameId&&source.frames?.get(frameId)!==frame)throw browserError('嵌入页面已变化。',409);};
      await new DailyFeedbackExecutor({nativeDocumentId:frameId??action.documentId,point:frame?framePointMapper(frame):undefined,command:c=>{if(c.kind!=='protocol')throw Error('Invalid native feedback');return command(c.method,c.params);},evaluate:async<T>(expression:string)=>{frameGuard();if(frame){try{return await frame.evaluate(expression) as T;}catch{throw browserError('嵌入页面或控件已变化。',409);}}const r=await command('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true,userGesture:action.action.kind!=='scroll'});if(r.exceptionDetails)throw browserError('网页节点已变化。',409);return r.result?.value as T;}}).apply(action.action,action.leaseId,action.seq,frameGuard,requestId);if(frameId)void command('Runtime.evaluate',{expression:`window.__butlerChromeCollector?.mark(${JSON.stringify(action.leaseId)},${action.seq})`}).catch(()=>{});}

     return {phase:'dispatched'};
    }finally{if(popup&&source.action?.id===requestId)source.action.active=false;}
   });
  }
  if(action.kind==='media'){if(source.documentId!==action.documentId)throw browserError('视频所在文档已变化。',409);return source.media.run(action.action);}
  if(action.kind==='protocol'){const generation=source.viewportGeneration,result=await command(action.method,action.params);if(action.method==='Page.getLayoutMetrics'&&generation===source.viewportGeneration){const v=result.cssVisualViewport;if(v?.clientWidth>0&&v?.clientHeight>0)source.viewport={width:v.clientWidth,height:v.clientHeight};}return result;}
  if(action.kind==='reload'){await command('Page.reload');return {};}
  if(action.kind==='back'||action.kind==='forward'){const h=await command('Page.getNavigationHistory'),entry=h.entries[h.currentIndex+(action.kind==='back'?-1:1)];if(entry)await command('Page.navigateToHistoryEntry',{entryId:entry.id});return {};}
  if(action.kind==='close'||action.kind==='release'){await source.page.close();return {closed:true};}
  throw browserError('不支持的浏览器操作。',400);
 }
 private forget(source:Source){if(source.closed)return;this.emit(source,{kind:'source.closed'});source.closed=true;clearTimeout(source.paintTimer);source.pendingPaint=undefined;source.frames?.dispose();source.network.dispose();void source.media.dispose().catch(()=>{});this.sources.delete(source.id);this.pages.delete(source.page);}
 async close(){if(this.closing)return this.closing;return this.closing=(async()=>{await this.starting;const context=this.context;if(context)await context.close();this.context=undefined;this.state.connected=false;for(const source of [...this.sources.values()])this.forget(source);})().finally(()=>{this.closing=undefined;});}
}
