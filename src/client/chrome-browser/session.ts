import {readTabDocument} from './read-document';
import {ChromeDocument} from '../../shared/chrome-document';
import {readBrowserStream,type BrowserStreamMetrics} from './live-stream';
import type {BrowserStreamData} from '../../shared/browser-stream';
import {browserAssetDigest} from './asset-cache';
import {dailyChromeBytes} from '../../shared/daily-chrome-wire';
import type {DailyMediaChannel} from './media';
import {readDailyNetwork} from './network-stream';
import type {DailyPreviewPage} from '../../shared/daily-chrome-preview';
import {unpackChromeWire} from '../../shared/chrome-wire';
import type {ChromeViewState} from '../../shared/chrome-render';
import {apiGet,apiPost,errorText,ApiTransportError,captureAccessCheck} from '../api';
import type {ChromeAction,ChromeCommand,ChromeCommandBatchResult,ChromeDelta,ChromeSnapshot,ChromeTabView,ChromeUpdatePage,ChromeReceipt} from '../../shared/chrome-browser';
import {CHROME_LIMITS} from '../../shared/chrome-browser';
import {documentReadCache} from '../document-read-cache';
import {readChromeBlocks,createChromeResourceReader} from './parallel-read';
import {RESIDENT_TABS,residentTabCost,chromeDeltaBytes,type ResidentChromeTab} from './resident-tabs';
interface State {homepage:boolean;managing:boolean;managementError:string;closingTabs:string[];errorStatus?:number;selectedSource?:'default'|'standalone';availableSources:Array<{source:'default'|'standalone';label:string}>;sourceLabel:string;metrics?:BrowserStreamMetrics;pdf?:{documentId:string;id:string;size:number;loaded:number;blob?:Blob};setupMessage:string;mediaSupported:boolean;defaultSearch:boolean;networkSupported:boolean;localScroll:boolean;residentViews:ResidentChromeTab[];surfaceKey:string|null;mode:'local';viewSupported:boolean;tabs:ChromeTabView[];selected:string|null;snapshot:ChromeSnapshot|null;deltas:ChromeDelta[];status:'loading'|'ready'|'syncing'|'offline'|'unavailable'|'reconnecting';error:string;busy:boolean;pending:number}
interface CommandQueue {items:ChromeCommand[];running:boolean}
interface Replica {snapshot:ChromeSnapshot;deltas:ChromeDelta[];revision:number;lastSeq:number;viewport:string;version?:number}
const prefix='/api/browser/chrome/';
export function createChromeSession(deps:{websiteApp?:boolean;windowId?:string;get?:typeof apiGet;post?:typeof apiPost;getViewport?:()=>{width:number;height:number}|undefined;stream?:typeof readBrowserStream;preferDocumentSnapshots?:boolean;interaction?:boolean;startOnHomepage?:boolean}={}){
 const get=deps.get??apiGet,post=deps.post??apiPost,listeners=new Set<()=>void>(),readResource=createChromeResourceReader();
 const mediaSequences=new Map<string,number>();
 // A homepage is a navigation choice, never a fallback for a missing remote tab.
 let state:State={homepage:deps.startOnHomepage===true,managing:false,managementError:'',closingTabs:[],availableSources:[],sourceLabel:'云舱浏览器',setupMessage:'',mediaSupported:false,defaultSearch:false,networkSupported:false,localScroll:false,residentViews:[],surfaceKey:null,mode:'local',viewSupported:false,tabs:[],selected:null,snapshot:null,deltas:[],status:'loading',error:'',busy:false,pending:0},visible=false,disposed=false,epoch=0,seq=0,controller=new AbortController(),writeController=new AbortController(),queue:CommandQueue={items:[],running:false},batchSize=1;
 const authorized=captureAccessCheck();
 const knownTabs=new Set<string>();let pendingPopup:ChromeTabView|undefined,manualSelecting=false,selectionIntent=0,localDrafts=0,following=false,retryScheduled=false;let capabilitiesKnown=false,compactProtocol=false,openViewport=false,streamProtocol=false,streamVersion:number|undefined,receivedRevision=0,replicaDeltas:ChromeDelta[]=[],replicaComplete=true,appliedViewport='';
 let openingSize:{id:string;size:ReturnType<typeof requestedViewport>}|undefined;
 const requestedViewport=()=>{const size=deps.getViewport?.();return size?{width:Math.max(240,Math.min(4096,Math.round(size.width))),height:Math.max(240,Math.min(4096,Math.round(size.height)))}:undefined;};
 const feedListeners=new Set<(page:DailyPreviewPage)=>void>();let feed:DailyPreviewPage[]=[],feedBytes=0,feedCursor=0,replayMiss=false,pdfBytes:Uint8Array|undefined;
 function resetFeed(){feed=[];feedBytes=0;feedCursor=0;replayMiss=false;feedListeners.clear();pdfBytes=undefined;}
 // Mail can mount after the account check and remount on recovery. Keep
 // only this document's bounded, in-memory stream. On overflow, new
 // subscribers read resources from the current host lease instead.
 function deliverNetwork(page:DailyPreviewPage){
  const replay=deps.websiteApp&&state.networkSupported;
  if(!replayMiss&&(replay||!feedListeners.size)){
   const bytes=JSON.stringify(page).length*2;
   if(feedBytes+bytes>16*1024*1024){
    if(!replay)throw Error('网页接收队列超过限制。');
    replayMiss=true;feed=[];feedBytes=0;
   }else{feed.push(page);feedBytes+=bytes;}
  }
  for(const fn of feedListeners)fn(page);
 }
 const saves=new Map<string,Promise<void>>();
 // One owner and one eviction budget for both mounted DOMs and immediate previews.
 const residents=new Map<string,ResidentChromeTab&{value?:Replica;at:number;bytes:number}>();let residentTimer:ReturnType<typeof setTimeout>|undefined;
 function pinned(key:string){return key===state.surfaceKey&&(visible&&state.mode==='local'||localDrafts>0||state.pending>0);}
 function pruneResidents(){
  const now=Date.now();for(const [key,item]of residents)if(!state.tabs.some(t=>t.leaseId&&replicaKey(t)===key)||!pinned(key)&&now-item.at>=RESIDENT_TABS.idleMs)residents.delete(key);
  let total=[...residents.values()].reduce((sum,item)=>sum+item.bytes,0);
  for(const [key,item]of [...residents].sort((a,b)=>a[1].at-b[1].at)){if(residents.size<=RESIDENT_TABS.count&&total<=RESIDENT_TABS.bytes)break;if(key===state.surfaceKey)continue;residents.delete(key);total-=item.bytes;}
  if(state.surfaceKey&&!residents.has(state.surfaceKey)){state={...state,snapshot:null,deltas:[],surfaceKey:null};replicaDeltas=[];checkpoint=undefined;}
  clearTimeout(residentTimer);residentTimer=undefined;
  const expiry=Math.min(...[...residents].filter(([key])=>!pinned(key)).map(([,item])=>item.at+RESIDENT_TABS.idleMs));
  if(Number.isFinite(expiry)&&!disposed)residentTimer=setTimeout(()=>{pruneResidents();publishResidents();notify();},Math.max(1,expiry-now));
 }
 function publishResidents(){state={...state,residentViews:[...residents.values()]};}
 function syncResidents(){
  const current=tab(),key=state.surfaceKey;
  if(state.mode==='local'&&state.snapshot&&current?.leaseId&&key===replicaKey(current)){
   const old=residents.get(key),value=replicaComplete&&!state.pending&&!localDrafts&&state.status==='ready'&&current.view&&(state.viewSupported||state.networkSupported)?{snapshot:state.snapshot,deltas:replicaDeltas,revision:receivedRevision,version:streamVersion,lastSeq:current.view.lastSeq,viewport:viewportKey()}:undefined;
   // Live patches remain independent of the optional, bounded replica history.
   // Updating an existing Map entry must preserve DOM order: moving iframes reloads them.
   residents.set(key,{key,tabId:current.tabId,snapshot:state.snapshot,deltas:deps.websiteApp&&replicaComplete?replicaDeltas:state.deltas,at:visible?Date.now():old?.at??Date.now(),bytes:residentTabCost(state.snapshot,replicaComplete?replicaDeltas:state.deltas),value:value??(replicaComplete&&!state.pending&&!localDrafts?old?.value:undefined)});
  }
  pruneResidents();publishResidents();
 }
 function resident(current:ChromeTabView){authorized();pruneResidents();const item=residents.get(replicaKey(current));if(item?.value&&item.value.lastSeq===current.view?.lastSeq&&item.value.viewport===viewportKey()){item.at=Date.now();return item.value;}}
 const viewportStamp=(current:ChromeTabView,action:{width:number;height:number})=>[current.tabId,current.documentId,current.leaseId,current.view?.viewId,action.width,action.height].join(':');
 const replicaKey=(current:ChromeTabView)=>prefix+'replica/'+[current.tabId,current.documentId,current.leaseId,current.view?.viewId].join('/');
 const viewportKey=()=>{const size=deps.getViewport?.();return size?Math.round(size.width)+':'+Math.round(size.height):'';};
 function saveReplica(){if(deps.websiteApp)return;try{authorized();}catch{return;}const current=tab();if(!replicaComplete||state.mode!=='local'||state.status!=='ready'||state.pending||localDrafts||!state.snapshot||!current?.leaseId||state.surfaceKey!==replicaKey(current)||!current.view||!(state.viewSupported||state.networkSupported))return;const key=replicaKey(current),value:Replica={snapshot:state.snapshot,deltas:replicaDeltas,revision:receivedRevision,version:streamVersion,lastSeq:current.view.lastSeq,viewport:viewportKey()};const saved=documentReadCache.remember(key,value).catch(()=>{});saves.set(key,saved);void saved.finally(()=>{if(saves.get(key)===saved)saves.delete(key);});}
 async function cachedReplica(current:ChromeTabView){if(!current.leaseId||!current.view||!(state.viewSupported||state.networkSupported))return;try{const warm=resident(current);if(warm)return warm;}catch{return;}if(deps.websiteApp)return;const key=replicaKey(current);await saves.get(key);try{authorized();const cached=await documentReadCache.read<Replica>(key);authorized();if(cached?.snapshot.documentId===current.documentId&&cached.lastSeq===current.view.lastSeq&&Array.isArray(cached.deltas)&&cached.viewport===viewportKey())return cached;}catch{/* Optional cache failure must not block a live read. */}}
 let checkpoint:{tabId:string;documentId:string;leaseId?:string;viewId?:string;revision:number;version?:number}|undefined;
 const notify=()=>{for(const f of listeners)f();retryPopup();};
 const update=(patch:Partial<State>)=>{if(patch.selected!==undefined&&patch.selected!==state.selected||patch.mode&&patch.mode!==state.mode){const old=state.surfaceKey&&residents.get(state.surfaceKey);if(old)old.at=Date.now();}state={...state,...patch,...(patch.snapshot===null?{surfaceKey:null}:{})};syncResidents();notify();};
 const tab=()=>state.tabs.find(t=>t.tabId===state.selected);
 const valid=(ticket:number)=>!disposed&&visible&&ticket===epoch&&!controller.signal.aborted;
 const cancel=(actions=true)=>{resetFeed();streamVersion=undefined;epoch++;controller.abort();controller=new AbortController();queue={items:[],running:false};if(actions){writeController.abort();writeController=new AbortController();}};
 const fail=(e:unknown)=>{if(disposed)return;cancel();update({error:errorText(e)||'暂时无法连接主机浏览器。',errorStatus:(e as any)?.status,status:(e as any)?.status===503||(e as any)?.status===404?'unavailable':'offline',busy:false,pending:0});};
 async function status(followPopups=true){const ticket=epoch,next=await get<{available:boolean;setupRequired?:boolean;setupMessage?:string;tabs:ChromeTabView[];commandBatchSize?:number;compactProtocol?:number;renderProtocol?:number;sourceViewProtocol?:number;renderPointerCancel?:boolean;renderGesture?:boolean;openViewport?:boolean;networkProtocol?:number;mediaProtocol?:number;defaultSearch?:boolean;localScroll?:boolean;streamProtocol?:number;source?:string;selectedSource?:'default'|'standalone';availableSources?:Array<{source:'default'|'standalone';label:string}>}>(prefix+'status',controller.signal,10000);if(!next?.available||!Array.isArray(next.tabs))throw Error('当前主机未提供 Chrome 浏览器。');if(valid(ticket)){
  if(deps.interaction)next.tabs=next.tabs.filter(tab=>tab.interaction);
  capabilitiesKnown=true;streamProtocol=next.streamProtocol===1&&!deps.preferDocumentSnapshots;compactProtocol=next.compactProtocol===1;openViewport=next.openViewport===true;batchSize=Number.isSafeInteger(next.commandBatchSize)&&next.commandBatchSize!>1?Math.min(next.commandBatchSize!,CHROME_LIMITS.commandBatchSize):1;
  const popup=next.tabs.findLast(t=>!knownTabs.has(t.tabId)&&t.leaseId&&t.openerTabId===state.selected);for(const t of next.tabs){knownTabs.add(t.tabId);mediaSequences.set(t.tabId,Math.max(mediaSequences.get(t.tabId)??0,t.mediaSeq??0));}if(popup)pendingPopup=popup;
  const current=next.tabs.find(t=>t.tabId===state.selected);if(current?.view)seq=Math.max(seq,current.view.lastSeq);update({tabs:next.tabs,selectedSource:next.selectedSource,availableSources:next.availableSources??[],sourceLabel:deps.interaction?'主机网页交互':next.source==='standalone-chromium'?'云舱浏览器':'Chrome 云插件',setupMessage:next.setupRequired?next.setupMessage||'请先在主机连接日常 Chrome 扩展。':'',mediaSupported:next.mediaProtocol===2,defaultSearch:next.defaultSearch===true,networkSupported:next.networkProtocol===1,localScroll:next.localScroll===true,viewSupported:next.sourceViewProtocol===1||next.renderProtocol===1});
  if(followPopups)await followPopup();
 }return next.tabs;}
 function retryPopup(){if(!pendingPopup||retryScheduled)return;retryScheduled=true;queueMicrotask(()=>{retryScheduled=false;void followPopup();});}
 async function followPopup(){
  if(!pendingPopup||disposed||!visible||manualSelecting||following||state.busy||state.status!=='ready'||state.pending||localDrafts)return;
  const child=state.tabs.find(t=>t.tabId===pendingPopup!.tabId&&t.openerTabId===state.selected&&t.leaseId);pendingPopup=undefined;if(!child)return;
  following=true;try{await load(child,false);}finally{following=false;retryPopup();}
 }
 async function readSnapshot(ticket:number,current:ChromeTabView){
  const check=()=>{if(!valid(ticket)||controller.signal.aborted)throw new DOMException('Document changed','AbortError');};
  const snapshot=await readTabDocument(current,compactProtocol,post,controller.signal,check);
  const revision=snapshot.revision;receivedRevision=revision;replicaDeltas=[];replicaComplete=true;update({snapshot,surfaceKey:replicaKey(current),deltas:[],status:state.pending?'syncing':'ready',error:'',busy:false});return revision;
 }
 const waitToRead=(ms:number)=>new Promise<void>(resolve=>{const signal=controller.signal,done=()=>{clearTimeout(timer);signal.removeEventListener('abort',done);resolve();},timer=setTimeout(done,ms);if(signal.aborted)done();else signal.addEventListener('abort',done,{once:true});});
 const transientRead=(e:unknown)=>e instanceof ApiTransportError&&['NETWORK','TIMEOUT'].includes(e.code)||[408,429,500,502,503,504].includes((e as any)?.status);
 function blank(current:ChromeTabView):ChromeSnapshot{return {documentId:current.documentId,revision:0,url:current.url,title:current.title,projection:{localScroll:true,canonical:false},nodes:[{id:1,tag:'body',children:[]}]};}
 function streamedTabs(tabs:ChromeTabView[]){if(deps.interaction)tabs=tabs.filter(tab=>tab.interaction);const popup=tabs.findLast(t=>!knownTabs.has(t.tabId)&&t.leaseId&&t.openerTabId===state.selected);for(const t of tabs){knownTabs.add(t.tabId);mediaSequences.set(t.tabId,Math.max(mediaSequences.get(t.tabId)??0,t.mediaSeq??0));}if(popup)pendingPopup=popup;const current=tabs.find(t=>t.tabId===state.selected);if(current?.view)seq=Math.max(seq,current.view.lastSeq);update({tabs});}
 // A website must remain readable for the account check even after a
 // long session. Fold a full history into the same document, never replay
 // input to the host or discard the only verifiable copy of its changes.
 function retainChanges(deltas:ChromeDelta[],retained:ChromeDelta[]){
  if(replicaComplete&&chromeDeltaBytes(retained)<=CHROME_LIMITS.historyBytes)replicaDeltas=retained;
  else if(deps.websiteApp&&replicaComplete&&state.snapshot){
   const model=new ChromeDocument(state.snapshot);
   for(const delta of retained)model.apply(delta);
   const snapshot=model.snapshot();
   replicaDeltas=[];
   return {snapshot,deltas:[]};
  }else{replicaComplete=false;replicaDeltas=[];}
  return {deltas};
 }
 function applyLive(ticket:number,data:BrowserStreamData){
  if(!valid(ticket)||state.mode!=='local')return;const current=tab();if(!current||data.scope.tabId!==current.tabId||data.scope.leaseId!==current.leaseId)return;const payload=data.payload;
  if(payload.kind==='navigation'){
   const next=payload.tabs.find(t=>t.tabId===current.tabId);if(!next||next.documentId!==data.scope.documentId)throw Error('网页导航范围无效。');
   queue={items:[],running:false};writeController.abort();writeController=new AbortController();localDrafts=0;resetFeed();streamVersion=undefined;receivedRevision=0;replicaDeltas=[];replicaComplete=false;
   streamedTabs(payload.tabs);update({snapshot:blank(next),surfaceKey:replicaKey(next),deltas:[],pdf:undefined,pending:0,busy:false,status:'loading',error:''});return;
  }
  if(data.scope.documentId!==current.documentId)return;
  if(payload.kind==='state'){streamedTabs(payload.tabs);return;}
  if(payload.kind==='snapshot'){
   const value=payload.snapshot;if(value.documentId!==current.documentId)throw Error('网页文档范围无效。');streamVersion=payload.version;receivedRevision=value.revision;replicaDeltas=[];replicaComplete=true;
   if(value.asset){const asset=value.asset;if(asset.size<1||asset.size>16777216)throw Error('PDF 大小超出支持范围。');if(state.pdf?.id!==asset.id||state.pdf.documentId!==value.documentId){pdfBytes=new Uint8Array(asset.size);update({pdf:{documentId:value.documentId,id:asset.id,size:asset.size,loaded:0}});}}
   else {pdfBytes=undefined;update({pdf:undefined});}
   update({snapshot:value,surfaceKey:replicaKey(current),deltas:[],busy:false,status:state.pending?'syncing':'ready',error:''});return;
  }
  if(payload.kind==='delta'){
   if(payload.version!==streamVersion)throw Error('网页结构版本无效。');let revision=receivedRevision;for(const change of payload.changes)if(change.documentId!==current.documentId||change.revision!==++revision)throw Error('网页变化顺序不匹配。');
   const deltas=[...state.deltas,...payload.changes],retained=[...replicaDeltas,...payload.changes];if(chromeDeltaBytes(deltas)>CHROME_LIMITS.historyBytes)throw Error('网页待绘制变化过多，请重新读取。');const changes=retainChanges(deltas,retained);receivedRevision=revision;
   update({...changes,status:state.pending?'syncing':'ready',busy:false});return;
  }
  if(payload.kind==='preview'){
   const event=payload.event,pdf=state.pdf;
   if(event.kind==='resource'&&event.mime==='application/pdf'&&pdf&&event.id===pdf.id&&pdfBytes){const bytes=dailyChromeBytes(event.data);if(event.size!==pdf.size||event.offset!==pdf.loaded||event.offset+bytes.length>pdfBytes.length)throw Error('PDF 数据顺序无效。');pdfBytes.set(bytes,event.offset);const loaded=event.offset+bytes.length;if(loaded===pdf.size){if(browserAssetDigest(pdfBytes)!==state.snapshot?.asset?.sha256)throw Error('PDF 内容校验失败。');const blob=new Blob([new Uint8Array(pdfBytes)],{type:'application/pdf'});pdfBytes=undefined;update({pdf:{...pdf,loaded,blob}});}else update({pdf:{...pdf,loaded}});return;}
   deliverNetwork({version:1,documentId:current.documentId,cursor:++feedCursor,events:[event],more:false});
  }
 }
 async function listenLive(ticket:number,current:ChromeTabView,revision:number){
  let attempts=0;while(valid(ticket))try{await (deps.stream??readBrowserStream)({tabId:current.tabId,documentId:current.documentId,leaseId:current.leaseId!},{afterRevision:revision,cursor:0,version:streamVersion},{onData:data=>applyLive(ticket,data),onMetrics:metrics=>{if(valid(ticket))update({metrics});}},controller.signal,undefined,deps.websiteApp?{cache:null}:undefined);return;}catch(error){if(!valid(ticket))return;if(transientRead(error)&&++attempts<=3){update({status:'reconnecting',error:''});await waitToRead(250*2**(attempts-1));current=tab()??current;
   // An unchanged host sends no deltas. Request its current tree on a
   // website reconnect so a fresh account check can finish even then.
   if(deps.websiteApp){streamVersion=undefined;revision=0;feed=[];feedBytes=0;replayMiss=false;}
   else revision=receivedRevision;
   continue;}fail(error);return;}
 }
 async function listen(ticket:number,current:ChromeTabView,revision:number){
  if(streamProtocol){await listenLive(ticket,current,revision);return;}
  let readFailures=0;const readSucceeded=()=>{if(readFailures){readFailures=0;update({status:state.pending?'syncing':'ready',error:''});}};
  while(valid(ticket)){
   try{const value=await post<ChromeUpdatePage|undefined>(prefix+'updates',{tabId:current.tabId,documentId:current.documentId,leaseId:current.leaseId,afterRevision:revision,waitMs:20000,...(compactProtocol?{format:'compact-v1' as const}:{})},25000,controller.signal);if(!valid(ticket))return;
    if(value&&'resync'in value){const next=await readSnapshot(ticket,current);if(next===undefined)return;revision=next;readSucceeded();continue;}
    if(value){if(value.packed){if(!compactProtocol||value.changes.length)throw Error('网页编码不匹配。');value.changes=unpackChromeWire<ChromeDelta[]>(value.packed);}if(value.documentId!==current.documentId||value.fromRevision!==revision||!Array.isArray(value.changes))throw Error('网页变化版本不匹配。');let expected=revision;for(const d of value.changes)if(d.documentId!==current.documentId||d.revision!==++expected)throw Error('网页变化顺序不匹配。');if(expected!==value.toRevision)throw Error('网页变化不完整。');const nextRevision=value.toRevision;
     const deltas=[...state.deltas,...value.changes],retained=[...replicaDeltas,...value.changes];if(chromeDeltaBytes(deltas)>CHROME_LIMITS.historyBytes){const next=await readSnapshot(ticket,current);if(next===undefined)return;revision=next;readSucceeded();continue;}const changes=retainChanges(deltas,retained);
     const meta=value.changes.flatMap(d=>d.ops).filter(op=>op.kind==='meta').at(-1);receivedRevision=nextRevision;update({...changes,...(meta&&meta.kind==='meta'?{tabs:state.tabs.map(t=>t.tabId===current.tabId?{...t,url:meta.url,title:meta.title}:t)}:{})});revision=nextRevision;
    }else{const tabs=await status();if(!valid(ticket))return;const next=tabs.find(t=>t.tabId===current.tabId);if(!next){update({selected:null,snapshot:null,deltas:[],status:'ready'});return;}if(next.documentId!==current.documentId||next.leaseId!==current.leaseId){await load(next,false,next.leaseId===current.leaseId);return;}}
    readSucceeded();
   }catch(e){if(!valid(ticket))return;if(transientRead(e)&&++readFailures<=3){update({status:'reconnecting',error:''});await waitToRead(500*2**(readFailures-1));continue;}if((e as any)?.status===410){try{const tabs=await status(false);if(!valid(ticket))return;cancel();residents.clear();const next=deps.startOnHomepage?undefined:tabs.find(t=>t.tabId!==current.tabId);update({selected:null,snapshot:null,deltas:[],pending:0,busy:false,status:'ready',error:''});if(next)await load(next,false);}catch(error){if(valid(ticket))fail(error);}return;}if((e as any)?.status===409){try{const tabs=await status();if(!valid(ticket))return;const next=tabs.find(t=>t.tabId===current.tabId);if(next?.leaseId){await load(next,false,next.leaseId===current.leaseId);return;}}catch(error){if(valid(ticket))fail(error);}return;}if((e as any)?.status===403){update({status:'ready',error:'这个标签已由另一台设备接管。',tabs:state.tabs.map(t=>t.tabId===current.tabId?{...t,leaseId:undefined}:t)});return;}fail(e);return;}
  }
 }
 async function load(current:ChromeTabView,claim:boolean,preserveWrites=false,allowCache=true){
  const preview=state.surfaceKey===replicaKey(current)&&current.leaseId?state.snapshot:null;saveReplica();cancel(!preserveWrites);const ticket=epoch;update({homepage:state.homepage&&current.url==='about:blank',selected:current.tabId,snapshot:preview,deltas:preview?state.deltas:[],pdf:undefined,busy:true,status:'loading',pending:0,error:''});
  try{if(claim){current=await post<ChromeTabView>(prefix+'tabs/takeover',{tabId:current.tabId,requestId:crypto.randomUUID()},10000,controller.signal);if(!valid(ticket))return;seq=0;update({tabs:state.tabs.map(t=>t.tabId===current.tabId?current:t)});}if(!current.leaseId){update({busy:false,status:'ready',error:current.interaction?current.interaction.controlled?'另一台设备正在操作此网页；请等待交还或由主机收回。':'网页在主机运行，点击接管后即可在本地操作。':'另一台设备正在控制此标签；可以选择接管。'});return;}
   if(!valid(ticket))return;if(current.view)seq=Math.max(seq,current.view.lastSeq);
   if(current.view?.mode==='full'){
    const size=deps.getViewport?.()??{width:390,height:640},view=await post<ChromeViewState>(prefix+'render/mode',{tabId:current.tabId,documentId:current.documentId,leaseId:current.leaseId,viewId:current.view.viewId,requestId:crypto.randomUUID(),mode:'local',width:Math.max(240,Math.min(1280,Math.round(size.width))),height:Math.max(240,Math.min(1920,Math.round(size.height)))},15000,writeController.signal);
    if(!valid(ticket))return;current={...current,documentId:view.documentId,leaseId:view.leaseId,view};seq=Math.max(seq,view.lastSeq);update({tabs:state.tabs.map(t=>t.tabId===current.tabId?current:t)});
   }
   const cached=allowCache?await cachedReplica(current):undefined;if(!valid(ticket))return;if(cached){streamVersion=cached.version;receivedRevision=cached.revision;replicaDeltas=cached.deltas;replicaComplete=true;update({snapshot:cached.snapshot,surfaceKey:replicaKey(current),deltas:cached.deltas,status:'ready',busy:false});void listen(ticket,current,cached.revision);return;}
   const viewport=state.localScroll?undefined:requestedViewport();if(viewport&&current.viewport?.width===viewport.width&&current.viewport?.height===viewport.height)appliedViewport=viewportStamp(current,viewport);else if(viewport){const requestId=crypto.randomUUID(),input:ChromeCommand={tabId:current.tabId,documentId:current.documentId,leaseId:current.leaseId!,...(state.viewSupported&&current.view?{viewId:current.view.viewId}:{}),requestId,seq:++seq,action:{kind:'viewport',width:Math.max(240,Math.min(4096,Math.round(viewport.width))),height:Math.max(240,Math.min(4096,Math.round(viewport.height)))}};const receipt=await post<ChromeReceipt>(prefix+'command',input,30000,writeController.signal);if(!valid(ticket))return;if(receipt.phase!=='dispatched'||receipt.requestId!==requestId||receipt.seq!==input.seq||receipt.leaseId!==input.leaseId)throw Error('页面尺寸调整结果待核对；不会自动重发。');appliedViewport=viewportStamp(current,input.action as {width:number;height:number});if(current.view){current={...current,view:{...current.view,lastSeq:input.seq}};update({tabs:state.tabs.map(t=>t.tabId===current.tabId?current:t)});}}
   if(state.networkSupported&&!state.snapshot){replicaComplete=false;update({surfaceKey:replicaKey(current),snapshot:{documentId:current.documentId,revision:0,url:current.url,title:current.title,projection:{localScroll:true,canonical:false},nodes:[{id:1,tag:'body',children:[]}]}});}
   if(streamProtocol){receivedRevision=0;replicaDeltas=[];void listen(ticket,current,0);return;}
   const revision=await readSnapshot(ticket,current);if(revision!==undefined&&valid(ticket))void listen(ticket,current,revision);
  }catch(e){if(valid(ticket))fail(e);}
 }
 // A host homepage represents an explicit new tab. Catalog updates must never
 // bind it to an unrelated existing page, including after a failed open.
 async function resume(allowCache=true){
  const ticket=epoch,saved=checkpoint;checkpoint=undefined;update({status:'loading',busy:true});try{if(!valid(ticket))return;const tabs=await status();if(!valid(ticket))return;const selected=tabs.find(t=>t.tabId===state.selected)??(deps.startOnHomepage?undefined:tabs[0]);if(allowCache&&selected&&saved&&state.snapshot?.documentId===selected.documentId&&saved.tabId===selected.tabId&&saved.documentId===selected.documentId&&saved.leaseId===selected.leaseId&&saved.viewId===selected.view?.viewId){streamVersion=saved.version;update({status:'ready',busy:false,error:''});void listen(ticket,selected,saved.revision);}else if(selected)await load(selected,!(state.viewSupported||state.networkSupported)&&!!selected.leaseId,false,allowCache);else update({status:'ready',busy:false,selected:null,snapshot:null,deltas:[]});}catch(e){if(valid(ticket))fail(e);}
 }
 const navigationBarrier=(action:ChromeAction)=>['navigate','search','back','forward','reload','drag','click','key','submit'].includes(action.kind);
 let observing:{queue:CommandQueue;work:Promise<void>}|undefined;
 function observeNavigation(pending:CommandQueue,ticket:number,current:ChromeCommand,fresh=false){
  if(!fresh&&observing?.queue===pending)return observing.work;
  const work=(async()=>{const tabs=await status();if(pending!==queue||!valid(ticket))return;const next=tabs.find(t=>t.tabId===current.tabId);if(!next){cancel();update({selected:null,snapshot:null,deltas:[],pending:0,status:'ready',busy:false});return;}if(next.documentId!==current.documentId||next.leaseId!==current.leaseId){await load(next,false,next.leaseId===current.leaseId);return;}})();
  const item={queue:pending,work};observing=item;const clear=()=>{if(observing===item)observing=undefined;};void work.then(clear,clear);return work;
 }
 async function reconcileOutcome(command:ChromeCommand){
  // An uncertain write is not a disconnected read stream. Drop its successors,
  // never repeat the write, and read the current source without claiming control
  // or issuing mode/viewport mutations. Same-document snapshots protect drafts.
  cancel();const ticket=epoch;update({pending:0,status:'reconnecting',busy:true,error:''});
  for(let attempt=0;attempt<3;attempt++)try{
   const tabs=await status(false);if(!valid(ticket))return;const next=tabs.find(t=>t.tabId===command.tabId);
   if(!next){update({selected:null,snapshot:null,deltas:[],status:'ready',busy:false});return;}
   if(!next.leaseId){update({status:'ready',busy:false,error:'网页控制权已变化，请核对当前控制设备。'});return;}
   if(next.leaseId!==command.leaseId||next.view?.mode==='full'){fail(Error('网页控制权或显示模式已变化，请重新读取页面。'));return;}
   if(state.surfaceKey!==replicaKey(next))update({snapshot:null,deltas:[]});
   const revision=await readSnapshot(ticket,next);if(!valid(ticket))return;
   const confirmed=state.snapshot?.appliedLeaseId===command.leaseId&&(state.snapshot.appliedSeq??0)>=command.seq;
   update({error:next.documentId!==command.documentId||confirmed?'':'已读取主机最新页面，请核对上次操作；未自动重发。'});
   void listen(ticket,next,revision);return;
  }catch(error){if(!valid(ticket))return;if((error as any)?.status===409&&attempt<2)continue;fail(error);return;}
 }
 async function flush(pending:CommandQueue,ticket:number,signal:AbortSignal){
  let current:ChromeCommand|undefined;
  try{while(pending===queue&&valid(ticket)&&pending.items.length){
   const commands:ChromeCommand[]=[];
   while(pending.items.length&&commands.length<batchSize){const next=pending.items[0],candidate=[...commands,next];if(commands.length&&new TextEncoder().encode(JSON.stringify({requestId:candidate[0].requestId,commands:candidate})).length>CHROME_LIMITS.commandBatchBytes)break;commands.push(pending.items.shift()!);if(navigationBarrier(next.action))break;}
   current=commands[0];const body=commands.length>1?{requestId:commands[0].requestId,commands}:commands[0],result=await post<ChromeReceipt|ChromeCommandBatchResult>(prefix+'command',body,30000,signal);
   if(pending!==queue||!valid(ticket))return;
   const receipts=commands.length>1?(result as ChromeCommandBatchResult)?.receipts:[result as ChromeReceipt];
   if(!Array.isArray(receipts)||!receipts.length||receipts.length>commands.length||receipts.some((receipt,index)=>!receipt||receipt.requestId!==commands[index].requestId||receipt.leaseId!==commands[index].leaseId||receipt.seq!==commands[index].seq||receipt.phase!=='dispatched'&&!(receipt.phase==='unknown'&&index===receipts.length-1))||receipts.length!==commands.length&&receipts.at(-1)?.phase!=='unknown')throw Error('操作结果待核对；不会自动重发。');
   if(receipts.at(-1)?.phase==='unknown'){await reconcileOutcome(commands[receipts.length-1]);return;}
   const sized=commands.filter(c=>c.action.kind==='viewport').at(-1);if(sized&&sized.action.kind==='viewport')appliedViewport=viewportStamp({tabId:sized.tabId,documentId:sized.documentId,leaseId:sized.leaseId,view:sized.viewId?{viewId:sized.viewId} as ChromeViewState:undefined} as ChromeTabView,sized.action);const remaining=Math.max(0,state.pending-commands.length);update({pending:remaining,status:remaining?'syncing':'ready',tabs:state.tabs.map(t=>t.tabId===commands[0].tabId&&t.view?{...t,view:{...t.view,lastSeq:commands.at(-1)!.seq}}:t)});
   // Only navigation-capable actions need an immediate tab check. Edits and
   // scrolling never wait for an extra status read; updates have their own loop.
   if(streamProtocol){update({busy:false});}
   else if(commands.some(command=>navigationBarrier(command.action))){
    const explicit=commands.some(command=>['navigate','search','back','forward','reload','submit'].includes(command.action.kind)),observation=observeNavigation(pending,ticket,commands[0],explicit);
    // A native control stays local while navigation is observed independently.
    // Explicit navigation still waits for the new document; writes remain ordered.
    if(explicit){await observation;if(pending===queue&&valid(ticket))update({busy:false});}
    else void observation.catch(error=>{if(pending===queue&&valid(ticket))fail(error);});
   }
  }}catch(e){if(pending===queue&&valid(ticket)){
   // Input/change handlers can navigate too. A partial batch then rejects its
   // remaining old-document actions; recover the new document without replay.
   if((e as any)?.status===409&&current){try{const tabs=await status();if(pending!==queue||!valid(ticket))return;const next=tabs.find(t=>t.tabId===current!.tabId);if(next&&(next.documentId!==current.documentId||next.leaseId!==current.leaseId)){await load(next,false,next.leaseId===current.leaseId);return;}}catch(error){if(pending===queue&&valid(ticket))fail(error);return;}}
   if(pending===queue&&valid(ticket))fail(e);
  }}finally{pending.running=false;}
 }
 function dispatch(action:ChromeAction){
  if(state.localScroll&&action.kind==='viewport')return;
  // Ordinary replica scrolling stays local. The marked host operation requires daily feedback.
  if(action.kind==='scroll'&&state.localScroll!==(action.mailList===true))return;
  const current=tab();if(!visible||disposed||state.busy||!current?.leaseId||!state.snapshot||state.status==='offline'||state.status==='unavailable')return;
  if(action.kind==='viewport'&&!state.pending&&appliedViewport===viewportStamp(current,action))return;
  if(state.pending>=128){update({error:'操作暂时积压，本地内容已保留；请等主机完成同步。'});return;}
  const input:ChromeCommand={tabId:current.tabId,documentId:current.documentId,leaseId:current.leaseId!,...(state.viewSupported&&current.view?{viewId:current.view.viewId}:{}),seq:++seq,requestId:crypto.randomUUID(),action},pending=queue,ticket=epoch,signal=writeController.signal;pending.items.push(input);update({pending:state.pending+1,status:'syncing',error:'',...(['navigate','search','back','forward','reload','submit'].includes(action.kind)?{homepage:false,busy:true}:{})});
  if(!pending.running){pending.running=true;queueMicrotask(()=>void flush(pending,ticket,signal));}return {leaseId:input.leaseId,seq:input.seq};
 }
 function settle():Promise<void>{
  const ticket=epoch,signal=controller.signal;
  return new Promise((resolve,reject)=>{const finish=(error?:Error)=>{clearTimeout(timer);listeners.delete(check);signal.removeEventListener('abort',aborted);error?reject(error):resolve();},aborted=()=>finish(Error('网页已变化，未确认操作不会自动重发。')),check=()=>{if(!valid(ticket))aborted();else if(!state.pending)finish();else if(state.status==='offline'||state.status==='unavailable')finish(Error(state.error||'连接不可用，未确认操作不会自动重发。'));},timer=setTimeout(()=>finish(Error('操作尚未确认，请等待同步后再切换。')),30000);listeners.add(check);signal.addEventListener('abort',aborted,{once:true});check();});
 }
 function readDocument({renderOnly=false}:{renderOnly?:boolean}={}){
  authorized();
  // A same-document click can be awaiting its receipt while the source sends
  // a new tree. Recheck the live website identity without treating the write
  // as complete or losing the current surface's styles, focus and drafts.
  const current=tab();
  const checking=renderOnly&&deps.websiteApp&&state.status==='syncing'&&state.pending>0&&!state.busy&&
   current?.leaseId&&state.surfaceKey===replicaKey(current)&&state.snapshot?.documentId===current.documentId;
  if(!state.snapshot||!replicaComplete||(state.status!=='ready'&&!checking))throw Error('网页尚未完整同步，请稍后读取');
  const model=new ChromeDocument(state.snapshot);
  for(const delta of replicaDeltas)if(delta.revision>state.snapshot.revision)model.apply(delta);
  return model.snapshot();
 }
 return {
  settle,async chooseSource(source:'default'|'standalone'){if(!visible||disposed)return;saveReplica();cancel();const ticket=epoch;residents.clear();capabilitiesKnown=false;update({selected:null,snapshot:null,deltas:[],pdf:undefined,tabs:[],pending:0,busy:true,error:''});try{await post(prefix+'source',{source,requestId:crypto.randomUUID()},10000,controller.signal);if(valid(ticket))await resume(false);}catch(error){if(valid(ticket))fail(error);}},getViewState:()=>tab()?.view,
  mediaChannel():DailyMediaChannel{const current=tab();if(!state.mediaSupported||!current?.leaseId)throw Error('此网页没有可用的视频通道。');const scope={tabId:current.tabId,documentId:current.documentId,leaseId:current.leaseId};return {read:async(command,signal)=>{authorized();return post(prefix+'media/read',{...scope,command},15000,signal);},write:async(command,requestId,signal)=>{authorized();const writeSeq=(mediaSequences.get(current.tabId)??0)+1;mediaSequences.set(current.tabId,writeSeq);return post(prefix+'media/write',{...scope,command,requestId,writeSeq},15000,signal);}};},
  streamNetwork(deliver:(page:DailyPreviewPage)=>void,cursor=0){if(streamProtocol&&!replayMiss){
   feedListeners.add(deliver);
   for(const page of feed)if(page.cursor>cursor)deliver(page);
   if(!deps.websiteApp||!state.networkSupported){feed=[];feedBytes=0;}
   return()=>{feedListeners.delete(deliver);};
  }
  const current=tab(),abort=new AbortController();if(visible&&state.networkSupported&&current?.leaseId&&state.snapshot?.documentId===current.documentId){const signal=AbortSignal.any([controller.signal,abort.signal]);void readDailyNetwork({tabId:current.tabId,documentId:current.documentId,leaseId:current.leaseId},post,deliver,signal,replayMiss?0:cursor).catch(error=>{if(!signal.aborted&&![409,410].includes((error as {status?:number}).status??0))update({error:errorText(error)});});}return()=>abort.abort();},
  readDocument,
  readText(options:{visibleOnly?:boolean}={}){
   const document=readDocument();
   const text:string[]=[];
   const visit=(nodes:ChromeSnapshot['nodes'])=>{for(const node of nodes){
    if(options.visibleOnly&&(node.attrs?.hidden!==undefined||node.attrs?.['aria-hidden']==='true'||node.style?.display==='none'||node.style?.visibility==='hidden'||node.style?.visibility==='collapse'))continue;
    if(node.text)text.push(node.text);if(node.children)visit(node.children);
   }};
   visit(document.nodes);const value=text.join('\n');return {text:value.slice(0,40000),truncated:value.length>40000};
  },
  subscribe:(f:()=>void)=>{listeners.add(f);return()=>{listeners.delete(f);};},getSnapshot:()=>state,dispatch,
  async open(url?:string,query?:string,requestId?:string,existingTabId?:string){if(!visible||disposed)return;const previousHomepage=state.homepage;cancel();update({homepage:deps.startOnHomepage===true&&!existingTabId&&(!url||url==='about:blank')&&!query,busy:true,error:''});const ticket=epoch;try{if(!capabilitiesKnown||existingTabId){await status(false);if(!valid(ticket))return;}const existing=existingTabId&&state.tabs.find(tab=>tab.tabId===existingTabId);if(existing){await load(existing,deps.interaction===true||!!existing.leaseId);return;}if(deps.websiteApp&&requestId&&openingSize?.id!==requestId)openingSize={id:requestId,size:requestedViewport()};
   const viewport=openViewport?(requestId?(deps.websiteApp?openingSize?.size:undefined):requestedViewport()):undefined,opened=await post<ChromeTabView>(prefix+(deps.interaction?'interactions/open':'tabs/open'),{...(deps.interaction&&deps.windowId?{windowId:deps.windowId}:{}),requestId:existingTabId?crypto.randomUUID():requestId??crypto.randomUUID(),...(url?{url}:{}),...(query&&state.defaultSearch?{query}:{}),...(viewport?{viewport}:{})},30000,controller.signal);if(!valid(ticket))return;update({tabs:[...state.tabs.filter(t=>t.tabId!==opened.tabId),opened]});seq=0;await load(opened,deps.interaction===true);}catch(e){if(valid(ticket)){if(previousHomepage&&!state.selected)update({homepage:true});fail(e);}}},
  async selectTab(id:string){if(id===state.selected&&!state.busy&&state.status==='ready')return;const current=state.tabs.find(t=>t.tabId===id);if(!current||!visible)return;
   const intent=++selectionIntent;manualSelecting=true;pendingPopup=undefined;saveReplica();cancel();const ticket=epoch;let warm:Replica|undefined;try{if(current.leaseId)warm=resident(current);}catch{/* Authorization is rechecked by the live read. */}
   if(warm){streamVersion=warm.version;receivedRevision=warm.revision;replicaDeltas=warm.deltas;replicaComplete=true;}
   update({selected:id,snapshot:warm?.snapshot??null,surfaceKey:warm?replicaKey(current):null,deltas:warm?.deltas??[],status:'loading',busy:true,pending:0,error:''});
   try{const fresh=state.viewSupported&&!streamProtocol?(await status(false)).find(t=>t.tabId===id):current;if(intent!==selectionIntent||!valid(ticket))return;pendingPopup=undefined;if(fresh)update({homepage:deps.startOnHomepage===true&&fresh.url==='about:blank'});if(!fresh){residents.clear();update({snapshot:null,deltas:[],selected:null,status:'ready',busy:false});return;}await load(fresh,!!fresh.pending||!(state.viewSupported||state.networkSupported)&&!!fresh.leaseId);}catch(error){if(valid(ticket)){if([403,410].includes((error as any)?.status)){residents.clear();update({snapshot:null,deltas:[]});}fail(error);}throw error;}finally{if(intent===selectionIntent){manualSelecting=false;retryPopup();}}
  },
  setLocalDrafts(count:number){localDrafts=Math.max(0,count);syncResidents();notify();},
  managePages(value=true){update({managing:value});if(value&&visible&&!disposed)void status(false).catch(e=>fail(e));},
  async manageSelect(id:string){
   if(!visible||disposed||state.busy||state.closingTabs.includes(id))return;
   update({managementError:''});
   try{await settle();const current=state.tabs.find(t=>t.tabId===id);if(!current)return;await load(current,!!current.pending||!current.leaseId||!!current.interaction&&!current.interaction.isController);if(state.selected===id&&!state.error&&tab()?.leaseId)update({managing:false});else if(state.error)update({managementError:state.error});}
   catch(error){if(!disposed)update({managementError:errorText(error)});}
  },
  async refreshCatalog(){if(!visible||disposed||state.busy||state.pending||localDrafts)return;const ticket=epoch,previous=tab();try{const tabs=await status(false);if(!valid(ticket))return;const next=tabs.find(t=>t.tabId===state.selected)??(deps.startOnHomepage?undefined:tabs[0]);if(next&&(!previous||previous.leaseId!==next.leaseId))await load(next,false);else if(!next&&state.selected){cancel();update({selected:null,snapshot:null,deltas:[],pdf:undefined,pending:0,busy:false,status:'ready',error:''});}}catch(error){if(valid(ticket))fail(error);}},
  async release(force=false){const current=tab();if(!current?.interaction||!visible)return;await settle();cancel();residents.clear();update({snapshot:null,surfaceKey:null,deltas:[],pending:0,busy:true});const ticket=epoch;try{await post(prefix+'interactions/release',{tabId:current.tabId,requestId:crypto.randomUUID(),...(force?{force:true}:{})},15000,controller.signal);if(!valid(ticket))return;const tabs=await status(false),next=tabs.find(t=>t.tabId===current.tabId);if(next)await load(next,false);else update({selected:null,busy:false,status:'ready'});}catch(error){if(valid(ticket))fail(error);}},
  async takeover(){const current=tab();if(current&&visible)await load(current,true);},
  navigate(url:string){return dispatch({kind:'navigate',url});},search(query:string){return dispatch({kind:'search',query});},back:()=>dispatch({kind:'back'}),forward:()=>dispatch({kind:'forward'}),reload:()=>dispatch({kind:'reload'}),
  async closeTab(id:string){
   const current=state.tabs.find(t=>t.tabId===id);if(!current||!visible||state.closingTabs.includes(id))return;
   const selected=state.selected===id;if(selected)cancel();const ticket=epoch;
   update({managementError:'',closingTabs:[...state.closingTabs,id]});
   try{
    if(current.interaction&&!current.interaction.isController)await post(prefix+'tabs/takeover',{tabId:id,requestId:crypto.randomUUID()},10000,controller.signal);
    await post(prefix+'tabs/close',{tabId:id,requestId:crypto.randomUUID()},10000,controller.signal);if(!valid(ticket))return;
    const tabs=await status();if(state.selected===id){cancel();seq=0;if(!deps.startOnHomepage&&tabs[0])await load(tabs[0],!!tabs[0].leaseId);else update({selected:null,snapshot:null,deltas:[],busy:false,status:'ready',error:'',errorStatus:undefined});}
   }catch(e){if(valid(ticket)){update({managementError:errorText(e)});if(selected)fail(e);}}
   finally{if(!disposed)update({closingTabs:state.closingTabs.filter(value=>value!==id)});}
  },
  rendered(documentId:string,revision:number){if(state.snapshot?.documentId===documentId&&state.deltas.some(d=>d.revision<=revision))update({deltas:state.deltas.filter(d=>d.revision>revision)});},
  async resource(id:string){
   authorized();const current=tab(),ticket=epoch,signal=controller.signal;if(!current?.leaseId||state.snapshot?.documentId!==current.documentId)return;
   const check=()=>{authorized();if(!valid(ticket)||signal.aborted)throw new DOMException('Document changed','AbortError');},key=prefix+'resource/'+[current.tabId,current.documentId,current.leaseId,id].join('/');
   const loadBlob=async()=>{
    const chunkBytes=192*1024;let size=0,mime='';
    const read=async(index:number)=>{check();const offset=index*chunkBytes,value=await readResource(()=>{check();return post<{id:string;mime:string;size:number;offset:number;data:string;nextOffset?:number}>(prefix+'resource',{tabId:current.tabId,documentId:current.documentId,leaseId:current.leaseId,id,offset},15000,signal);},signal);check();
     if(!index){size=value.size;mime=value.mime;}
     if(value.id!==id||value.offset!==offset||!Number.isSafeInteger(size)||size<1||size>CHROME_LIMITS.resourceBytes||value.size!==size||typeof mime!=='string'||!mime||value.mime!==mime||typeof value.data!=='string'||value.data.length>CHROME_LIMITS.pageBytes+1024)throw Error('网页资源无效。');
     const bytes=Uint8Array.from(atob(value.data),c=>c.charCodeAt(0)),end=Math.min(size,offset+chunkBytes);if(bytes.length!==end-offset||value.nextOffset!==(end<size?end:undefined))throw Error('网页资源不完整。');return bytes;
    };
    const first=await read(0),bytes=new Uint8Array(size);bytes.set(first);const parts=await readChromeBlocks(1,Math.ceil(size/chunkBytes),read,check);for(let i=0;i<parts.length;i++)bytes.set(parts[i],(i+1)*chunkBytes);check();return new Blob([bytes],{type:mime});
   };const blob=deps.websiteApp?await loadBlob():await documentReadCache.read<Blob>(key,loadBlob);check();return {documentId:current.documentId,id,mime:blob.type,bytes:new Uint8Array(await blob.arrayBuffer())};
  },
  setVisible(next:boolean){if(visible===next||disposed)return;if(!next){saveReplica();const current=tab();checkpoint=state.mode==='local'&&state.status==='ready'&&!state.pending&&(state.viewSupported||state.networkSupported)&&current?.leaseId&&state.snapshot?{tabId:current.tabId,documentId:current.documentId,leaseId:current.leaseId,viewId:current.view?.viewId,revision:receivedRevision,version:streamVersion}:undefined;}if(!next){const old=state.surfaceKey&&residents.get(state.surfaceKey);if(old)old.at=Date.now();}visible=next;cancel();if(next)void resume();else{update({busy:false,status:'offline'});}},
  transportChanged(){if(!visible||disposed)return;saveReplica();const current=tab();if(state.mode==='local'&&state.status==='ready'&&!state.pending&&(state.viewSupported||state.networkSupported)&&current?.leaseId&&state.snapshot)checkpoint={tabId:current.tabId,documentId:current.documentId,leaseId:current.leaseId,viewId:current.view?.viewId,revision:receivedRevision,version:streamVersion};cancel();void resume();},
  reconnect(){if(!visible||disposed)return;checkpoint=undefined;cancel();void resume(false);},
  dispose(){saveReplica();residents.clear();clearTimeout(residentTimer);disposed=true;visible=false;cancel();state={...state,tabs:[],snapshot:null,surfaceKey:null,residentViews:[],deltas:[],pending:0};listeners.clear();},
 };
}
