import {createHash} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {collectionFilters,collectionRequest,collectionWork,labelCollection,tripDestinations,type CollectionChange,type CollectionFilters,type CollectionItem,type CollectionLabels,type CollectionResult,type CollectionsPage,type CollectionSync} from '../shared/collections.js';
import type {TripEntry} from '../shared/itinerary.js';

const hash=(value:string)=>createHash('sha256').update(value).digest('hex');
const emptyResult=():CollectionResult=>({added:0,updated:0,unchanged:0});
export const collectionError=(message:string,status=409)=>Object.assign(Error(message),{status});
const encode=(item:CollectionItem)=>JSON.stringify(item);
export class CollectionStore {
  constructor(private db:DatabaseSync){
    db.exec(`CREATE TABLE IF NOT EXISTS collection_entries(owner TEXT NOT NULL,id TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(owner,id));
      CREATE TABLE IF NOT EXISTS collection_sync(owner TEXT PRIMARY KEY,body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS collection_receipts(owner TEXT NOT NULL,request TEXT NOT NULL,fingerprint TEXT NOT NULL,result TEXT NOT NULL,PRIMARY KEY(owner,request));`);
  }
  selected(owner:string,id:string):CollectionItem|undefined{
    const row=this.db.prepare('SELECT body FROM collection_entries WHERE owner=? AND id=?').get(owner,id);
    return row?JSON.parse(String(row.body)):undefined;
  }
  private put(owner:string,item:CollectionItem){
    this.db.prepare('INSERT INTO collection_entries VALUES(?,?,?) ON CONFLICT(owner,id) DO UPDATE SET body=excluded.body').run(owner,item.id,encode(item));
  }
  unlinkTrip(owner:string,trip:string){
    this.db.prepare("UPDATE collection_entries SET body=json_set(body,'$.tripId','') WHERE owner=? AND json_extract(body,'$.tripId')=?").run(owner,trip);
  }
  list(owner:string,query:CollectionFilters){
    const filter=collectionFilters.parse(query),params:string[]=[owner],where=['owner=?'];
    const fields=(name:string)=>"json_extract(body,'$."+name+"')";
    for(const name of ['topic','city','trip'] as const){
      const value=filter[name];if(value){where.push(fields(name==='trip'?'tripId':name)+'=?');params.push(value);}
    }
    if(filter.state){
      const column={later:'later',seen:'seen',unopened:'openedAt','unknown-city':'city','want-to-go':'wantToGo',visited:'visited'}[filter.state];
      where.push(fields(column)+(['unopened','unknown-city'].includes(filter.state)?"=''":"=1"));
    }
    for(const term of filter.q?.toLowerCase().split(/\s+/).filter(Boolean)??[]){
      const text=['title','excerpt','author','city','topic'].map(fields).join("||' '||");
      where.push('instr(lower('+text+'),?)>0');params.push(term);
    }
    const condition=where.join(' AND '),offset=Number(filter.offset??0);
    const order=filter.sort==='title'?fields('title')+' COLLATE NOCASE,id':filter.sort==='earliest'?fields('addedAt')+' ASC,id ASC':fields('addedAt')+' DESC,id DESC';
    const row=this.db.prepare('SELECT body FROM collection_sync WHERE owner=?').get(owner);
    const distinct=(field:string)=>this.db.prepare('SELECT DISTINCT '+fields(field)+' AS value FROM collection_entries WHERE owner=? AND '+fields(field)+"!='' ORDER BY value").all(owner).map(r=>String(r.value));
    return {offset,total:Number(this.db.prepare('SELECT count(*) AS n FROM collection_entries WHERE owner=?').get(owner)?.n),
      matches:Number(this.db.prepare('SELECT count(*) AS n FROM collection_entries WHERE '+condition).get(...params)?.n),
      items:this.db.prepare('SELECT body FROM collection_entries WHERE '+condition+' ORDER BY '+order+' LIMIT 48 OFFSET ?').all(...params,offset).map(r=>JSON.parse(String(r.body)) as CollectionItem),
      cities:distinct('city'),topics:distinct('topic'),...(row?{sync:JSON.parse(String(row.body)) as CollectionSync}:{})} satisfies Partial<CollectionsPage>;
  }
  private transaction<T>(owner:string,request:string,payload:unknown,run:()=>T):T{
    const fingerprint=hash(JSON.stringify(payload));this.db.exec('BEGIN IMMEDIATE');
    try{
      const old=this.db.prepare('SELECT fingerprint,result FROM collection_receipts WHERE owner=? AND request=?').get(owner,request);
      if(old&&old.fingerprint!==fingerprint)throw collectionError('操作已变化，请重新提交。');
      const result:T=old?JSON.parse(String(old.result)):run();
      if(!old)this.db.prepare('INSERT INTO collection_receipts VALUES(?,?,?,?)').run(owner,request,fingerprint,JSON.stringify(result));
      this.db.exec('COMMIT');return result;
    }catch(reason){this.db.exec('ROLLBACK');throw reason;}
  }
  change(owner:string,input:unknown,trips:TripEntry[]):CollectionResult{
    const {requestId,archive,change}=collectionRequest.parse(input);
    if(archive!==hash(owner))throw collectionError('收藏归属已变化，请刷新。');
    return this.transaction(owner,requestId,change,()=>this.apply(owner,change,trips));
  }
  private apply(owner:string,change:CollectionChange,trips:TripEntry[]){
    const result=emptyResult(),now=new Date().toISOString();
    if(change.kind==='sync'){
      const summary:CollectionSync={at:now,coverage:change.coverage,recognized:change.recognized,skipped:change.skipped};
      this.db.prepare('INSERT OR REPLACE INTO collection_sync VALUES(?,?)').run(owner,JSON.stringify(summary));return result;
    }
    if(change.kind==='edit'){
      const item=this.selected(owner,change.id);if(!item)throw collectionError('找不到这条收藏。',404);
      if(change.tripId&&!trips.some(row=>row.id===change.tripId))throw collectionError('这条行程已变化，请重新选择。');
      for(const key of ['later','seen','visited','wantToGo','tripId'] as const)if(change[key]!==undefined)Object.assign(item,{[key]:change[key]});
      if(change.visited)item.wantToGo=false;
      if(change.wantToGo)item.visited=false;
      if(change.city!==undefined){item.city=change.city;item.cityEdited=true;item.evidence='';}
      if(change.opened)item.openedAt=now;
      this.put(owner,item);result.updated=1;return result;
    }
    const cities=[...new Set(trips.flatMap(tripDestinations))],seen=new Set<string>();
    for(const source of change.items){
      const id=collectionWork(source.url)!.id;if(seen.has(id))continue;seen.add(id);
      const old=this.selected(owner,id);
      if(!old){
        this.put(owner,{...source,...labelCollection(source,cities),id,origin:change.origin,addedAt:now,later:false,seen:false,wantToGo:false,visited:false,openedAt:'',tripId:'',cityEdited:false});result.added++;continue;
      }
      const fresh={...old};
      // Missing webpage fields do not erase previously observed information.
      for(const key of ['title','author','excerpt','savedDate'] as const)if(source[key]&&(change.origin==='favorites'||old.origin==='page'||!old[key]))fresh[key]=source[key];
      if(change.origin==='favorites')fresh.origin='favorites';
      if(source.url.includes('/note/'))fresh.url=source.url;
      if(old.title!==fresh.title||old.excerpt!==fresh.excerpt){
        const labels=labelCollection(fresh,cities);fresh.topic=labels.topic;
        if(!old.cityEdited){fresh.city=labels.city;fresh.evidence=labels.evidence;}
      }
      if(encode(old)===encode(fresh))result.unchanged++;else{this.put(owner,fresh);result.updated++;}
    }
    return result;
  }
  modelResult(owner:string,request:string,ids:string[]){
    const old=this.db.prepare('SELECT fingerprint,result FROM collection_receipts WHERE owner=? AND request=?').get(owner,request);
    if(!old)return;
    if(old.fingerprint!==hash(JSON.stringify({organize:ids})))throw collectionError('整理请求已变化。');
    return JSON.parse(String(old.result)) as CollectionResult;
  }
  applyLabels(owner:string,request:string,ids:string[],changes:{source:CollectionItem;labels:CollectionLabels}[]){
    return this.transaction(owner,request,{organize:ids},()=>{
      const result=emptyResult();
      for(const {source,labels} of changes){
        const current=this.selected(owner,source.id);
        if(!current||current.title!==source.title||current.excerpt!==source.excerpt)continue;
        const next={...current,topic:labels.topic,...(!current.cityEdited&&labels.city?{city:labels.city,evidence:labels.evidence}:{})};
        if(encode(next)!==encode(current)){this.put(owner,next);result.updated++;}else result.unchanged++;
      }
      return result;
    });
  }
}

