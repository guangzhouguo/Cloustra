import type {TravelSettings} from './travel/source-settings.js';
import {travelSetting,withTravelSettings} from './travel/source-context.js';
import {mapProvider} from './travel/transit.js';
import {PersonalRecords} from './personal/records.js';
import {personalHandlers,type PersonalServices} from './personal/handlers.js';
import {CollectionStore,collectionError} from './collections.js';
import type {CollectionAssistant} from './collection-assistant.js';
import {collectionOrganize,collectionRequest,type CollectionItem} from '../shared/collections.js';
import type {DatabaseSync} from 'node:sqlite';
import {createHash,randomUUID} from 'node:crypto';
import {itineraryRequest,tripDeviceRequest,tripSources,tripWebsite,type Itinerary,type ItineraryChange,type TripEntry,type TripFields,type TripSource} from '../shared/itinerary.js';
import {assistantRequest,cancelledTrip,groupableTrip,type AssistantResult} from '../shared/trip-history.js';
import type {TripAssistant} from './trip-assistant.js';
import {travelRequest} from '../shared/trip-services.js';
import {tourmindEnabled} from './travel/tourmind.js';
import {fliggyEnabled} from './travel/fliggy-search.js';
import {lookupTravel} from './travel/lookup.js';
import {orderTimes,routePair,type TripPlan} from '../shared/trip-plan.js';
import {json,type RemoteContext,type RemoteHandlers} from './remote/types.js';
import {localTripArchive,type TripHostIdentity} from './trip-archive.js';
import {TripDeviceAccess} from './trip-device-access.js';

const digest=(value:string)=>createHash('sha256').update(value).digest('hex');
const failure=(message:string,status:number)=>Object.assign(Error(message),{status});

function mergeBooking(old:TripFields,fresh:TripFields):TripFields{
  const before=old.booking,after=fresh.booking;
  if(!before||!after||before.key!==after.key)return fresh;
  const file=after.sourceTitle!==undefined,web=after.webTitle!==undefined;
  const sameSource=(file&&after.sourceTitle===before.sourceTitle&&after.sourcePeriod===before.sourcePeriod&&after.fileStatus===before.fileStatus)
    ||(web&&after.webTitle===before.webTitle&&after.webPeriod===before.webPeriod&&after.webStatus===before.webStatus);
  const categoryKnown=!after.category||before.category===after.category||after.category==='其他交通'&&!!before.category;
  if(sameSource&&categoryKnown&&(!after.extra||after.extra===before.extra))return old;

  // The current webpage supplies the displayed route and date when an older export disagrees.
  const preferWeb=file&&!!before.webPeriod&&!!old.start;
  const primary=preferWeb?old:fresh,secondary=preferWeb?fresh:old;
  const compatible=!primary.start||!secondary.start||primary.start===secondary.start;
  const meta=compatible?{...secondary.booking,...primary.booking!}:{...primary.booking!};
  if(!meta.orderKey&&before.orderKey)meta.orderKey=before.orderKey;
  // Each origin keeps its own original fields across a reschedule.
  for(const key of ['sourceTitle','sourcePeriod','fileStatus','webTitle','webPeriod','webStatus'] as const){
    const value=after[key]??before[key];if(value!==undefined)meta[key]=value;
  }
  if(after.category==='其他交通'&&before.category&&['机票','火车','用车'].includes(before.category))meta.category=before.category;
  meta.status=file&&before.webStatus&&!cancelledTrip(fresh)?before.webStatus:after.status||before.status;
  return {...primary,start:primary.start||secondary.start,
    time:primary.time||(compatible?secondary.time:''),end:primary.end||(compatible?secondary.end:''),
    location:primary.location||(compatible?secondary.location:''),booking:meta};
}

