import {DailyContentLoader} from '../daily-chrome/content-load.js';
import type {Page,Frame,CDPSession} from 'playwright-core';
import type {DailyChromeEvent} from '../../../shared/daily-chrome.js';
import {dailyChromeBootstrap} from '../chrome/source-bootstrap.js';
import {BrowserSourceNetwork} from '../chrome/source-network.js';
import {browserError} from '../network.js';

interface OwnedFrame {frame:Frame;documentId?:string;topDocumentId?:string;tail:Promise<void>;cdp?:CDPSession;network?:BrowserSourceNetwork;closed:boolean;revision:number;connection:number;loader?:DailyContentLoader}
/** Child documents stay in their original Chromium origins. Only inert document
 * changes and original resources leave the process; no website code runs locally. */
export class StandaloneFrames {
 private frames=new Map<Frame,OwnedFrame>();private closed=false;
 constructor(private page:Page,private topDocument:()=>string|undefined,private emit:(event:DailyChromeEvent)=>void,private popupIntent?:(value:{actionId:string;url:string})=>void){}
 async install(){
  await this.page.exposeBinding('__butlerFrameEmit',({frame},raw:unknown)=>{
   if(this.closed||frame===this.page.mainFrame()||typeof raw!=='string'||raw.length>4194304)return;
   const owned=this.own(frame);if(!owned)return;
   owned.tail=owned.tail.catch(()=>{}).then(()=>this.receive(owned,raw)).catch(()=>{});
  });
  await this.page.addInitScript({content:dailyChromeBootstrap(true)});
  this.page.on('framenavigated',frame=>{if(frame===this.page.mainFrame())return;const previous=this.frames.get(frame),owned=this.own(frame);if(previous&&owned)this.connect(owned);void frame.evaluate(dailyChromeBootstrap(true)).catch(()=>{});});
  this.page.on('framedetached',frame=>{const owned=this.frames.get(frame);if(owned)this.drop(owned);});
 }
 private own(frame:Frame){
  // Browser-owned viewers and extension UI are not website child documents.
  const website=(f:Frame)=>!f.url()||/^(https?:\/\/|blob:|data:|about:(?:blank|srcdoc)$)/.test(f.url());
  if(!website(frame))return;
  if(this.frames.has(frame))return this.frames.get(frame);
  let parent=frame.parentFrame(),depth=1;while(parent&&parent!==this.page.mainFrame()){if(!website(parent))return;depth++;parent=parent.parentFrame();}
  if(!parent||depth>4||this.frames.size>=16)return;
  const owned:OwnedFrame={frame,tail:Promise.resolve(),closed:false,revision:0,connection:0};this.frames.set(frame,owned);
  this.connect(owned);return owned;
 }
 private connect(owned:OwnedFrame){
  const frame=owned.frame,connection=++owned.connection;owned.network?.dispose();owned.network=undefined;void owned.cdp?.detach().catch(()=>{});owned.cdp=undefined;
  // CDP sessions on out-of-process frames include their own resource events.
  void this.page.context().newCDPSession(frame).then(async cdp=>{
   if(owned.closed||connection!==owned.connection){await cdp.detach();return;}owned.cdp=cdp;
   const command=(method:string,params?:Record<string,unknown>)=>cdp.send(method as any,params as any) as Promise<any>;
   const resources=new Set<string>();
   owned.network=new BrowserSourceNetwork(command,()=>undefined,event=>{
    if(owned.closed||connection!==owned.connection||owned.topDocumentId!==this.topDocument())return;
    // Child HTML already travels as a scoped document. In particular, a PDF
    // viewer's duplicate Document response must not replace the top-level PDF.
    if(event.kind==='network.response'){if(!/^(text\/css|image\/|font\/|application\/font)/.test(event.mime))return;resources.add(event.requestId);}
    if(!('requestId'in event)||!resources.has(event.requestId))return;
    this.emit(event);if(event.kind==='network.end'||event.kind==='network.failed')resources.delete(event.requestId);
   });
   for(const method of ['Network.responseReceived','Network.dataReceived','Network.loadingFinished','Network.loadingFailed'])cdp.on(method as any,p=>{if(connection===owned.connection)owned.network?.event(method,p);});
   await command('Network.enable',{maxTotalBufferSize:8388608,maxResourceBufferSize:4194304,maxPostDataSize:0});await command('Page.enable');
   await frame.waitForLoadState('domcontentloaded',{timeout:10000}).catch(()=>{});if(connection===owned.connection)await this.hydrate(owned);
  }).catch(()=>{/* Same-process frames are already covered by the top session. */});
 }
 private async hydrate(owned:OwnedFrame){
  const top=owned.topDocumentId;if(!top||!owned.cdp)return;
  const tree=await owned.cdp.send('Page.getResourceTree').catch(()=>undefined);
  if(tree)await owned.network?.hydrate(tree.frameTree,()=>!owned.closed&&top===this.topDocument());
 }
 private send(owned:OwnedFrame,event:'initial'|'delta'|'styles'|'closed',data:string){
  const documentId=this.topDocument();if(!owned.closed&&documentId&&owned.topDocumentId===documentId&&owned.documentId)this.emit({kind:'source.frame',documentId,frameDocumentId:owned.documentId,event,data});
 }
 private async receive(owned:OwnedFrame,raw:string){
  if(owned.closed||this.closed)return;const value=JSON.parse(raw);
  if(value.kind==='navigation'){
   if(typeof value.documentId!=='string')return;
   // Playwright child bindings and top-level CDP bindings use separate event
   // channels. Keep this child's ordered queue while the parent event catches
   // up instead of dropping its only navigation/initial pair.
   let top:string|undefined;
   for(let attempt=0;attempt<50&&!owned.closed&&!this.closed;attempt++){
    const current=this.topDocument();
    if(current&&await this.page.mainFrame().evaluate(()=>(window as any).__butlerChromeCollector?.documentId).catch(()=>undefined)===current){top=current;break;}
    await new Promise(r=>setTimeout(r,100));
   }
   if(!top||owned.closed||this.closed||await owned.frame.evaluate(()=>(window as any).__butlerChromeCollector?.documentId).catch(()=>undefined)!==value.documentId)return;
   if(owned.documentId&&owned.documentId!==value.documentId){this.send(owned,'closed','');owned.loader=undefined;owned.revision=0;}
   owned.documentId=value.documentId;owned.topDocumentId=top;
   // Binding the actual frame element prevents unrelated frame IDs or node IDs
   // from becoming feedback targets. Parent collection may still be starting.
   for(let attempt=0;attempt<20&&!owned.closed;attempt++){
    const element=await owned.frame.frameElement();
    const attached=await element.evaluate((node,id)=>{const c=(window as any).__butlerChromeCollector;if(!c?.active)return false;c.frame(node,id);return true;},owned.documentId).finally(()=>element.dispose());
    if(attached)break;await new Promise(r=>setTimeout(r,50));
   }
   void this.hydrate(owned).catch(()=>{});return;
  }
  if(value.documentId!==owned.documentId)return;
  if(value.kind==='popup-intent'&&value.proven===true&&typeof value.actionId==='string'&&typeof value.url==='string')this.popupIntent?.(value);
  if((value.kind==='initial'||value.kind==='delta')&&typeof value.data==='string'){owned.revision++;this.send(owned,value.kind,value.data);}
  else if(value.kind==='styles'&&Array.isArray(value.styles))this.send(owned,'styles',JSON.stringify(value.styles));
 }
 get(documentId:string){const owned=[...this.frames.values()].find(f=>!f.closed&&f.documentId===documentId&&f.topDocumentId===this.topDocument()&&!f.frame.isDetached());if(!owned)throw browserError('嵌入页面已变化，请等待新内容。',409);return owned.frame;}
 async loadMore(documentId:string,nodeId:number,generation:number,guard:()=>void){
  const frame=this.get(documentId),owned=this.frames.get(frame)!;
  const check=()=>{guard();if(this.get(documentId)!==frame)throw browserError('嵌入页面已变化。',409);};
  owned.loader??=new DailyContentLoader({state:{documentId},nativeDocumentId:documentId,capture:{get revision(){return owned.revision;}},evaluate:async(expression,options)=>{check();options?.beforeDispatch?.();try{return await frame.evaluate(expression);}catch{throw browserError('嵌入页面的内容区域已变化。',409);}}});
  return owned.loader.request({documentId,nodeId,generation},check);
 }
 async resync(){await Promise.allSettled(this.page.frames().filter(f=>f!==this.page.mainFrame()).map(f=>f.evaluate(dailyChromeBootstrap(true))));}
 private drop(owned:OwnedFrame){this.send(owned,'closed','');owned.closed=true;owned.network?.dispose();void owned.cdp?.detach().catch(()=>{});this.frames.delete(owned.frame);}
 dispose(){this.closed=true;for(const owned of [...this.frames.values()])this.drop(owned);}
}
