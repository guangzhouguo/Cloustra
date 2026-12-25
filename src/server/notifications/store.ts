import {DatabaseSync} from 'node:sqlite';import {mkdirSync,chmodSync,openSync,closeSync} from 'node:fs';import {dirname} from 'node:path';import {createHash,randomUUID} from 'node:crypto';
import {notificationPreferences,notificationPreferencesPatch,notificationEventSchema,type NotificationPreferences,type PhonePushSubscription,type NotificationEvent,type NotificationStatus} from '../../shared/notifications.js';
import {parsePushSubscription} from './push.js';
export interface NotificationDevice {owner:string;deviceId:string;subscription:PhonePushSubscription;preferences:NotificationPreferences;basePath:string;enabledAt:number}
export interface NotificationJob {id:string;owner:string;deviceId:string;event:NotificationEvent;attempts:number;expiresAt:number}
const conflict=()=>Object.assign(Error('此通知订阅已绑定其他设备。'),{status:409});
export class NotificationStore {
 private db:DatabaseSync;private closed=false;
 constructor(filename:string){
  mkdirSync(dirname(filename),{recursive:true,mode:0o700});closeSync(openSync(filename,'a',0o600));chmodSync(filename,0o600);this.db=new DatabaseSync(filename);
  this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000;
   CREATE TABLE IF NOT EXISTS devices(owner TEXT NOT NULL,deviceId TEXT NOT NULL,subscription TEXT,endpointHash TEXT UNIQUE,preferences TEXT NOT NULL,basePath TEXT NOT NULL,lastSentAt TEXT,enabledAt INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(owner,deviceId));
   CREATE TABLE IF NOT EXISTS events(id TEXT PRIMARY KEY,eventKey TEXT UNIQUE NOT NULL,body TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,eventId TEXT NOT NULL,owner TEXT NOT NULL,deviceId TEXT NOT NULL,state TEXT NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,nextAt INTEGER NOT NULL,expiresAt INTEGER NOT NULL,UNIQUE(eventId,owner,deviceId));
   CREATE INDEX IF NOT EXISTS due_jobs ON jobs(state,nextAt);
   CREATE TABLE IF NOT EXISTS observations(id TEXT PRIMARY KEY,body TEXT NOT NULL);
   UPDATE jobs SET state='queued' WHERE state='sending';`);
  if(!this.db.prepare('PRAGMA table_info(devices)').all().some(row=>row.name==='enabledAt'))this.db.exec('ALTER TABLE devices ADD COLUMN enabledAt INTEGER NOT NULL DEFAULT 0');
 }
 close(){if(!this.closed){this.closed=true;this.db.close();}}
 private admitDevice(owner:string,deviceId:string){if(this.db.prepare('SELECT 1 FROM devices WHERE owner=? AND deviceId=?').get(owner,deviceId))return;const row=this.db.prepare('SELECT count(*) AS total,sum(owner=?) AS own FROM devices').get(owner)!;if(Number(row.total)>=2000||Number(row.own)>=256)throw Object.assign(Error('通知设备记录已达上限，请先在主机清理不再使用的配对。'),{status:429});}
 status(owner:string,deviceId:string):NotificationStatus{
  const row=this.db.prepare('SELECT subscription,preferences,lastSentAt FROM devices WHERE owner=? AND deviceId=?').get(owner,deviceId);
  return {subscribed:!!row?.subscription,preferences:notificationPreferences.parse(row?JSON.parse(String(row.preferences)):{}),lastSentAt:row?.lastSentAt?String(row.lastSentAt):null};
 }
 subscribe(owner:string,deviceId:string,input:unknown,basePath:string){
  this.admitDevice(owner,deviceId);
  const subscription=parsePushSubscription(input),hash=createHash('sha256').update(subscription.endpoint).digest('hex'),existing=this.db.prepare('SELECT owner,deviceId FROM devices WHERE endpointHash=?').get(hash);
  if(existing&&(existing.owner!==owner||existing.deviceId!==deviceId))throw conflict();
  if(!/^$|^\/computers\/[a-f0-9-]{36}$/i.test(basePath))throw Object.assign(Error('电脑入口无效。'),{status:400});
  const previous=this.status(owner,deviceId),preferences={...previous.preferences,enabled:true};
  this.db.prepare('INSERT INTO devices(owner,deviceId,subscription,endpointHash,preferences,basePath) VALUES(?,?,?,?,?,?) ON CONFLICT(owner,deviceId) DO UPDATE SET subscription=excluded.subscription,endpointHash=excluded.endpointHash,preferences=excluded.preferences,basePath=excluded.basePath').run(owner,deviceId,JSON.stringify(subscription),hash,JSON.stringify(preferences),basePath);
  if(!previous.subscribed||!previous.preferences.enabled)this.db.prepare('UPDATE devices SET enabledAt=? WHERE owner=? AND deviceId=?').run(Date.now(),owner,deviceId);
  return this.status(owner,deviceId);
 }
 preferences(owner:string,deviceId:string,patch:unknown){
  this.admitDevice(owner,deviceId);
  const old=this.status(owner,deviceId),preferences=notificationPreferences.parse({...old.preferences,...notificationPreferencesPatch.parse(patch)});
  this.db.prepare('INSERT INTO devices(owner,deviceId,preferences,basePath) VALUES(?,?,?,\'\') ON CONFLICT(owner,deviceId) DO UPDATE SET preferences=excluded.preferences').run(owner,deviceId,JSON.stringify(preferences));if(!old.preferences.enabled&&preferences.enabled)this.db.prepare('UPDATE devices SET enabledAt=? WHERE owner=? AND deviceId=?').run(Date.now(),owner,deviceId);return this.status(owner,deviceId);
 }
 unsubscribe(owner:string,deviceId:string){this.preferences(owner,deviceId,{enabled:false});this.db.prepare('UPDATE devices SET subscription=NULL,endpointHash=NULL WHERE owner=? AND deviceId=?').run(owner,deviceId);this.db.prepare("UPDATE jobs SET state='cancelled' WHERE owner=? AND deviceId=? AND state IN ('queued','sending')").run(owner,deviceId);return this.status(owner,deviceId);}
 device(owner:string,deviceId:string):NotificationDevice|null{
  const row=this.db.prepare('SELECT * FROM devices WHERE owner=? AND deviceId=?').get(owner,deviceId);if(!row?.subscription)return null;
  return {owner,deviceId,subscription:JSON.parse(String(row.subscription)),preferences:notificationPreferences.parse(JSON.parse(String(row.preferences))),basePath:String(row.basePath),enabledAt:Number(row.enabledAt)};
 }
 subscribedDevices():NotificationDevice[]{return this.db.prepare('SELECT owner,deviceId FROM devices WHERE subscription IS NOT NULL').all().flatMap(row=>{const value=this.device(String(row.owner),String(row.deviceId));return value?[value]:[];});}
 hasActiveDevices():boolean{return !!this.db.prepare("SELECT 1 FROM devices WHERE subscription IS NOT NULL AND json_extract(preferences,'$.enabled')=1 LIMIT 1").get();}
 activeDevices():NotificationDevice[]{return this.subscribedDevices().filter(value=>value.preferences.enabled);}
 enqueue(input:NotificationEvent,only?:{owner:string;deviceId:string}){
  if(input.source==='personal'&&!only)return 0;
  const event=notificationEventSchema.parse(input),id=randomUUID(),now=Date.parse(event.at);let count=0;this.db.exec('BEGIN IMMEDIATE');
  try{
   if(!this.db.prepare('INSERT OR IGNORE INTO events VALUES(?,?,?)').run(id,event.key,JSON.stringify(event)).changes){this.db.exec('COMMIT');return 0;}
   for(const device of this.activeDevices()){
    const p=device.preferences;if(only&&(only.owner!==device.owner||only.deviceId!==device.deviceId)||event.source!=='test'&&(event.source!=='personal'&&!p[event.kind]||p.mutedSessions.includes(event.sessionId))||now+1000<device.enabledAt)continue;
    count+=Number(this.db.prepare("INSERT OR IGNORE INTO jobs(id,eventId,owner,deviceId,state,nextAt,expiresAt) VALUES(?,?,?,?,'queued',?,?)").run(randomUUID(),id,device.owner,device.deviceId,now,now+900000).changes);
   }this.db.exec('COMMIT');return count;
  }catch(error){this.db.exec('ROLLBACK');throw error;}
 }
 pending(now:number):NotificationJob[]{return this.db.prepare("SELECT j.*,e.body FROM jobs j JOIN events e ON e.id=j.eventId WHERE j.state='queued' AND j.nextAt<=? ORDER BY j.nextAt,j.rowid LIMIT 20").all(now).map(r=>({id:String(r.id),owner:String(r.owner),deviceId:String(r.deviceId),event:JSON.parse(String(r.body)),attempts:Number(r.attempts),expiresAt:Number(r.expiresAt)}));}
 claim(id:string){return !!this.db.prepare("UPDATE jobs SET state='sending' WHERE id=? AND state='queued'").run(id).changes;}
 cancelPersonal(owner:string,deviceId:string){
  this.db.prepare(`UPDATE jobs SET state='cancelled'
   WHERE owner=? AND deviceId=? AND state IN ('queued','sending')
   AND EXISTS(SELECT 1 FROM events WHERE events.id=jobs.eventId AND json_extract(events.body,'$.source')='personal')`).run(owner,deviceId);
 }
 finish(id:string,state:'sent'|'expired'|'cancelled'|'failed'){this.db.prepare('UPDATE jobs SET state=? WHERE id=?').run(state,id);if(state==='sent')this.db.prepare('UPDATE devices SET lastSentAt=? WHERE (owner,deviceId)=(SELECT owner,deviceId FROM jobs WHERE id=?)').run(new Date().toISOString(),id);}
 retry(id:string,nextAt:number){this.db.prepare("UPDATE jobs SET state='queued',attempts=attempts+1,nextAt=? WHERE id=? AND state='sending'").run(nextAt,id);}
 observation<T>(id:string):T|null{const row=this.db.prepare('SELECT body FROM observations WHERE id=?').get(id);return row?JSON.parse(String(row.body)) as T:null;}
 saveObservation(id:string,value:unknown){this.db.prepare('INSERT INTO observations VALUES(?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body').run(id,JSON.stringify(value));}
 prune(now=Date.now()){
  this.db.prepare("DELETE FROM jobs WHERE expiresAt<?").run(now-7*86400000);
  this.db.prepare("DELETE FROM events WHERE json_extract(body,'$.at')<? AND NOT EXISTS(SELECT 1 FROM jobs WHERE eventId=events.id)").run(new Date(now-7*86400000).toISOString());
  this.db.prepare("DELETE FROM observations WHERE id LIKE 'source:%' AND json_extract(body,'$.updatedAt')<? AND json_extract(body,'$.status') NOT IN ('running','input')").run(new Date(now-30*86400000).toISOString());
 }
}