export class ItineraryStore {
  readonly devices:TripDeviceAccess;
  readonly collectionDevices:TripDeviceAccess;
  readonly collections:CollectionStore;
  readonly personal:PersonalRecords;
  private localAssistants=0;
  constructor(private readonly db:DatabaseSync){
    db.exec([
      'CREATE TABLE IF NOT EXISTS trip_sources(owner TEXT, id TEXT, name TEXT NOT NULL, url TEXT NOT NULL, archived INTEGER DEFAULT 0, PRIMARY KEY(owner,id))',
      'CREATE TABLE IF NOT EXISTS trip_entries(owner TEXT, id TEXT, source TEXT NOT NULL, fields TEXT NOT NULL, imported TEXT NOT NULL, PRIMARY KEY(owner,id), UNIQUE(owner,source,fields))',
      'CREATE TABLE IF NOT EXISTS trip_imports(owner TEXT, source TEXT, fingerprint TEXT, entry TEXT NOT NULL, PRIMARY KEY(owner,source,fingerprint))',
      'CREATE TABLE IF NOT EXISTS trip_receipts(owner TEXT, request TEXT, fingerprint TEXT NOT NULL, PRIMARY KEY(owner,request))',
      'CREATE TABLE IF NOT EXISTS trip_groups(owner TEXT, id TEXT, title TEXT NOT NULL, PRIMARY KEY(owner,id))',
      'CREATE TABLE IF NOT EXISTS trip_members(owner TEXT, entry TEXT, group_id TEXT NOT NULL, PRIMARY KEY(owner,entry))',
      'CREATE TABLE IF NOT EXISTS trip_independent(owner TEXT, entry TEXT, PRIMARY KEY(owner,entry))',
      'CREATE TABLE IF NOT EXISTS trip_assistant_receipts(owner TEXT, id TEXT, fingerprint TEXT NOT NULL, result TEXT, created INTEGER NOT NULL, PRIMARY KEY(owner,id))',
      'CREATE TABLE IF NOT EXISTS trip_last_review(owner TEXT PRIMARY KEY, year TEXT NOT NULL, result TEXT NOT NULL, requested INTEGER NOT NULL)',
      'CREATE TABLE IF NOT EXISTS trip_plans(owner TEXT, id TEXT, version INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(owner,id))',
      'CREATE TABLE IF NOT EXISTS trip_host_accounts(registration TEXT PRIMARY KEY, account TEXT NOT NULL)',
    ].join(';'));
    this.devices=new TripDeviceAccess(db);
    this.collectionDevices=new TripDeviceAccess(db);
    this.collections=new CollectionStore(db);
    this.personal=new PersonalRecords(db);
  }

  hostArchive(identity:TripHostIdentity|undefined){
    return this.localAssistants?'local':localTripArchive(this.db,identity,mergeBooking);
  }

  savedPlan(owner:string,id:string):TripPlan|undefined{
    const row=this.db.prepare('SELECT data FROM trip_plans WHERE owner=? AND id=?').get(owner,id);
    return row?JSON.parse(String(row.data)) as TripPlan:undefined;
  }

  list(owner:string):Itinerary {
    const sources=this.db.prepare('SELECT id,name,url,archived FROM trip_sources WHERE owner=? ORDER BY rowid').all(owner)
      .map((row):TripSource=>({id:String(row.id),name:String(row.name),url:String(row.url),archived:!!row.archived}));
    const entries=this.db.prepare('SELECT id,source,fields,imported FROM trip_entries WHERE owner=? ORDER BY rowid').all(owner)
      .map((row):TripEntry=>({...JSON.parse(String(row.fields)),id:String(row.id),sourceId:String(row.source),updatedAt:String(row.imported)}));
    const revision=Number(this.db.prepare('SELECT count(*) AS n FROM trip_receipts WHERE owner=?').get(owner)?.n);
    const groups=new Map(this.db.prepare('SELECT id,title FROM trip_groups WHERE owner=? ORDER BY rowid').all(owner)
      .map(row=>[String(row.id),{id:String(row.id),title:String(row.title),entryIds:[] as string[]}]));
    for(const row of this.db.prepare('SELECT group_id,entry FROM trip_members WHERE owner=? ORDER BY rowid').all(owner))
      groups.get(String(row.group_id))?.entryIds.push(String(row.entry));
    const independent=this.db.prepare('SELECT entry FROM trip_independent WHERE owner=?').all(owner).map(row=>String(row.entry));
    const last=this.db.prepare('SELECT year,result FROM trip_last_review WHERE owner=?').get(owner);
    const plans=this.db.prepare('SELECT data FROM trip_plans WHERE owner=? ORDER BY rowid DESC').all(owner)
      .map(row=>JSON.parse(String(row.data)) as TripPlan);
    return {revision,sources:[...tripSources,...sources],entries,groups:[...groups.values()],independent,plans,
      ...(last?{lastReview:{year:String(last.year),proposal:JSON.parse(String(last.result))}}:{})};
  }

