import {transferPage} from './transfer-page.js';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
const http=z.string().max(8192).refine(value=>{try{const u=new URL(value);return /^https?:$/.test(u.protocol)&&!u.username&&!u.password;}catch{return false;}});
export const pageMetadata=z.object({id:z.string().min(1).max(200),title:z.string().max(300),url:http,kind:z.enum(['native','background','task']),profile:z.enum(['daily','isolated']),revision:z.number().int().nonnegative(),blocked:z.string().max(160).optional()}).strict();
export type PageMetadata=z.infer<typeof pageMetadata>;
export const transferDocument=z.object({url:http,revision:z.number().int().nonnegative(),entries:z.array(z.object({url:http,title:z.string().max(300)}).strict()).min(1).max(100),index:z.number().int().min(0).max(99)}).strict().refine(v=>v.index<v.entries.length&&v.entries[v.index].url===v.url);
type Command=Record<string,unknown>;
export type Endpoint={key:string;ref?:string;publicId:string;name:string;host:boolean;receiverConnect?:boolean;online:boolean;authorized:()=>boolean;call:(command:Command)=>Promise<unknown>;seen:number};
type Initiator=Endpoint|{key:string;guard:()=>void};
type RecordPage={id:string;homePageId?:string;lastReturn?:number;originKey:string;originName:string;endpoint:Endpoint;page:PageMetadata;taken?:boolean;transfer?:string};
const handoffTimeout=10*60_000;
const timeoutMessage='网页接管超时，请刷新网页目录。';
type Transfer={id:string;expiresAt:number;timer?:ReturnType<typeof setTimeout>;latestSource?:PageMetadata|null;initiator:string;page:RecordPage;source:Endpoint;destination:Endpoint;sourceId:string;revision:number;targetId?:string;targetRevision?:number;retained?:boolean;localDelivery:boolean;state:'preparing'|'releasing'|'uncertain'|'committed';};
const safeURL=(value:string)=>{const u=new URL(value);u.search='';u.hash='';return u.href;};
/** Host-local catalogue. Only lifecycle metadata lives here, never resource data.
 * Disconnect retains provenance. A lost close acknowledgement is not a rollback.
 */
