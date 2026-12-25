import {bindPersonal} from './personal/records.js';
import {bindLocalCollections} from './collections.js';
import {randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import type {TripFields} from '../shared/itinerary.js';
import type {TripPlan} from '../shared/trip-plan.js';
import type {AssistantResult} from '../shared/trip-history.js';

const tables=['trip_sources','trip_entries','trip_imports','trip_receipts','trip_groups','trip_members','trip_independent','trip_assistant_receipts','trip_last_review','trip_plans'] as const;
export interface TripHostIdentity {registration:string; accountId?:string}
type MergeBooking=(old:TripFields,fresh:TripFields)=>TripFields;

/** Only called inside the transaction that first binds the on-host archive. */
function moveLocalArchive(db:DatabaseSync,target:string,mergeBooking:MergeBooking){
  if(!tables.some(table=>db.prepare(`SELECT 1 FROM ${table} WHERE owner=? LIMIT 1`).get(target))){
    for(const table of tables)db.prepare(`UPDATE ${table} SET owner=? WHERE owner='local'`).run(target);
    return;
  }
  const entries=new Map<string,string>(),groups=new Map<string,string>();
  const sameFields=db.prepare('SELECT id FROM trip_entries WHERE owner=? AND source=? AND fields=?');
  const byImport=db.prepare(`SELECT DISTINCT dest.id FROM trip_imports old JOIN trip_imports shared ON shared.owner=? AND shared.source=old.source AND shared.fingerprint=old.fingerprint
    JOIN trip_entries dest ON dest.owner=shared.owner AND dest.id=shared.entry WHERE old.owner='local' AND old.entry=?`);
  db.prepare("INSERT OR IGNORE INTO trip_sources SELECT ?,id,name,url,archived FROM trip_sources WHERE owner='local'").run(target);
  for(const row of db.prepare("SELECT id,source,fields,imported FROM trip_entries WHERE owner='local' ORDER BY rowid").all()){
    const oldId=String(row.id),raw=String(row.fields),matches=byImport.all(target,oldId);
    // Conflicting fingerprints can belong to separate trips on the other device.
    // Preserve its entries and keep the local record unless its fields match exactly.
    const exact=sameFields.get(target,row.source,raw);
    const match=exact??(matches.length===1?matches[0]:undefined);
    let id=oldId;
    if(match){
      id=String(match.id);
      const prior=db.prepare('SELECT fields,imported FROM trip_entries WHERE owner=? AND id=?').get(target,id)!;
      if(raw!==prior.fields){
        const local=JSON.parse(raw) as TripFields,account=JSON.parse(String(prior.fields)) as TripFields;
        const merged=String(prior.imported)>=String(row.imported)?mergeBooking(local,account):mergeBooking(account,local);
        const mergedFields=JSON.stringify(merged);
        if(mergedFields!==prior.fields){
          const existing=sameFields.get(target,row.source,mergedFields);
          if(existing)id=String(existing.id);
          else{
            const updatedAt=new Date(Math.max(Date.now(),Date.parse(String(prior.imported))+1,Date.parse(String(row.imported))+1)).toISOString();
            db.prepare('UPDATE trip_entries SET fields=?,imported=? WHERE owner=? AND id=?').run(mergedFields,updatedAt,target,id);
          }
        }
      }
    }else{
      if(db.prepare('SELECT 1 FROM trip_entries WHERE owner=? AND id=?').get(target,id))id=randomUUID();
      db.prepare('INSERT INTO trip_entries(owner,id,source,fields,imported) VALUES(?,?,?,?,?)').run(target,id,row.source,raw,row.imported);
    }
    entries.set(oldId,id);
    db.prepare("INSERT OR IGNORE INTO trip_imports SELECT ?,source,fingerprint,? FROM trip_imports WHERE owner='local' AND entry=?").run(target,id,oldId);
  }
  for(const row of db.prepare("SELECT data FROM trip_plans WHERE owner='local' ORDER BY rowid").all()){
    const plan=JSON.parse(String(row.data)) as TripPlan;
    if(db.prepare('SELECT 1 FROM trip_plans WHERE owner=? AND id=?').get(target,plan.id))plan.id=randomUUID();
    // Preserve the version of the linked order so a merged/rescheduled order requires review.
    for(const leg of plan.legs)if(leg.entry)leg.entry.id=entries.get(leg.entry.id)??leg.entry.id;
    db.prepare('INSERT INTO trip_plans VALUES(?,?,?,?)').run(target,plan.id,plan.version,JSON.stringify(plan));
  }
  // Keep existing account decisions when both archives contain the same order.
  for(const row of db.prepare("SELECT entry FROM trip_independent WHERE owner='local'").all()){
    const id=entries.get(String(row.entry));
    if(id&&!db.prepare('SELECT 1 FROM trip_members WHERE owner=? AND entry=?').get(target,id))
      db.prepare('INSERT OR IGNORE INTO trip_independent VALUES(?,?)').run(target,id);
  }
  for(const row of db.prepare("SELECT g.id,g.title,m.entry FROM trip_groups g JOIN trip_members m ON m.owner=g.owner AND m.group_id=g.id WHERE g.owner='local' ORDER BY m.rowid").all()){
    const id=entries.get(String(row.entry));
    if(!id||db.prepare('SELECT 1 FROM trip_members WHERE owner=? AND entry=? UNION ALL SELECT 1 FROM trip_independent WHERE owner=? AND entry=?').get(target,id,target,id))continue;
    const oldGroup=String(row.id);
    let group=groups.get(oldGroup);
    if(!group){
      group=db.prepare('SELECT 1 FROM trip_groups WHERE owner=? AND id=?').get(target,oldGroup)?randomUUID():oldGroup;
      db.prepare('INSERT INTO trip_groups VALUES(?,?,?)').run(target,group,row.title);
      groups.set(oldGroup,group);
    }
    db.prepare('INSERT INTO trip_members VALUES(?,?,?)').run(target,id,group);
  }
  const remap=(raw:string)=>{
    const result=JSON.parse(raw) as AssistantResult;
    if(result.mode==='organize'){
      result.reviewIds=result.reviewIds.map(id=>entries.get(id)??id);
      for(const group of result.suggestions)for(const ref of group.entries)ref.id=entries.get(ref.id)??ref.id;
    }
    return JSON.stringify(result);
  };
  for(const row of db.prepare("SELECT * FROM trip_assistant_receipts WHERE owner='local'").all())
    db.prepare('INSERT OR IGNORE INTO trip_assistant_receipts VALUES(?,?,?,?,?)').run(target,row.id,row.fingerprint,row.result&&remap(String(row.result)),row.created);
  const last=db.prepare("SELECT year,result,requested FROM trip_last_review WHERE owner='local'").get();
  if(last)db.prepare('INSERT INTO trip_last_review VALUES(?,?,?,?) ON CONFLICT(owner) DO UPDATE SET year=excluded.year,result=excluded.result,requested=excluded.requested WHERE excluded.requested>trip_last_review.requested')
    .run(target,last.year,remap(String(last.result)),last.requested);
  db.prepare("INSERT OR IGNORE INTO trip_receipts SELECT ?,request,fingerprint FROM trip_receipts WHERE owner='local'").run(target);
  for(const table of tables)db.prepare(`DELETE FROM ${table} WHERE owner='local'`).run();
  return entries;
}

/** The registration and its current owner come from the host, never from an itinerary request. */
export function localTripArchive(db:DatabaseSync,host:TripHostIdentity|undefined,mergeBooking:MergeBooking):string {
  if(!host)return 'local';
  const bound=()=>db.prepare('SELECT account FROM trip_host_accounts WHERE registration=?').get(host.registration);
  const saved=bound();
  if(!host.accountId)return saved?'account:'+saved.account:'local';
  const owner='account:'+host.accountId;
  if(saved?.account===host.accountId)return owner;
  db.exec('BEGIN IMMEDIATE');
  try{
    const current=bound();
    if(current?.account!==host.accountId){
      if(!current){const entries=moveLocalArchive(db,owner,mergeBooking);bindLocalCollections(db,owner,entries);bindPersonal(db,owner,entries);}
      db.prepare('DELETE FROM trip_device_views WHERE registration IN (?,?)').run(host.registration,'collections:'+host.registration);
      db.prepare('DELETE FROM trip_view_codes WHERE registration IN (?,?)').run(host.registration,'collections:'+host.registration);
      db.prepare('INSERT INTO trip_host_accounts VALUES(?,?) ON CONFLICT(registration) DO UPDATE SET account=excluded.account').run(host.registration,host.accountId);
    }
    db.exec('COMMIT');
  }catch(error){db.exec('ROLLBACK');throw error;}
  return owner;
}