  change(owner:string,input:unknown):Itinerary {
    const {requestId,change}=itineraryRequest.parse(input);
    const fingerprint=digest(JSON.stringify(change));
    this.db.exec('BEGIN IMMEDIATE');
    try{
      const prior=this.db.prepare('SELECT fingerprint FROM trip_receipts WHERE owner=? AND request=?').get(owner,requestId);
      if(prior&&prior.fingerprint!==fingerprint)throw failure('同一操作编号不能用于其他行程。',409);
      if(!prior){
        this.apply(owner,change);
        this.db.prepare('INSERT INTO trip_receipts VALUES(?,?,?)').run(owner,requestId,fingerprint);
      }
      const state=this.list(owner);
      this.db.exec('COMMIT');
      return state;
    }catch(error){this.db.exec('ROLLBACK');throw error;}
  }

  async assistantResult(owner:string,id:string,fingerprint:string,year:string,run:()=>Promise<AssistantResult>):Promise<AssistantResult>{
    this.db.prepare('DELETE FROM trip_assistant_receipts WHERE created<?').run(Date.now()-7*86400000);
    const requested=Date.now();
    const added=this.db.prepare('INSERT OR IGNORE INTO trip_assistant_receipts VALUES(?,?,?,NULL,?)').run(owner,id,fingerprint,requested);
    if(!added.changes){
      const prior=this.db.prepare('SELECT fingerprint,result FROM trip_assistant_receipts WHERE owner=? AND id=?').get(owner,id);
      if(prior?.fingerprint!==fingerprint)throw failure('本次整理请求不能用于其他问题。',409);
      if(!prior.result)throw failure('上次模型请求仍在处理或未收到结果，可重新发起整理。',409);
      return JSON.parse(String(prior.result)) as AssistantResult;
    }
    let result:AssistantResult;
    if(owner==='local')this.localAssistants++;
    try{result=await run();}finally{if(owner==='local')this.localAssistants--;}
    const encoded=JSON.stringify(result);
    this.db.exec('BEGIN IMMEDIATE');
    try{
      this.db.prepare('UPDATE trip_assistant_receipts SET result=? WHERE owner=? AND id=?').run(encoded,owner,id);
      if(result.mode==='organize'){
        const saved=this.db.prepare('INSERT INTO trip_last_review(owner,year,result,requested) VALUES(?,?,?,?) ON CONFLICT(owner) DO UPDATE SET year=excluded.year,result=excluded.result,requested=excluded.requested WHERE excluded.requested>=trip_last_review.requested').run(owner,year,encoded,requested);
        if(saved.changes)this.db.prepare('INSERT OR IGNORE INTO trip_receipts VALUES(?,?,?)').run(owner,'assistant:'+id,fingerprint);
      }
      this.db.exec('COMMIT');
    }catch(error){this.db.exec('ROLLBACK');throw error;}
    return result;
  }