export class PageRegistry {
 // Reconnection restores identity before the first fresh tab inventory arrives.
 private reported=new WeakSet<Endpoint>();
 private connectingReceiver=false;
 // Only committed returns advance this watermark. Directory broadcasts are
 // coalesced, so consumers can miss the entire trip if they just watch "away".
 private returns=0;
 get returnRevision(){return this.returns;}
 readonly epoch=randomUUID();private endpoints=new Map<string,Endpoint>();private pages=new Map<string,RecordPage>();private transfers=new Map<string,Transfer>();
 constructor(private changed:()=>void=()=>{}){}
 connect(key:string,options:Omit<Endpoint,'key'|'online'|'seen'|'publicId'>){
  this.prune();const prior=this.endpoints.get(key);if(prior?.online)throw Error('设备目录连接已存在');
  if(!prior&&this.endpoints.size>=128)throw Error('设备目录暂时繁忙');
  const endpoint={key,...options,publicId:prior?.publicId??randomUUID(),online:true,seen:Date.now()};this.endpoints.set(key,endpoint);
  if(prior)for(const record of this.pages.values())if(record.endpoint===prior)record.endpoint=endpoint;
  this.changed();return endpoint;
 }
 private valid(endpoint:Endpoint){return endpoint.online&&this.endpoints.get(endpoint.key)===endpoint&&endpoint.authorized();}
 private assert(endpoint:Initiator){if('guard' in endpoint)return endpoint.guard();if(!this.valid(endpoint))throw Error('设备连接已离线或授权已失效');}
 disconnect(endpoint:Endpoint){if(this.endpoints.get(endpoint.key)!==endpoint)return;endpoint.online=false;endpoint.seen=Date.now();this.changed();}
 register(endpoint:Endpoint,values:unknown){
  this.assert(endpoint);const pages=z.array(pageMetadata).max(2000).parse(values),ids=new Set(pages.map(p=>p.id));if(ids.size!==pages.length)throw Error('重复网页');
  // Keep fresh source metadata while the public row is pinned for a transfer.
  for(const tx of this.transfers.values())if(tx.source.key===endpoint.key&&tx.state!=='committed'){
   tx.latestSource=pages.find(p=>p.id===tx.sourceId)??null;
  }
  for(const [id,record] of this.pages)if(record.endpoint===endpoint&&!record.transfer&&!ids.has(record.page.id))this.pages.delete(id);
  for(const page of pages){const existing=[...this.pages.values()].find(r=>r.endpoint===endpoint&&r.page.id===page.id);if(existing){if(!existing.transfer)existing.page=page;}else {
    // A connected tab is rendered by its client but belongs to this network.
    const origin=endpoint.host?endpoint:this.endpoints.get('host')??endpoint;
    const id=randomUUID();
    const homePageId=endpoint.host&&page.kind==='native'&&page.profile==='daily'?page.id:undefined;
    this.pages.set(id,{id,homePageId,endpoint,page,originKey:page.profile==='daily'&&!endpoint.host?'host':origin.key,originName:origin.name});
   }}
  this.reported.add(endpoint);endpoint.seen=Date.now();this.changed();
 }
 // Resolve links by provenance, including while the page is on another device.
 homePage(id:string){
  const page=[...this.pages.values()].find(row=>row.homePageId===id);
  const tx=page?.transfer?this.transfers.get(page.transfer):undefined;
  if(tx&&Date.now()>=tx.expiresAt){this.expire(tx);if(!this.pages.has(tx.page.id))return;}
  if(page&&this.reported.has(page.endpoint)&&this.valid(page.endpoint))return {id:page.id,away:!page.endpoint.host,transferring:!!page.transfer,lastReturn:page.lastReturn};
 }
 // Only the host can verify ownership. Do not expose private source IDs or
 // let a connected client claim the same ID to label its own pages.
 isPostOfficeSource?:(id:string)=>boolean;
 hostPageFlags(page:Pick<PageMetadata,'id'|'kind'|'profile'>){
  if(page.kind==='background'&&page.profile==='daily'&&this.isPostOfficeSource?.(page.id))return {postOffice:true};
  return {};
 }
 private directory(viewer?:Endpoint){
  this.prune();
  const devices=[...this.endpoints.values()].map(e=>{
   const online=this.valid(e);
   return {id:e.publicId,ref:e.ref,name:e.name,host:e.host,online,...(online&&e.host&&e.receiverConnect?{receiverConnect:true}:{})};
  });
  const groups=['current','host','background','other','offline'];
  const pages=[...this.pages.values()].map(r=>{
   const online=this.valid(r.endpoint),mine=r.endpoint===viewer,origin=this.endpoints.get(r.originKey);
   const tx=r.transfer?this.transfers.get(r.transfer):undefined;
   const moved=r.page.profile==='daily'?!!r.taken&&r.originKey!==r.endpoint.key:r.originKey!==r.endpoint.key;
   const transferable=online&&r.page.profile==='daily'&&r.page.kind!=='task'&&!r.page.blocked;
   return {id:r.id,localId:mine?r.page.id:undefined,
    title:r.page.title,url:r.page.profile==='isolated'?new URL(r.page.url).origin:safeURL(r.page.url),
    kind:r.page.kind,profile:r.page.profile,blocked:r.page.blocked,
    ...(r.endpoint.host?this.hostPageFlags(r.page):{}),
    deviceName:r.endpoint.name,deviceId:r.endpoint.publicId,originId:origin?.publicId,originName:origin?.name??r.originName,
    moved,canReturn:moved&&!!origin&&origin!==r.endpoint&&this.valid(origin)&&transferable&&!tx,
    group:!online?'offline':r.endpoint.host&&r.page.kind==='background'?'background':mine?'current':r.endpoint.host?'host':'other',
    online,transferring:!!tx,transferExpiresAt:tx?.expiresAt,retryable:!!viewer&&tx?.state==='uncertain'&&(tx.initiator===viewer.key||tx.destination.key===viewer.key),
    retryDestination:tx?.state==='uncertain'?tx.destination.publicId:undefined,
    openable:online&&!tx&&(mine&&r.page.kind!=='background'||transferable)};
  }).sort((a,b)=>groups.indexOf(a.group)-groups.indexOf(b.group));
  return {epoch:this.epoch,version:1,localDelivery:true,viewerId:viewer?.publicId,devices,pages};
 }
 list(viewer:Endpoint){this.assert(viewer);return {...this.directory(viewer),viewerId:viewer.publicId};}
 overview(){return this.directory();}
 // Only this machine's desktop may establish the reverse connection. The
 // source host still owns the page and checks a separate send request.
 async connectReceiver(viewer:Endpoint,{hostId,epoch,destinationId}:{hostId:string;epoch:string;destinationId:string}){
  const host=this.endpoints.get('host');
  const failure='目标设备暂时无法连接网页所属主机，原网页已保留。';
  if(this.connectingReceiver||viewer.host||!this.valid(viewer)||!host?.host||!host.receiverConnect||
     host.publicId!==destinationId||!this.valid(host))throw Error(failure);
  this.connectingReceiver=true;
  try{
   const receipt=await host.call({kind:'connect-receiver',hostId,epoch});
   if(!this.valid(viewer)||!this.valid(host)||!receipt||typeof receipt!=='object'||
      !('connected' in receipt)||receipt.connected!==true)throw Error(failure);
   return {connected:true};
  }catch{throw Error(failure);}
  finally{this.connectingReceiver=false;}
 }
 async send(viewer:Initiator,pageId:string,sourceId:string,targetId:string){
  this.assert(viewer);
  const row=this.pages.get(pageId);
  if(!row||row.endpoint.publicId!==sourceId)throw Error('网页的位置已变化，请刷新目录');
  const target=targetId==='origin'?this.endpoints.get(row.originKey):[...this.endpoints.values()].find(d=>d.publicId===targetId);
  if(!target||target===row.endpoint)throw Error('请选择其他在线设备');
  return this.take(target,pageId,viewer,targetId!=='origin'&&!target.host);
 }
 private recordRelease(tx:Transfer,receipt:unknown){
  // A native beforeunload veto only keeps the local document. Older clients
  // send {closed:false} without the retained field. Both mean keep the source
  // under a separate ID and finish the already prepared transfer.
  if(!receipt||typeof receipt!=='object'||!('closed' in receipt)||typeof receipt.closed!=='boolean'||
   ('retained' in receipt&&receipt.retained!==!receipt.closed))throw Error('网页交接结果未知');
  tx.retained=!receipt.closed;
 }
 private finish(tx:Transfer){
  clearTimeout(tx.timer);
  this.transfers.delete(tx.id);
  if(tx.page.transfer===tx.id)tx.page.transfer=undefined;
 }
 private checkPending(tx:Transfer){
  if(Date.now()>=tx.expiresAt)this.expire(tx);
  if(tx.page.transfer!==tx.id)throw Error(timeoutMessage);
 }
 private expire(tx:Transfer){
  if(tx.page.transfer!==tx.id||tx.state==='committed')return;
  const source=this.endpoints.get(tx.source.key),target=this.endpoints.get(tx.destination.key);
  const notify=async(endpoint:Endpoint|undefined,command:Command)=>{
   if(!endpoint||!this.valid(endpoint))return;
   try{return await endpoint.call({...command,transferId:tx.id});}catch{return;}
  };
  // An absent original in a fresh inventory is not a rollback target. Preserve
  // the surviving tab and its session link, even if the close reply was lost.
  const survivor=tx.latestSource===null&&tx.targetId&&target&&this.valid(target)&&this.reported.has(target)
   ?[...this.pages.values()].find(p=>p.endpoint===target&&p.page.id===tx.targetId&&!p.transfer):undefined;
  if(survivor&&survivor.page.kind==='native'&&survivor.page.profile==='daily'){
   tx.destination=survivor.endpoint;
   this.commit(tx);
   this.finish(tx);
   void notify(target,{kind:'activate',id:tx.targetId,background:true});
   return;
  }
  this.finish(tx);
  if(tx.latestSource)tx.page.page=tx.latestSource;
  else if(tx.latestSource===null)this.pages.delete(tx.page.id);
  this.changed();
  // Release the directory lock synchronously. Never destroy a prepared copy
  // solely on the strength of a cached inventory or a disconnected source.
  void notify(source,{kind:'cancel-export',id:tx.sourceId,expired:true}).then(result=>{
   const sourcePresent=!!result&&typeof result==='object'&&'present' in result&&result.present===true;
   return notify(target,{kind:'expire',id:tx.targetId,sourcePresent});
  });
 }
 close(){for(const tx of this.transfers.values())this.finish(tx);}
 private commit(tx:Transfer){
  clearTimeout(tx.timer);
  const record=tx.page;
  // Only the travelling page owns the original shortcut and return history.
  // The remaining source tab is independently addressable, with no task link.
  if(tx.retained&&tx.latestSource!==null){
   const id=randomUUID();
   this.pages.set(id,{id,endpoint:tx.source,page:tx.latestSource??record.page,originKey:record.originKey,originName:record.originName});
  }
  // A send to another network publishes through that device's own host.
  // Do not leave a phantom page in this registry, including on recovery.
  if(tx.localDelivery)this.pages.delete(record.id);
  else{
   if(record.homePageId&&!tx.source.host&&tx.destination.host)record.lastReturn=++this.returns;
   // Reconnection can have published the recovery tab under a temporary ID.
   for(const [id,row] of this.pages)if(row!==record&&row.endpoint===tx.destination&&row.page.id===tx.targetId&&!row.transfer)this.pages.delete(id);
   record.endpoint=tx.destination;
   record.page={...record.page,id:tx.targetId!,revision:tx.targetRevision!,kind:'native'};
   record.taken=record.originKey!==tx.destination.key;
  }
  record.transfer=undefined;tx.state='committed';this.changed();
 }
 async take(destination:Endpoint,pageId:string,viewer:Initiator=destination,localDelivery=false){
  this.prune();this.assert(viewer);
  this.assert(destination);const record=this.pages.get(pageId);if(!record)throw Error('网页已关闭，请刷新目录');const source=record.endpoint;this.assert(source);
  if(record.transfer){const tx=this.transfers.get(record.transfer);if(tx?.state==='uncertain'&&tx.destination.key===destination.key&&(tx.initiator===viewer.key||viewer===destination))return this.resume(tx,destination,viewer);throw Error('网页正在接管，请等待确认');}if(record.page.blocked||record.page.profile!=='daily'||record.page.kind==='task')throw Error(record.page.blocked||'请在原设备操作独立任务网页');
  if(source===destination&&record.page.kind!=='background')return {state:'committed',id:record.page.id};
  if(this.transfers.size>=128)throw Error('接管记录待核对，请稍后再试');
  const keepObserver=source.host&&this.hostPageFlags(record.page).postOffice;
  const tx:Transfer={id:randomUUID(),expiresAt:Date.now()+handoffTimeout,localDelivery,initiator:viewer.key,page:record,source,destination,sourceId:record.page.id,revision:record.page.revision,state:'preparing'};this.transfers.set(tx.id,tx);record.transfer=tx.id;
  tx.timer=setTimeout(()=>this.expire(tx),handoffTimeout);tx.timer.unref?.();this.changed();
  const call=async(endpoint:Endpoint,kind:string,extra:Command={})=>{this.assert(endpoint);return endpoint.call({kind,transferId:tx.id,...extra});};
  const {state,target}=await transferPage({
   prepare:async()=>{
    const document=transferDocument.parse(await call(source,'export',{id:tx.sourceId,revision:tx.revision}));
    this.checkPending(tx);this.assert(viewer);this.assert(source);this.assert(destination);
    return z.object({id:z.string().min(1).max(200),revision:z.number().int().nonnegative(),local:z.boolean().optional()})
     .parse(await call(destination,localDelivery?'prepare-local':'prepare',{document,
      ...(destination.host&&record.homePageId?{homePageId:record.homePageId}:{})}));
   },
   validate:ready=>{
    this.checkPending(tx);
    if(localDelivery&&ready.local!==true)throw Error('目标设备未确认已使用本机网络，原网页已保留。');
    tx.targetId=ready.id;tx.targetRevision=ready.revision;
    this.assert(viewer);this.assert(source);this.assert(destination);tx.state='releasing';
   },
   release:async()=>{
    // An inbox observer is infrastructure, not the user's travelling tab.
    // Reuse the retained-source path but never ask the host to close it.
    if(keepObserver){
     tx.retained=true;
     void call(source,'cancel-export').catch(()=>{});
     return;
    }
    this.recordRelease(tx,await call(source,'release',{id:tx.sourceId,revision:tx.revision,allowRetention:true}));
   },
   commit:()=>{this.checkPending(tx);this.commit(tx);},
   uncertain:()=>{this.checkPending(tx);tx.state='uncertain';this.changed();},
   discard:async()=>{
    if(record.transfer!==tx.id)return;
    await call(destination,'discard',tx.targetId?{id:tx.targetId}:{}).catch(()=>{});
    void call(source,'cancel-export').catch(()=>{});this.finish(tx);this.changed();
   },
  });
  if(state==='uncertain')return {state,id:target.id,message:'目标网页已准备，正在等待交接结果。'};
  try{await call(destination,'activate',{id:target.id});return {state,id:target.id};}
  catch{return {state:'uncertain',id:target.id,message:'网页已交接，暂未收到目标设备的显示结果。'};}
  finally{this.transfers.delete(tx.id);}
 }
 private async resume(tx:Transfer,destination:Endpoint,viewer:Initiator){
  const source=this.endpoints.get(tx.source.key);if(!source)throw Error('来源设备已离线');this.assert(viewer);this.assert(source);this.assert(destination);
  tx.state='releasing';tx.source=source;tx.destination=destination;this.changed();
  try{
   const ready=await destination.call({kind:'prepared',transferId:tx.id,id:tx.targetId}) as {ready?:boolean;local?:boolean};
   this.checkPending(tx);
   if(ready?.ready!==true||tx.localDelivery&&!ready.local)throw Error('接管目标已变化，请在原设备核对');
   this.assert(viewer);this.assert(source);this.assert(destination);
   const released=await source.call({kind:'release',transferId:tx.id,id:tx.sourceId,revision:tx.revision,allowRetention:true});
   this.checkPending(tx);this.recordRelease(tx,released);
  }catch(error){
   if(this.transfers.has(tx.id))tx.state='uncertain';
   this.changed();throw error;
  }
  this.commit(tx);
  try{
   await destination.call({kind:'activate',transferId:tx.id,id:tx.targetId});
   return {state:'committed',id:tx.targetId!};
  }catch{
   return {state:'uncertain',id:tx.targetId!,message:'网页已交接，暂未收到目标设备的显示结果。'};
  }finally{this.transfers.delete(tx.id);}
 }
 private prune(){
  const now=Date.now();
  for(const tx of this.transfers.values())if(now>=tx.expiresAt)this.expire(tx);
  const cutoff=now-86400000;for(const [key,e] of this.endpoints)if(!e.online&&e.seen<cutoff&&! [...this.transfers.values()].some(t=>t.source===e||t.destination===e)){this.endpoints.delete(key);for(const[id,r]of this.pages)if(r.endpoint===e)this.pages.delete(id);}}
}
