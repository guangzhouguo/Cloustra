import type {Page} from 'playwright-core';
import {CHROME_ATTRS,CHROME_LIMITS,CHROME_STYLES,CHROME_TAGS,type ChromeAction,type ChromeDelta,type ChromeNode,type ChromeSnapshot} from '../../../shared/chrome-browser.js';
import {CHROME_COLLECTOR_SCRIPT} from './collector-script.js';
import {ChromeResources} from './resources.js';
import {browserError} from '../network.js';
import {packChromeWire,unpackChromeWire} from '../../../shared/chrome-wire.js';
import {ChromeDocument} from './document.js';
export class ChromeCapture {
 title='';initialLoading=true;private history:ChromeDelta[]=[];private bytes=0;revision=0;error='';private active=true;
 private model?:ChromeDocument;private pending:unknown[]=[];private sizes=new WeakMap<ChromeDelta,number>();
 private initial:Promise<void>;private completeInitial!:()=>void;private rejectInitial!:(error:Error)=>void;
 private disposing?:Promise<void>;
 private unsubscribeResources:()=>void;
 private constructor(readonly page:Page,readonly documentId:string,private changed:(delta:ChromeDelta)=>void,readonly resources:ChromeResources,private onError:()=>void){this.initial=new Promise((resolve,reject)=>{this.completeInitial=resolve;this.rejectInitial=reject;});void this.initial.catch(()=>{});this.unsubscribeResources=resources.onChange(()=>{void this.refreshResources();});}
 private failed(){if(this.error)return;this.error='页面超出当前支持范围';this.rejectInitial(browserError(this.error,422));this.onError();void this.dispose().catch(()=>{});}
 private assertLive(){if(this.error)throw browserError(this.error,422);if(!this.active)throw browserError('网页采集已关闭。',410);}
 private receive(raw:unknown){
  if(!this.active||this.error)return;
  try{if(typeof raw!=='string'||raw.length>CHROME_LIMITS.snapshotBytes)throw Error('collector-envelope');const value=unpackChromeWire<any>(JSON.parse(raw));if(value.documentId!==this.documentId)return;
   if(!this.model){if(this.pending.length>=64)throw Error('collector-backpressure');this.pending.push(raw);return;}
   if(value.error){this.failed();return;}if(value.ready===true){this.completeInitial();return;}
   if(!Array.isArray(value.ops)||value.ops.length>CHROME_LIMITS.nodes*4||!Number.isSafeInteger(value.revision)||value.revision<1)throw Error('collector-delta');
   const d:ChromeDelta={documentId:this.documentId,revision:value.revision,appliedLeaseId:typeof value.appliedLeaseId==='string'?value.appliedLeaseId:null,appliedSeq:Number.isSafeInteger(value.appliedSeq)?value.appliedSeq:0,ops:value.ops};this.model.apply(d);this.revision=d.revision;for(const op of d.ops)if(op.kind==='meta')this.title=op.title;
   const bytes=Buffer.byteLength(JSON.stringify(packChromeWire(d)));this.sizes.set(d,bytes);if(bytes>CHROME_LIMITS.historyBytes){this.history=[];this.bytes=0;}else{this.history.push(d);this.bytes+=bytes;while(this.bytes>CHROME_LIMITS.historyBytes)this.bytes-=this.sizes.get(this.history.shift()!)!;}
   this.changed(d);this.resources.schedule();
  }catch{this.failed();}
 }
 static async attach(page:Page,options:{documentId:string;onChange:(d:ChromeDelta)=>void;onError?:()=>void;resources?:ChromeResources;progressive?:boolean}):Promise<ChromeCapture>{
  const capture=new ChromeCapture(page,options.documentId,options.onChange,options.resources??new ChromeResources(page,options.documentId),options.onError??(()=>{}));
  // A binding can survive navigation; every envelope also carries the source document ID.
  if(!(page as any).__butlerChromeBinding){await page.exposeBinding('__butlerChromeEmit',(source,value)=>{if(source.frame===page.mainFrame())(page as any).__butlerChromeReceiver?.(value);});(page as any).__butlerChromeBinding=true;}
  (page as any).__butlerChromeReceiver=(value:unknown)=>capture.receive(value);
  try{const text=await page.evaluate('('+CHROME_COLLECTOR_SCRIPT+')('+JSON.stringify({documentId:options.documentId,tags:CHROME_TAGS,attrs:CHROME_ATTRS,styles:CHROME_STYLES,nodeLimit:CHROME_LIMITS.nodes,depthLimit:CHROME_LIMITS.depth,resources:capture.resources.mapping(),progressive:true})+')');
   if(typeof text!=='string'||text.length>CHROME_LIMITS.snapshotBytes)throw Error('collector-initial');const {sourceReadyState,...value}=unpackChromeWire<ChromeSnapshot&{sourceReadyState?:string}>(JSON.parse(text));capture.title=value.title;capture.initialLoading=sourceReadyState!=='complete';if(value.documentId!==options.documentId||value.revision!==0)throw Error('collector-document');capture.model=new ChromeDocument(value);
   const queued=capture.pending.splice(0);for(const raw of queued)capture.receive(raw);if(capture.error)throw Error(capture.error);if(!options.progressive)await capture.initial;
   void capture.resources.prime();capture.resources.startFonts();return capture;
  }catch{await capture.dispose();throw browserError('页面超出当前支持范围，暂时不能映射。',422);}
 }
 async snapshot():Promise<ChromeNode[]>{const value=await this.snapshotState();void this.resources.prime();return value.nodes;}
 changes(afterRevision:number){return this.history.filter(d=>d.revision>afterRevision);}
 async current(){return this.active&&!this.error&&await this.page.evaluate(id=>(window as any).__butlerChromeCollector?.documentId===id,this.documentId).catch(()=>false);}
 async snapshotState(options:{progressive?:boolean}={}):Promise<ChromeSnapshot>{
  this.assertLive();if(!options.progressive){await this.initial;this.assertLive();await this.page.evaluate(async id=>{const c=(window as any).__butlerChromeCollector;if(c?.documentId!==id)throw Error('document changed');await c.flush();},this.documentId);}
  this.assertLive();if(!this.model)throw browserError('页面尚未准备好。',422);return this.model.snapshot();
 }
 async mark(leaseId:string,seq:number){await this.page.evaluate(({leaseId,seq})=>(window as any).__butlerChromeCollector.mark(leaseId,seq),{leaseId,seq});}
 async refreshResources(){if(this.active)await this.page.evaluate(value=>(window as any).__butlerChromeCollector?.resources(value.resources,value.fonts),{resources:this.resources.mapping(),fonts:this.resources.fontManifest()}).catch(()=>{});}
 async apply(action:ChromeAction,scopeGuard:()=>void=()=>{}):Promise<void>{
  const guard=()=>{scopeGuard();this.assertLive();};guard();
  if(!('nodeId'in action))throw browserError('无效的网页操作。');
  if(action.kind==='scroll'&&action.mailList)throw browserError('此旧版主机不支持邮件列表滚动。',422);
  const handle=await this.page.evaluateHandle(id=>(window as any).__butlerChromeCollector?.node(id),action.nodeId),element=handle.asElement();
  try{if(!element||!await element.evaluate(n=>n.isConnected))throw browserError('网页节点已失效。',409);
   const readyClick=async()=>{
    const hitPoint=(n:Element,at:{x:number;y:number}|null)=>{if(!n.isConnected||n.closest(':disabled,[inert]'))return null;const style=getComputedStyle(n);if(style.visibility!=='visible'||style.pointerEvents==='none')return null;const hit=(x:number,y:number)=>{const target=document.elementFromPoint(x,y);return target&&(target===n||n.contains(target));};if(at)return hit(at.x,at.y)?at:null;for(const rect of n.getClientRects()){const left=Math.max(0,rect.left),right=Math.min(innerWidth,rect.right),top=Math.max(0,rect.top),bottom=Math.min(innerHeight,rect.bottom);if(right<=left||bottom<=top)continue;const x=(left+right)/2,y=(top+bottom)/2;if(hit(x,y))return {x,y};}return null;};
    for(let attempt=0;attempt<2;attempt++){
     const point=await element.evaluate(hitPoint,null);guard();if(!point)break;
     // Hover handlers can move or cover the target. Recheck the actual pointer
     // position afterwards, including Playwright's inherited ARIA enabled state.
     await this.page.mouse.move(point.x,point.y);guard();if(!await element.isEnabled())break;
     const hit=await element.evaluate(hitPoint,point);guard();if(!hit)continue;
     try{await this.page.mouse.down();}finally{await this.page.mouse.up();}return;
    }
    const deadline=Date.now()+3000;for(;;){guard();try{await element.click({trial:true,timeout:100});break;}catch(e){guard();if(Date.now()>=deadline)throw e;}}const box=await element.boundingBox();guard();if(!box)throw browserError('网页节点已失效。',409);await this.page.mouse.click(box.x+box.width/2,box.y+box.height/2);};
   guard();if(action.kind==='click')await readyClick();
   else if(action.kind==='drag')throw browserError('此旧版主机不支持本地拖动，请更新主机。',422);
   else if(action.kind==='edit'){const type=await element.evaluate(n=>({tag:n.tagName,type:(n as HTMLInputElement).type}));if(!['INPUT','TEXTAREA'].includes(type.tag)||['file','hidden','button','submit','reset','checkbox','radio'].includes(type.type))throw browserError('此控件暂不支持编辑。',422);guard();await element.fill(action.value,{force:true,timeout:300});}
   else if(action.kind==='toggle'){const checked=await element.isChecked();guard();if(checked!==action.checked)await readyClick();}
   else if(action.kind==='select'){const exists=await element.evaluate((n,value)=>n instanceof HTMLSelectElement&&[...n.options].some(o=>o.value===value&&!o.disabled),action.value);guard();if(!exists)throw browserError('选项已失效。',409);await element.selectOption(action.value,{force:true,timeout:300});}
   else if(action.kind==='key')await element.press(action.key,{timeout:3000,noWaitAfter:true});
   else if(action.kind==='submit'){await element.evaluate(n=>{if(!(n instanceof HTMLFormElement))throw Error();n.requestSubmit();});}
   else if(action.kind==='scroll')await element.evaluate((n,value)=>{const node=n===document.body?document.scrollingElement??n:n;node.scrollTo(value.left,value.top);},{left:action.left,top:action.top});
  }finally{await handle.dispose();}
 }
 dispose():Promise<void>{return this.disposing??=this.finishDispose();}
 private async finishDispose(){if(!this.active)return;this.active=false;this.rejectInitial(browserError('网页采集已关闭。',410));this.pending=[];this.unsubscribeResources();const drained=this.resources.clear(this.documentId);await this.page.evaluate(id=>{const c=(window as any).__butlerChromeCollector;if(c?.documentId===id)c.dispose();},this.documentId).catch(()=>{});await drained;this.history=[];this.model=undefined;}
}