  private apply(owner:string,change:ItineraryChange){
    if(change.kind==='save-plan'||change.kind==='delete-plan'){
      if(change.archive!==digest(owner))throw failure('行程档案已切换，请刷新后重试。',409);
      const {id,version}=change.kind==='delete-plan'?change:change.plan;
      const row=this.db.prepare('SELECT data,version FROM trip_plans WHERE owner=? AND id=?').get(owner,id);
      if(version!==(row?.version??0))throw failure('这份计划在其他设备已更改，请重新打开最新版本。',409);
      if(change.kind==='delete-plan'){
        this.db.prepare('DELETE FROM trip_plans WHERE owner=? AND id=?').run(owner,id);
        return;
      }
      const old=row?JSON.parse(String(row.data)) as TripPlan:undefined;
      const plan=change.plan;
      if(!old&&Number(this.db.prepare('SELECT count(*) AS n FROM trip_plans WHERE owner=?').get(owner)?.n)>=100)
        throw failure('已保存 100 份计划，请先移除不再需要的计划。',409);
      for(const [i,leg] of plan.legs.entries()){
        if(leg.quotes.some(q=>q.people!==plan.people))throw failure('报价人数与计划不一致。',409);
        if(!leg.entry)continue;
        const match=this.db.prepare('SELECT fields,imported FROM trip_entries WHERE owner=? AND id=?').get(owner,leg.entry.id);
        if(!match||match.imported!==leg.entry.updatedAt)throw failure('关联订单已变动，请重新核对或解除关联。',409);
        const entry=JSON.parse(String(match.fields)) as TripEntry;
        const {at,travel}=orderTimes(entry);
        if(!groupableTrip(entry)||(at&&at!==leg.at)||(travel!==null&&travel!==leg.travel))
          throw failure('请保留订单的出发时间与时长，或先解除关联。',409);
        const previous=old?.legs.findIndex(l=>l.entry?.id===leg.entry?.id)??-1;
        if(old&&previous>=0&&(routePair(plan,i)!==routePair(old,previous)||plan.people!==old.people))
          throw failure('关联订单的区间和人数已锁定，请先解除关联。',409);
      }
      const data=JSON.stringify({...plan,version:version+1});
      if(Buffer.byteLength(data)>210000)throw failure('报价内容过多，请减少旧报价。',413);
      this.db.prepare('INSERT OR REPLACE INTO trip_plans VALUES(?,?,?,?)').run(owner,id,version+1,data);
      return;
    }
    if(change.kind==='reconsider'){
      this.db.prepare('DELETE FROM trip_independent WHERE owner=? AND entry=?').run(owner,change.id);
      return;
    }
    if(change.kind==='group'||change.kind==='keep-separate'){
      const id=randomUUID();
      if(change.kind==='group')this.db.prepare('INSERT INTO trip_groups VALUES(?,?,?)').run(owner,id,change.title);
      for(const ref of change.entries){
        const row=this.db.prepare('SELECT fields,imported FROM trip_entries WHERE owner=? AND id=?').get(owner,ref.id);
        if(!row||row.imported!==ref.updatedAt||!groupableTrip(JSON.parse(String(row.fields))))throw failure('订单已变化，请重新整理后核对。',409);
        if(this.db.prepare('SELECT 1 FROM trip_members WHERE owner=? AND entry=?').get(owner,ref.id))throw failure('这笔记录已归入另一趟旅行，请重新整理。',409);
        if(change.kind==='keep-separate')this.db.prepare('INSERT OR IGNORE INTO trip_independent VALUES(?,?)').run(owner,ref.id);
        else{
          if(this.db.prepare('SELECT 1 FROM trip_independent WHERE owner=? AND entry=?').get(owner,ref.id))throw failure('这笔订单已选择单独保留，请重新整理。',409);
          this.db.prepare('INSERT INTO trip_members VALUES(?,?,?)').run(owner,ref.id,id);
        }
      }
      return;
    }
    if(change.kind==='ungroup'){
      this.db.prepare('DELETE FROM trip_members WHERE owner=? AND group_id=?').run(owner,change.id);
      this.db.prepare('DELETE FROM trip_groups WHERE owner=? AND id=?').run(owner,change.id);
      return;
    }
    if(change.kind==='import-ctrip'){
      const seen=new Set<string>();
      for(const item of change.items){
        if(!item.booking||seen.has(item.booking.key))throw failure('携程订单中的行程标识重复或缺失。',400);
        seen.add(item.booking.key);
        this.save(owner,'ctrip',item,item.booking.key);
      }
      return;
    }
    if(change.kind==='source'){
      const url=tripWebsite(change.url)!;
      if(tripSources.some(source=>source.url===url))return;
      const id=digest(url),name=change.name||new URL(url).hostname;
      this.db.prepare('INSERT INTO trip_sources(owner,id,name,url) VALUES(?,?,?,?) ON CONFLICT(owner,id) DO UPDATE SET name=excluded.name,archived=0').run(owner,id,name,url);
      return;
    }
    if(change.kind==='archive'){
      if(tripSources.some(source=>source.id===change.sourceId))throw failure('预置来源会一直保留。',400);
      this.db.prepare('UPDATE trip_sources SET archived=1 WHERE owner=? AND id=?').run(owner,change.sourceId);
      return;
    }
    if(change.kind==='remove'){
      this.db.prepare('DELETE FROM trip_independent WHERE owner=? AND entry=?').run(owner,change.id);
      this.db.prepare('DELETE FROM trip_members WHERE owner=? AND entry=?').run(owner,change.id);
      this.db.prepare('DELETE FROM trip_groups WHERE owner=? AND NOT EXISTS (SELECT 1 FROM trip_members m WHERE m.owner=trip_groups.owner AND m.group_id=trip_groups.id)').run(owner);
      this.db.prepare('DELETE FROM trip_imports WHERE owner=? AND entry=?').run(owner,change.id);
      this.collections.unlinkTrip(owner,change.id);
      this.db.prepare('DELETE FROM trip_entries WHERE owner=? AND id=?').run(owner,change.id);
      return;
    }
    const {sourceId,fields,importKey}=change;
    if(!tripSources.some(source=>source.id===sourceId)&&!this.db.prepare('SELECT 1 FROM trip_sources WHERE owner=? AND id=? AND archived=0').get(owner,sourceId))throw failure('请重新选择有效的行程来源。',409);
    if(fields.booking&&(sourceId!=='ctrip'||importKey!==fields.booking.key))throw failure('预订记录与来源不匹配。',400);
    this.save(owner,sourceId,fields,importKey);
  }