/** Called in the same transaction that binds an unregistered host to its first verified owner. */
export function bindLocalCollections(db:DatabaseSync,owner:string,trips?:Map<string,string>){
  for(const row of db.prepare("SELECT id,body FROM collection_entries WHERE owner='local'").all()){
    const existing=db.prepare('SELECT body FROM collection_entries WHERE owner=? AND id=?').get(owner,row.id);
    const local:CollectionItem=JSON.parse(String(row.body));
    if(local.tripId&&trips)local.tripId=trips.get(local.tripId)??'';
    if(existing){
      const account:CollectionItem=JSON.parse(String(existing.body));
      account.later||=local.later;account.seen||=local.seen;account.visited||=local.visited;account.wantToGo=!account.visited&&(account.wantToGo||local.wantToGo);
      if(!account.tripId)account.tripId=local.tripId;
      if(local.origin==='favorites')account.origin='favorites';
      if(local.openedAt>account.openedAt)account.openedAt=local.openedAt;
      if(!account.cityEdited&&local.cityEdited){account.city=local.city;account.evidence='';account.cityEdited=true;}
      db.prepare('UPDATE collection_entries SET body=? WHERE owner=? AND id=?').run(encode(account),owner,row.id);
    }else db.prepare('INSERT INTO collection_entries VALUES(?,?,?)').run(owner,row.id,encode(local));
  }
  db.prepare("INSERT OR IGNORE INTO collection_sync SELECT ?,body FROM collection_sync WHERE owner='local'").run(owner);
  db.prepare("INSERT OR IGNORE INTO collection_receipts SELECT ?,request,fingerprint,result FROM collection_receipts WHERE owner='local'").run(owner);
  for(const table of ['collection_entries','collection_sync','collection_receipts'])db.prepare("DELETE FROM "+table+" WHERE owner='local'").run();
}
