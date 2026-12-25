import {packChromeWire} from '../../../shared/chrome-wire.js';
import type {ChromeRenderScope,ChromeRenderModeRequest,ChromeRenderInput,ChromeRenderCommand,ChromeViewState} from '../../../shared/chrome-render.js';
import {chromeRenderModeSchema,chromeRenderInputSchema,chromeRenderPauseSchema} from '../../../shared/remote/chrome-render.js';
import {ChromeRenderView} from './render-view.js';
import {readFile,mkdir,writeFile,rename} from 'node:fs/promises';
import {join} from 'node:path';
import {randomUUID,randomBytes,createHmac} from 'node:crypto';
import type {Page} from 'playwright-core';
import type {BrowserOwner,ChromeTabView,ChromeCommand,ChromeCommandBatch,ChromeCommandBatchResult,ChromeReceipt,ChromeSnapshotPage,ChromeUpdatePage} from '../../../shared/chrome-browser.js';
import {CHROME_LIMITS} from '../../../shared/chrome-browser.js';
import {chromeCommandSchema,chromeCommandBatchSchema} from '../../../shared/remote/chrome-browser.js';
import {HumanChromeHost} from './host.js';
import {ChromeCapture} from './capture.js';
import {ChromeResources} from './resources.js';
import {browserError} from '../network.js';
type Guard=()=>void;
interface Scope {tabId:string;documentId:string;leaseId:string}
interface Tab {refreshGeneration:number;openerTabId?:string;popupPending?:boolean;mode:'local'|'full';viewId:string;requireView:boolean;render?:ChromeRenderView;tabId:string;page:Page;owner:BrowserOwner;leaseId:string;documentId:string;title:string;loading:boolean;error?:string;restored?:boolean;capture?:ChromeCapture;ready:Promise<void>;seq:number;waiters:Set<()=>void>;receipts:Map<string,{digest:string;promise:Promise<ChromeReceipt>}>;frozen?:{format?:'compact-v1';id:string;documentId:string;leaseId:string;at:number;revision:number;data:string[]}}
const same=(a:BrowserOwner,b:BrowserOwner)=>JSON.stringify(a)===JSON.stringify(b);
/** Leases/actions are transient; only allowed tab URLs and owner identifiers persist. */
export class ChromeBrowserService {
 private tabs=new Map<string,Tab>();private secret=randomBytes(32);private closed=false;
 private restoring?:Promise<void>;private saveTail:Promise<unknown>=Promise.resolve();
 private viewReceipts=new Map<string,{digest:string;promise:Promise<unknown>}>();
 private opens=new Map<string,{digest:string;promise:Promise<ChromeTabView>}>();private taken=new Map<string,{tabId:string;leaseId:string}>();
 constructor(private options:{host:HumanChromeHost}){options.host.onPopup=(opened,opener)=>{const parent=[...this.tabs.values()].find(t=>t.page===opener);if(parent&&!this.closed){const child=this.register(opened,parent.owner);child.openerTabId=parent.tabId;parent.popupPending=true;this.wake(parent);}else void options.host.closeTab(opened.tabId);};}
 private get sessionPath(){return join(this.options.host.options.dataDir,'browser','human-tabs.json');}
 private save(){const entries=[...this.tabs.values()].filter(t=>!t.page.isClosed()&&/^https?:/.test(t.page.url())).slice(0,8).map(t=>({owner:t.owner,url:t.page.url()}));const text=JSON.stringify(entries);const result=this.saveTail.catch(()=>{}).then(async()=>{await mkdir(join(this.options.host.options.dataDir,'browser'),{recursive:true,mode:0o700});const path=this.sessionPath+'.tmp';await writeFile(path,text,{mode:0o600});await rename(path,this.sessionPath);});this.saveTail=result;return result;}
 restore():Promise<void>{return this.restoring??=(async()=>{let entries:unknown;try{const text=await readFile(this.sessionPath,'utf8');if(text.length>65536)return;entries=JSON.parse(text);}catch{return;}if(!Array.isArray(entries))return;
  for(const entry of entries.slice(0,8)){if(this.closed)return;const o=entry?.owner;if(typeof entry?.url!=='string'||entry.url.length>4096||!o||!(o.kind==='local'||o.kind==='paired'&&['computerId','sessionId','origin'].every(k=>typeof o[k]==='string'&&o[k].length<=4096)))continue;try{await this.options.host.validateNavigation(entry.url);const opened=await this.options.host.createTab('human'),tab=this.register(opened,o);tab.restored=true;await tab.ready;await this.options.host.withTab(tab.tabId,p=>p.goto(entry.url,{waitUntil:'commit'}));await tab.ready;}catch{/* An unreachable/blocked URL never restores actions. */}}
 })();}
 private digest(value:unknown){return createHmac('sha256',this.secret).update(JSON.stringify(value)).digest('hex');}
 private viewState(tab:Tab):ChromeViewState{return {mode:tab.mode,viewId:tab.viewId,documentId:tab.documentId,leaseId:tab.leaseId,lastSeq:tab.seq};}
 private checkView(tab:Tab,id?:string){if((tab.requireView||id!==undefined)&&id!==tab.viewId)throw browserError('网页显示模式已变化，请重新读取。',409);}
 private async stopRender(tab:Tab){const old=tab.render;tab.render=undefined;await old?.dispose();}
 private full(owner:BrowserOwner,input:ChromeRenderScope,guard:Guard){const tab=this.owned(owner,input,guard);this.checkView(tab,input.viewId);if(tab.mode!=='full'||!tab.render)throw browserError('网页视图已暂停，请重新连接。',409);return tab;}
 private async viewMutation<T>(operation:string,owner:BrowserOwner,input:ChromeRenderModeRequest|ChromeRenderScope&{requestId:string},guard:Guard,work:(tab:Tab,page:Page)=>Promise<T>):Promise<T>{
  this.owned(owner,{tabId:input.tabId,leaseId:input.leaseId},guard);const key=this.digest([operation,owner,input.requestId]),digest=this.digest(input),existing=this.viewReceipts.get(key);
  if(existing){if(existing.digest!==digest)throw browserError('同一请求编号内容不同。',409);const result=await existing.promise as T,tab=this.owned(owner,{tabId:input.tabId,leaseId:input.leaseId},guard);if(result&&typeof result==='object'&&'viewId'in result&&result.viewId!==tab.viewId)throw browserError('网页显示模式已变化。',409);return result;}
  if(this.viewReceipts.size>=4096)throw browserError('网页请求次数过多。',429);
  const promise=this.options.host.withTab(input.tabId,async page=>{const tab=this.owned(owner,input,guard);this.checkView(tab,input.viewId);return work(tab,page);});this.viewReceipts.set(key,{digest,promise});return promise;
 }
 async renderMode(owner:BrowserOwner,input:ChromeRenderModeRequest,guard:Guard=()=>{}):Promise<ChromeViewState>{
  chromeRenderModeSchema.parse(input);return this.viewMutation('mode',owner,input,guard,async(tab,page)=>{
   tab.mode=input.mode;tab.requireView=true;tab.viewId=randomUUID();tab.error=undefined;tab.frozen=undefined;const viewId=tab.viewId;
   const check=()=>{this.owned(owner,input,guard);if(tab.viewId!==viewId||tab.mode!==input.mode)throw browserError('网页视图已更新。',409);};
   await this.stopRender(tab);check();const old=tab.capture;tab.capture=undefined;await old?.dispose();check();this.wake(tab);
   if(input.mode==='full'){
    const view=await ChromeRenderView.attach(page,{width:input.width,height:input.height,assertActive:check,onIdle:()=>{if(tab.render===view){tab.render=undefined;tab.viewId=randomUUID();this.wake(tab);}}});
    try{this.owned(owner,{tabId:input.tabId,leaseId:input.leaseId},guard);if(tab.viewId!==viewId||tab.mode!=='full')throw browserError('网页视图已更新。',409);tab.render=view;}catch(error){await view.dispose();throw error;}
   }else{check();await page.setViewportSize({width:input.width,height:input.height});check();await this.refresh(tab);}
   this.owned(owner,{tabId:input.tabId,leaseId:input.leaseId},guard);this.wake(tab);return this.viewState(tab);
  });
 }
 async renderNext(owner:BrowserOwner,input:ChromeRenderScope&{afterFrameId?:string;waitMs:number},signal:AbortSignal,guard:Guard=()=>{}){
  const tab=this.full(owner,input,guard),view=tab.render!;if(tab.popupPending){tab.popupPending=false;return;}
  const popup=new AbortController(),wake=()=>{if(tab.popupPending)popup.abort();};tab.waiters.add(wake);
  try{let frame;try{frame=await view.next(input.afterFrameId,AbortSignal.any([signal,popup.signal]),input.waitMs);}catch(error){if(!popup.signal.aborted)throw error;}
   signal.throwIfAborted();this.full(owner,input,guard);if(tab.popupPending){tab.popupPending=false;return;}
   if(frame){tab.title=await tab.page.title().catch(()=>tab.title);this.full(owner,input,guard);}return frame;
  }finally{tab.waiters.delete(wake);}
 }
 async renderFrame(owner:BrowserOwner,input:ChromeRenderScope&{frameId:string;offset:number},guard:Guard=()=>{}){const tab=this.full(owner,input,guard),value=tab.render!.chunk(input.frameId,input.offset);this.full(owner,input,guard);return value;}
 async renderPresented(owner:BrowserOwner,input:ChromeRenderScope&{frameId:string},guard:Guard=()=>{}){this.full(owner,input,guard).render!.presented(input.frameId);this.full(owner,input,guard);}
 async renderPause(owner:BrowserOwner,input:ChromeRenderScope&{requestId:string},guard:Guard=()=>{}){
  chromeRenderPauseSchema.parse(input);await this.viewMutation('pause',owner,input,guard,async tab=>{tab.viewId=randomUUID();await this.stopRender(tab);this.wake(tab);});
 }
 async renderInput(owner:BrowserOwner,input:ChromeRenderInput,guard:Guard=()=>{}):Promise<ChromeReceipt|ChromeCommandBatchResult>{
  chromeRenderInputSchema.parse(input);if('commands'in input){const receipts:ChromeReceipt[]=[];for(const command of input.commands){const receipt=await this.renderCommand(owner,command,guard);receipts.push(receipt);if(receipt.phase!=='dispatched')break;}return {receipts};}return this.renderCommand(owner,input,guard);
 }
 private async renderCommand(owner:BrowserOwner,input:ChromeRenderCommand,guard:Guard):Promise<ChromeReceipt>{
  const tab=this.full(owner,input,guard),key=this.digest([owner,input.requestId]),digest=this.digest(input),old=tab.receipts.get(key);
  if(old){if(old.digest!==digest)throw browserError('同一请求编号内容不同。',409);const result=await old.promise;this.full(owner,input,guard);return result;}
  if(tab.receipts.size>=4096)throw browserError('操作过多，请重新打开标签。',429);
  const promise=this.options.host.withTab(input.tabId,async page=>{
   const current=this.full(owner,input,guard),view=current.render!,action=input.action;
   const navigation=['navigate','back','forward','reload'].includes(action.kind),viewport=action.kind==='viewport';
   if(input.seq<=current.seq)throw browserError('操作顺序已失效。',409);
   if(!navigation&&!viewport&&action.kind!=='pointerCancel')try{await view.validate(action,input.frameId!,input.viewportId!);}catch(error){this.full(owner,input,guard);if(action.kind==='pointerUp')await view.releasePointer();throw error;}
   if(action.kind==='navigate')await this.options.host.validateNavigation(action.url);
   this.full(owner,input,guard);if(input.seq<=current.seq)throw browserError('操作顺序已失效。',409);current.seq=input.seq;current.restored=false;
   let dispatched=false;try{dispatched=true;
    if(navigation){current.loading=true;const pending=action.kind==='navigate'?page.goto(action.url,{waitUntil:'commit'}):action.kind==='back'?page.goBack({waitUntil:'commit'}):action.kind==='forward'?page.goForward({waitUntil:'commit'}):page.reload({waitUntil:'commit'});void pending.catch(()=>{if(!page.isClosed()){current.loading=false;current.error='网站暂时无法加载，请刷新或打开其他网址。';this.wake(current);}});}
    else await view.apply(action,()=>{this.full(owner,input,guard);},input.viewportId);
    this.owned(owner,{tabId:input.tabId,leaseId:input.leaseId},guard);return {requestId:input.requestId,phase:'dispatched' as const,leaseId:input.leaseId,seq:input.seq};
   }catch(error){if(!dispatched||(error as {status?:number}).status)throw error;return {requestId:input.requestId,phase:'unknown' as const,leaseId:input.leaseId,seq:input.seq};}
  });tab.receipts.set(key,{digest,promise});return promise;
 }
 private wake(tab:Tab){for(const wake of [...tab.waiters])wake();}
 private owned(owner:BrowserOwner,input:Pick<Scope,'tabId'>&Partial<Scope>,guard:Guard):Tab{guard();if(this.closed)throw browserError('Chrome 服务已关闭。',410);const tab=this.tabs.get(input.tabId);if(!tab||tab.page.isClosed())throw browserError('Chrome 标签已关闭。',410);if(!same(owner,tab.owner))throw browserError('该网页由另一台设备控制，请先接管。',403);if(input.leaseId&&input.leaseId!==tab.leaseId||input.documentId&&input.documentId!==tab.documentId)throw browserError('网页或控制权已变化，请重新读取。',409);return tab;}
 private view(tab:Tab,owner:BrowserOwner):ChromeTabView{return same(tab.owner,owner)?{...(tab.page.viewportSize()?{viewport:tab.page.viewportSize()!}:{}),...(tab.openerTabId?{openerTabId:tab.openerTabId}:{}),view:this.viewState(tab),tabId:tab.tabId,documentId:tab.documentId,leaseId:tab.leaseId,title:tab.title,url:tab.page.url(),loading:tab.loading,...(tab.restored?{restored:true}:{}),...(tab.error?{error:tab.error}:{})}:{tabId:tab.tabId,documentId:tab.documentId,title:'另一台设备的标签',url:'',loading:false};}
 list(owner:BrowserOwner,guard:Guard=()=>{}){guard();return {available:true,compactProtocol:1,openViewport:true,renderProtocol:1,renderPointerCancel:true,renderGesture:true,commandBatchSize:CHROME_LIMITS.commandBatchSize,tabs:[...this.tabs.values()].filter(t=>!t.page.isClosed()).map(t=>this.view(t,owner))};}
 private register(opened:{tabId:string;page:Page},owner:BrowserOwner):Tab{
  const tab:Tab={...opened,owner,refreshGeneration:0,mode:'local',viewId:randomUUID(),requireView:false,leaseId:randomUUID(),documentId:randomUUID(),title:'新标签',loading:false,ready:Promise.resolve(),seq:0,waiters:new Set(),receipts:new Map()};this.tabs.set(tab.tabId,tab);
  const refresh=()=>{const work=this.refresh(tab),generation=tab.refreshGeneration;tab.ready=work.catch(()=>{if(generation!==tab.refreshGeneration||this.closed||tab.page.isClosed())return;tab.error='网页暂时无法映射，请刷新或打开其他网址。';tab.loading=false;this.wake(tab);});};
  tab.page.on('load',()=>{tab.loading=false;this.wake(tab);});tab.page.on('domcontentloaded',()=>{tab.loading=false;this.wake(tab);});tab.page.on('framenavigated',frame=>{if(frame===tab.page.mainFrame())refresh();});tab.page.once('close',()=>{this.tabs.delete(tab.tabId);void tab.capture?.dispose();void this.stopRender(tab);this.wake(tab);});refresh();return tab;
 }
 private async refresh(tab:Tab){
  const generation=++tab.refreshGeneration,latest=()=>generation===tab.refreshGeneration&&!this.closed&&!tab.page.isClosed();
  if(tab.mode==='full'){const previous=tab.capture;tab.documentId=randomUUID();tab.viewId=randomUUID();tab.frozen=undefined;tab.loading=false;tab.error=undefined;tab.capture=undefined;await this.stopRender(tab);await previous?.dispose();if(latest())this.wake(tab);return;}
  const candidate=randomUUID(),resources=new ChromeResources(tab.page,candidate),existing=tab.capture;
  if(existing&&await existing.current()){resources.clear(candidate);if(latest()){tab.loading=false;this.wake(tab);}return;}
  if(!latest()){resources.clear(candidate);return;}
  const previous=tab.capture;tab.documentId=candidate;tab.capture=undefined;tab.frozen=undefined;tab.loading=true;tab.error=undefined;this.wake(tab);await previous?.dispose();
  if(!latest()){resources.clear(candidate);return;}
  try{await tab.page.waitForFunction(()=>!!document.body,{},{timeout:20000,polling:25});if(!latest()||tab.documentId!==candidate){resources.clear(candidate);return;}
   const capture=await ChromeCapture.attach(tab.page,{documentId:candidate,resources,progressive:true,onError:()=>{if(this.closed||tab.page.isClosed()||tab.documentId!==candidate)return;tab.error='页面超出当前支持范围';tab.loading=false;this.wake(tab);},onChange:d=>{if(this.closed||tab.page.isClosed()||tab.documentId!==d.documentId)return;for(const op of d.ops)if(op.kind==='meta')tab.title=op.title;this.wake(tab);}});
   if(!latest()||tab.documentId!==candidate){await capture.dispose();return;}
   tab.capture=capture;tab.title=capture.title||'新标签';tab.loading=tab.loading&&capture.initialLoading;this.wake(tab);if(!this.closed)void this.save().catch(()=>{});
  }catch(e){resources.clear(candidate);if(latest())throw e;}
 }
 async open(owner:BrowserOwner,input:{requestId:string;url?:string;viewport?:{width:number;height:number}},guard:Guard=()=>{}):Promise<ChromeTabView>{
  guard();await this.restore();guard();if(this.closed)throw browserError('Chrome 服务已关闭。',410);const key=this.digest([owner,input.requestId]),digest=this.digest(input),existing=this.opens.get(key);if(existing){if(existing.digest!==digest)throw browserError('请求编号已被使用。',409);const view=await existing.promise;guard();const tab=this.owned(owner,{tabId:view.tabId},guard);return this.view(tab,owner);}if(this.opens.size>=4096)throw browserError('请求次数过多，请重启浏览器连接。',429);
  const promise=(async()=>{if(input.url)await this.options.host.validateNavigation(input.url);guard();const opened=await this.options.host.createTab('human');try{guard();if(input.viewport){await opened.page.setViewportSize(input.viewport);guard();}const tab=this.register(opened,owner);await tab.ready;if(input.url){await this.options.host.withTab(tab.tabId,async page=>{guard();await page.goto(input.url!,{waitUntil:'commit'});});await tab.ready;}guard();return this.view(tab,owner);}catch(e){await this.options.host.closeTab(opened.tabId);throw e;}})();this.opens.set(key,{digest,promise});return promise;
 }
 async takeover(owner:BrowserOwner,input:{tabId:string;requestId:string},guard:Guard=()=>{}):Promise<ChromeTabView>{guard();const tab=this.tabs.get(input.tabId);if(!tab||tab.page.isClosed())throw browserError('Chrome 标签已关闭。',410);const key=this.digest([owner,input.requestId]),old=this.taken.get(key);if(old){if(old.tabId!==tab.tabId||old.leaseId!==tab.leaseId||!same(owner,tab.owner))throw browserError('接管请求已失效。',409);return this.view(tab,owner);}if(this.taken.size>=4096)throw browserError('接管次数过多。',429);tab.owner=owner;tab.leaseId=randomUUID();tab.seq=0;tab.mode='local';tab.requireView=false;tab.viewId=randomUUID();await this.stopRender(tab);if(!tab.capture)await this.refresh(tab);tab.frozen=undefined;this.taken.set(key,{tabId:tab.tabId,leaseId:tab.leaseId});this.wake(tab);return this.view(tab,owner);}
 async closeTab(owner:BrowserOwner,input:{tabId:string;requestId:string},guard:Guard=()=>{}){const tab=this.owned(owner,input,guard);await this.options.host.withTab(tab.tabId,async()=>{this.owned(owner,input,guard);await this.options.host.closeTab(tab.tabId);await this.save();});}
 async commandBatch(owner:BrowserOwner,input:ChromeCommandBatch,guard:Guard=()=>{}):Promise<ChromeCommandBatchResult>{
  chromeCommandBatchSchema.parse(input);const receipts:ChromeReceipt[]=[];
  // Preserve every event and its existing domain receipt. Stop on an uncertain
  // action; later clicks/submits must never run after an unknown predecessor.
  for(const command of input.commands){const receipt=await this.command(owner,command,guard);receipts.push(receipt);if(receipt.phase!=='dispatched')break;}
  return {receipts};
 }
 async command(owner:BrowserOwner,input:ChromeCommand,guard:Guard=()=>{}):Promise<ChromeReceipt>{
  chromeCommandSchema.parse(input);const tab=this.owned(owner,input,guard);this.checkView(tab,input.viewId);const key=this.digest([owner,input.requestId]),digest=this.digest(input),existing=tab.receipts.get(key);
  if(existing){if(existing.digest!==digest)throw browserError('同一请求编号内容不同。',409);const result=await existing.promise;this.owned(owner,input,guard);return result;}
  if(tab.receipts.size>=4096)throw browserError('操作过多，请重新打开标签。',429);
  let resolveReceipt!:(receipt:ChromeReceipt)=>void,rejectReceipt!:(error:unknown)=>void;
  const promise=new Promise<ChromeReceipt>((resolve,reject)=>{resolveReceipt=resolve;rejectReceipt=reject;});
  const work=this.options.host.withTab(tab.tabId,async page=>{
   await tab.ready;this.owned(owner,input,guard);this.checkView(tab,input.viewId);if(input.seq<=tab.seq)throw browserError('操作顺序已失效。',409);tab.seq=input.seq;
   const action=input.action;if(action.kind!=='viewport')tab.restored=false;let dispatched=false;
   try{
    if(action.kind==='navigate'){await this.options.host.validateNavigation(action.url);this.owned(owner,input,guard);dispatched=true;tab.loading=true;await page.goto(action.url,{waitUntil:'commit'});await tab.ready;}
    else if(['back','forward','reload'].includes(action.kind)){this.owned(owner,input,guard);dispatched=true;tab.loading=true;if(action.kind==='back')await page.goBack({waitUntil:'commit'});else if(action.kind==='forward')await page.goForward({waitUntil:'commit'});else await page.reload({waitUntil:'commit'});await tab.ready;tab.loading=await page.evaluate(()=>document.readyState!=='complete').catch(()=>false);}
    else if(action.kind==='viewport'){this.owned(owner,input,guard);dispatched=true;await page.setViewportSize({width:action.width,height:action.height});}
    else{const capture=tab.capture;if(!capture||!await capture.current())throw browserError('网页尚未准备好。',409);this.owned(owner,input,guard);dispatched=true;await capture.apply(action,()=>{this.owned(owner,input,guard);});this.owned(owner,{tabId:input.tabId,leaseId:input.leaseId},guard);
     const confirm=async()=>{this.owned(owner,input,guard);if(await capture.current())await capture.mark(input.leaseId,input.seq).catch(async e=>{if(await capture.current())throw e;});};
     // Return native dispatch promptly, but keep this queue slot until its
     // collection confirmation finishes. A write queued during apply must also
     // stay behind this confirmation, so appliedSeq cannot move backwards.
     if(['click','key','submit'].includes(action.kind)){guard();resolveReceipt({requestId:input.requestId,phase:'dispatched',leaseId:input.leaseId,seq:input.seq});}
     await confirm();}
    guard();return {requestId:input.requestId,phase:'dispatched' as const,leaseId:input.leaseId,seq:input.seq};
   }catch(e){tab.loading=false;if(!dispatched||(e as any)?.status)throw e;tab.error='操作结果待核对；不会自动重发。';return {requestId:input.requestId,phase:'unknown' as const,leaseId:input.leaseId,seq:input.seq};}
  });void work.then(resolveReceipt,rejectReceipt);tab.receipts.set(key,{digest,promise});return promise;
 }
 async snapshot(owner:BrowserOwner,input:Scope&{format?:'compact-v1';snapshotId?:string;cursor?:number},guard:Guard=()=>{}):Promise<ChromeSnapshotPage>{
  const tab=this.owned(owner,input,guard);await tab.ready;this.owned(owner,input,guard);if(!tab.capture)throw browserError(tab.error??'页面尚未准备好。',422);
  if(!input.snapshotId){const value=await tab.capture.snapshotState({progressive:input.format==='compact-v1'});this.owned(owner,input,guard);const bytes=Buffer.from(JSON.stringify(input.format?packChromeWire(value):value)),data:string[]=[];for(let n=0;n<bytes.length;n+=129*1024)data.push(bytes.subarray(n,n+129*1024).toString('base64'));tab.frozen={format:input.format,id:randomUUID(),documentId:input.documentId,leaseId:input.leaseId,at:Date.now(),revision:value.revision,data};}
  const frozen=tab.frozen,cursor=input.cursor??0;if(!frozen||frozen.format!==input.format||frozen.documentId!==input.documentId||frozen.leaseId!==input.leaseId||input.snapshotId&&frozen.id!==input.snapshotId||Date.now()-frozen.at>60000||!frozen.data[cursor])throw browserError('页面结构读取已失效，请重新读取。',409);
  return {...(frozen.format?{format:frozen.format}:{}),snapshotId:frozen.id,documentId:frozen.documentId,revision:frozen.revision,pageCount:frozen.data.length,data:frozen.data[cursor],...(cursor+1<frozen.data.length?{cursor:cursor+1}:{})};
 }
 async updates(owner:BrowserOwner,input:Scope&{format?:'compact-v1';afterRevision:number;waitMs:number},signal:AbortSignal,guard:Guard=()=>{}):Promise<ChromeUpdatePage|undefined>{
  const check=()=>{signal.throwIfAborted();return this.owned(owner,input,guard);},tab=check();await tab.ready;check();if(tab.popupPending){tab.popupPending=false;return;}
  const read=():ChromeUpdatePage|undefined=>{check();const capture=tab.capture;if(!capture)throw browserError(tab.error??'页面尚未准备好。',422);if(capture.error)throw browserError(capture.error,422);const changes=capture.changes(input.afterRevision);if(input.afterRevision>capture.revision||input.afterRevision<capture.revision&&changes[0]?.revision!==input.afterRevision+1)return {resync:true};if(!changes.length)return;const selected=[];let size=0;for(const d of changes){const n=Buffer.byteLength(JSON.stringify(input.format?packChromeWire(d):d));if(n>CHROME_LIMITS.pageBytes-1024)return {resync:true};if(size+n>CHROME_LIMITS.pageBytes-1024)break;selected.push(d);size+=n;}return {documentId:tab.documentId,fromRevision:input.afterRevision,toRevision:selected.at(-1)!.revision,changes:input.format?[]:selected,...(input.format?{packed:packChromeWire(selected)}:{}),more:selected.length<changes.length};};
  const result=read();if(result||input.waitMs===0)return result;
  await new Promise<void>((resolve,reject)=>{let timer:ReturnType<typeof setTimeout>;const done=()=>{clearTimeout(timer);tab.waiters.delete(done);signal.removeEventListener('abort',abort);resolve();},abort=()=>{clearTimeout(timer);tab.waiters.delete(done);signal.removeEventListener('abort',abort);reject(signal.reason);};tab.waiters.add(done);signal.addEventListener('abort',abort,{once:true});timer=setTimeout(done,Math.min(input.waitMs,20000));if(signal.aborted)abort();});check();if(tab.popupPending){tab.popupPending=false;return;}return read();
 }
 async resource(owner:BrowserOwner,input:Scope&{id:string;offset:number},guard:Guard=()=>{}){const tab=this.owned(owner,input,guard);await tab.ready;this.owned(owner,input,guard);const r=tab.capture?.resources.get(input.documentId,input.id);if(!r)throw browserError('网页资源已失效或不支持。',404);if(input.offset% (192*1024)!==0||input.offset>=r.bytes.length)throw browserError('资源位置无效。');const end=Math.min(r.bytes.length,input.offset+192*1024);return {id:input.id,mime:r.mime,size:r.bytes.length,offset:input.offset,data:Buffer.from(r.bytes.subarray(input.offset,end)).toString('base64'),...(end<r.bytes.length?{nextOffset:end}:{})};}
 async close(){if(this.closed)return;if(!this.restoring&&!this.tabs.size){this.closed=true;this.options.host.onPopup=undefined;return;}await this.restoring;await this.save();this.closed=true;this.options.host.onPopup=undefined;for(const tab of [...this.tabs.values()]){this.wake(tab);await this.stopRender(tab);await tab.capture?.dispose();await this.options.host.closeTab(tab.tabId);}this.tabs.clear();this.opens.clear();this.taken.clear();this.viewReceipts.clear();}
}