  private save(owner:string,sourceId:string,fields:TripFields,importKey?:string){
    const previous=importKey&&this.db.prepare('SELECT i.entry,e.fields,e.imported FROM trip_imports i JOIN trip_entries e ON e.owner=i.owner AND e.id=i.entry WHERE i.owner=? AND i.source=? AND i.fingerprint=?').get(owner,sourceId,importKey);
    if(previous&&fields.booking)fields=mergeBooking(JSON.parse(String(previous.fields)) as TripFields,fields);
    const serialized=JSON.stringify(fields);
    if(previous&&previous.fields===serialized)return;
    const matched=this.db.prepare('SELECT id FROM trip_entries WHERE owner=? AND source=? AND fields=?').get(owner,sourceId,serialized);
    if(previous&&matched&&previous.entry!==matched.id)throw failure('已有行程使用相同内容，请核对后再保存。',409);
    const id=String((previous&&previous.entry)||matched?.id||randomUUID());
    const timestamp=previous?Math.max(Date.now(),Date.parse(String(previous.imported))+1):Date.now();
    this.db.prepare('INSERT INTO trip_entries VALUES(?,?,?,?,?) ON CONFLICT(owner,id) DO UPDATE SET fields=excluded.fields,imported=excluded.imported').run(owner,id,sourceId,serialized,new Date(timestamp).toISOString());
    if(importKey)this.db.prepare('INSERT OR IGNORE INTO trip_imports VALUES(?,?,?,?)').run(owner,sourceId,importKey,id);
  }
}

export function itineraryHandlers(store:()=>ItineraryStore,accountFor:(session:string)=>string|undefined,assist?:TripAssistant,hostIdentity?:()=>TripHostIdentity|undefined,organizeCollections?:CollectionAssistant,personalServices:PersonalServices={},travel?:TravelSettings,reconcileWatches?:()=>void):RemoteHandlers {
  const pendingCollectionModels=new Set<string>();
  function access(context:RemoteContext,collection:boolean|'private'=false){
    context.assertAuthorized();
    context.signal.throwIfAborted();
    const host=hostIdentity?.(),registration=(collection?'collections:':'')+(host?.registration??'local');
    if(context.accessMode==='local')return {id:store().hostArchive(host),registration,host,local:true};
    const session=context.principal?.sessionId??context.fileOwner?.match(/^public:([a-f0-9-]{36})(?::preview)?$/i)?.[1];
    let device:string|undefined;
    if(context.accessMode==='public'&&session&&!session.startsWith('paired-room:')){
      const account=accountFor(session);
      if(account){
        if(host?.accountId===account)store().hostArchive(host);
        return {id:'account:'+account,registration,host};
      }
      device='pair:'+session;
    }else if(context.accessMode==='remote'&&context.fileOwner?.startsWith('remote:'))device=context.fileOwner;
    if(!device)throw failure('请从已连接的个人云舱进入我的行程。',403);
    if(collection==='private')return {id:device,device,registration,host};
    const instance=store(),grants=collection?instance.collectionDevices:instance.devices,shared=grants.archive(registration,device);
    if(shared&&shared===instance.hostArchive(host))return {id:shared,device,registration,host,shared:true};
    return {id:device,device,registration,host};
  }
  function confirmAccess(context:RemoteContext,expected:ReturnType<typeof access>){
    const current=access(context);
    if(current.shared!==expected.shared||current.id!==expected.id)throw failure('行程账号已变化，请重新打开。',403);
  }
  const ownerAccess=(who:ReturnType<typeof access>)=>!who.shared&&!who.device&&
    (!!who.local||!!who.host?.accountId&&who.id==='account:'+who.host.accountId);
  async function view(who:ReturnType<typeof access>,value:Itinerary,context:RemoteContext):Promise<Itinerary>{
    const mode=who.shared?'shared':who.device?'device':who.id==='local'?'local':'account';
    if(who.shared){
      const sources=new Set(value.entries.map(entry=>entry.sourceId));
      return {revision:value.revision,archive:digest(who.id),access:mode,entries:value.entries,
        sources:value.sources.filter(source=>sources.has(source.id)),groups:value.groups};
    }
    const accountLogin=mode==='device'&&who.host?.registration.startsWith('https://')?new URL('/account/',who.host.registration).href:undefined;
    const sources=()=>({provider:mapProvider(),didi:!!travelSetting('CLOUSTRA_DIDI_MCP_KEY')});
    const {provider,didi}=travel?await travel.run(sources,who.local?undefined:who.id):withTravelSettings({},sources);
    confirmAccess(context,who);
    const didiSearch=who.local&&provider&&didi;
    return {...value,...assist?.astraLowPlanning&&ownerAccess(who)&&{astraLowPlanning:true as const},...didiSearch&&{didiSearch:true as const},serviceSearch:true,...(fliggyEnabled()||tourmindEnabled())&&{connectionSearch:true as const},serviceRefresh:true,hotelSearch:true,travelCosts:true,...travel&&{marketPreview:true},...provider==='高德'&&{amapPins:true,hotelMapMatch:true as const},mapSearch:!!provider,mapProvider:provider,archive:digest(who.id),access:mode,...who.local&&{canManageDevices:true},...accountLogin&&{accountLogin}};
  }
  const readOnly=()=>failure('这台配对设备仅可查看本机历史。请回到此设备记录或使用主机所有者的云舱账号。',403);
  function collectionAccess(context:RemoteContext){
    const who=access(context,true);
    const canSync=!!who.local||!!who.host?.accountId&&who.id==='account:'+who.host.accountId&&!who.shared;
    return {who,canSync,archive:digest(who.id)};
  }
  function device(context:RemoteContext,body:unknown,collection=false){
    const who=access(context,collection),input=tripDeviceRequest.parse(body),instance=store();
    const grants=collection?instance.collectionDevices:instance.devices;
    if(input.action==='issue'||input.action==='revoke'){
      if(!who.local)throw failure('请在保存'+(collection?'收藏':'行程')+'的主机上管理查看授权。',403);
      if(input.action==='issue')return json(grants.issue(who.registration,who.id,input.requestId));
      grants.revoke(who.registration,who.id);
    }else{
      if(!who.device)throw failure('这个入口用于已配对的设备。',403);
      if(input.action==='view')grants.connect(who.registration,who.device,instance.hostArchive(who.host),input.code);
      else grants.disconnect(who.registration,who.device);
    }
    return json({ok:true});
  }
  return {
    ...personalHandlers(store,c=>{
      const who=access(c,'private');
      const accountLogin=who.device&&who.host?.registration.startsWith('https://')?new URL('/account/',who.host.registration).href:undefined;
      return {owner:who.id,archive:digest(who.id),accountLogin,mode:who.device?'device':who.id==='local'?'local':'account',canUseHost:!!who.local||!!who.host?.accountId&&who.id==='account:'+who.host.accountId};
    },personalServices),
    'itinerary.list':async(_call,context)=>{const who=access(context);return json(await view(who,store().list(who.id),context));},
    'itinerary.change':async(call,context)=>{const who=access(context);if(who.shared)throw readOnly();const value=store().change(who.id,call.body);reconcileWatches?.();return json(await view(who,value,context));},
    'itinerary.device':async(call,context)=>device(context,call.body),
    'collections.device':async(call,context)=>device(context,call.body,true),
    'collections.list':async(call,context)=>{
      const {who,canSync,archive}=collectionAccess(context);
      const accountLogin=who.device&&who.host?.registration.startsWith('https://')?new URL('/account/',who.host.registration).href:undefined;
      const showLinks=!who.shared||access(context).id===who.id;
      if(call.query.trip&&!showLinks)throw collectionError('需要这份行程的查看授权。',403);
      const page=store().collections.list(who.id,call.query);
      if(!showLinks)page.items=page.items.map(item=>({...item,tripId:''}));
      return json({...page,archive,canSync,canManageDevices:!!who.local,
        access:who.shared?'shared':who.device?'device':who.id==='local'?'local':'account',accountLogin});
    },
    'collections.change':async(call,context)=>{
      const {who,canSync}=collectionAccess(context);
      const input=collectionRequest.parse(call.body);
      if(who.shared||input.change.kind!=='edit'&&!canSync)throw collectionError('请使用主机所有者的云舱账号同步或更新收藏。',403);
      const instance=store(),change=input.change;
      const trips=change.kind==='import'||change.kind==='edit'&&change.tripId?instance.list(who.id).entries:[];
      return json(instance.collections.change(who.id,input,trips));
    },
    'collections.assist':async(call,context)=>{
      const {who,archive}=collectionAccess(context),input=collectionOrganize.parse(call.body),records=store().collections;
      if(who.shared||archive!==input.archive)throw collectionError('此访问方式无法整理当前收藏。',403);
      const previous=records.modelResult(who.id,input.requestId,input.ids);if(previous)return json(previous);
      if(!organizeCollections)throw collectionError('请先在云舱模型设置中连接小舱。',503);
      const items=[...new Set(input.ids)].map(id=>records.selected(who.id,id)).filter((item):item is CollectionItem=>!!item);
      if(!items.length)throw collectionError('所选收藏已变化，请刷新。');
      const key=JSON.stringify([who.id,input.requestId]);
      if(pendingCollectionModels.has(key))throw collectionError('小舱正在整理这批收藏。');
      pendingCollectionModels.add(key);
      try{
        const changes=await organizeCollections(who.id,input.requestId,items,context);
        const current=collectionAccess(context);
        if(current.archive!==archive||current.who.shared)throw collectionError('收藏归属已变化，请刷新。',403);
        return json(records.applyLabels(who.id,input.requestId,input.ids,changes));
      }finally{pendingCollectionModels.delete(key);}
    },
    'itinerary.services':async(call,context)=>{
      const who=access(context);
      if(who.shared)throw readOnly();
      const input=travelRequest.parse(call.body);
      if(input.compareDidi&&!who.local)throw failure('滴滴估价仅可在本机启用。',403);
      if(input.archive!==digest(who.id))throw failure('行程档案已切换，请刷新后重试。',409);
      const result=await (travel?travel.run(cache=>{
        confirmAccess(context,who);
        return lookupTravel(input,context.signal,cache);
      },who.local?undefined:who.id):withTravelSettings({},()=>lookupTravel(input,context.signal)));
      confirmAccess(context,who);
      return json(result);
    },
    'itinerary.assist':async(call,context)=>{
      const who=access(context),id=who.id;
      if(who.shared)throw readOnly();
      if(!assist)throw failure('当前云舱还没有可用的小舱模型，请在模型设置中连接后再试。',503);
      const input=assistantRequest.parse(call.body),instance=store();
      if(input.mode==='plan'&&input.archive!==digest(id))throw failure('行程档案已切换，请刷新后重试。',409);
      const astra=input.mode==='plan'&&input.planner==='astra-low';
      const assertOwner=()=>{
        const current=access(context);
        if(!ownerAccess(current)||current.id!==id||current.registration!==who.registration||current.host?.accountId!==who.host?.accountId)
          throw failure('仅限本机或主机所有者使用 Astra 规划，请重新打开行程。',403);
      };
      // Check before receipt lookup too. A previous result can outlive an owner change.
      if(astra){
        assertOwner();
        if(!assist.astraLowPlanning)throw failure('当前主机未接入 GPT-6.3 Astra 低档，请更新主机或选择小舱默认模型。',503);
      }
      const result=await instance.assistantResult(id,input.requestId,digest(JSON.stringify(input)),input.mode==='organize'?input.year:'',
        ()=>assist(input,instance.list(id),id,astra?{...context,assertAuthorized:assertOwner}:context));
      if(astra)assertOwner();
      const current=access(context);
      const localHistoryBound=who.local&&id==='local'&&current.local&&current.registration===who.registration;
      if((current.id!==id&&!localHistoryBound)||current.shared)throw failure('行程账号已变化，请重新打开。',403);
      return json(result);
    },
  };
}
