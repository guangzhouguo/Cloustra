import {afterEach,it,expect} from 'vitest';
import {mkdtempSync,rmSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createECDH,randomUUID} from 'node:crypto';
import {NotificationStore} from '../src/server/notifications/store';
import {parsePushSubscription} from '../src/server/notifications/push';
const cleanup:Array<()=>void>=[];afterEach(()=>{for(const close of cleanup.splice(0).reverse())close();});
export function subscription(){const key=createECDH('prime256v1');key.generateKeys();return {endpoint:'https://web.push.apple.com/'+randomUUID(),expirationTime:null,keys:{p256dh:key.getPublicKey().toString('base64url'),auth:Buffer.alloc(16,1).toString('base64url')}};}
function fixture(){const root=mkdtempSync(join(tmpdir(),'butler-notifications-')),file=join(root,'notifications.sqlite');cleanup.push(()=>rmSync(root,{recursive:true,force:true}));const store=new NotificationStore(file);cleanup.push(()=>store.close());return {store,file};}
const event=()=>({key:randomUUID(),source:'codex' as const,sessionId:randomUUID(),title:'fixture session',runId:randomUUID(),kind:'completed' as const,at:new Date().toISOString()});
it('changes one preference without resetting enabled, other switches or quiet hours',()=>{const {store}=fixture(),id=randomUUID();store.subscribe('public:one',id,subscription(),'');store.preferences('public:one',id,{quiet:{enabled:true,start:0,end:0,timeZone:'UTC'}});store.preferences('public:one',id,{completed:false});expect(store.status('public:one',id).preferences).toMatchObject({enabled:true,completed:false,failed:true,quiet:{enabled:true,start:0,end:0}});});
it('keeps phone subscriptions and preferences private to the authenticated owner, with all-session defaults and no raw keys in status',()=>{
 const {store,file}=fixture(),device=randomUUID(),sub=subscription();store.subscribe('public:one',device,sub,'');
 expect(store.status('public:one',device)).toMatchObject({subscribed:true,preferences:{enabled:true,completed:true,failed:true,input:true,mutedSessions:[]}});
 expect(JSON.stringify(store.status('public:one',device))).not.toContain(sub.endpoint);expect(JSON.stringify(store.status('public:one',device))).not.toContain(sub.keys.auth);
 expect(store.status('public:two',device)).toMatchObject({subscribed:false});
 expect(()=>store.subscribe('public:two',randomUUID(),sub,'')).toThrow();
 expect(statSync(file).mode&0o777).toBe(0o600);
 store.preferences('public:one',device,{enabled:false});expect(store.status('public:two',device).preferences.enabled).toBe(false);expect(store.activeDevices()).toHaveLength(0);
});
it('fans out a logical event once per subscribed phone and retains its durable queue after reopening',()=>{
 const {store,file}=fixture();for(const owner of ['public:one','public:two'])store.subscribe(owner,randomUUID(),subscription(),'');
 const input=event();expect(store.enqueue(input)).toBe(2);expect(store.enqueue(input)).toBe(0);expect(store.pending(Date.now())).toHaveLength(2);store.close();
 const reopened=new NotificationStore(file);cleanup.push(()=>reopened.close());expect(reopened.pending(Date.now())).toHaveLength(2);
 expect(reopened.pending(Date.now())[0]).not.toHaveProperty('text');
});
it('honors per-phone event switches and session mute without changing other phones',()=>{
 const {store}=fixture(),one=randomUUID(),two=randomUUID(),input=event();store.subscribe('public:one',one,subscription(),'');store.subscribe('public:two',two,subscription(),'');
 store.preferences('public:one',one,{mutedSessions:[input.sessionId]});expect(store.enqueue(input)).toBe(1);
 store.preferences('public:two',two,{completed:false});expect(store.enqueue({...input,key:randomUUID(),runId:randomUUID()})).toBe(0);
});
it.each(['http://web.push.apple.com/x','https://127.0.0.1/x','https://example.org/x','https://web.push.apple.com.evil.test/x','https://user:pass@web.push.apple.com/x','https://web.push.apple.com:8445/x','https://web.push.apple.com/x#fragment'])('rejects arbitrary push endpoints: %s',endpoint=>{expect(()=>parsePushSubscription({...subscription(),endpoint})).toThrow();});
it('accepts standard browser endpoints and rejects malformed encryption keys',()=>{
 const sub=subscription();expect(parsePushSubscription(sub)).toEqual(sub);
 for(const endpoint of ['https://fcm.googleapis.com/fcm/send/fixture','https://updates.push.services.mozilla.com/wpush/v2/fixture'])expect(parsePushSubscription({...sub,endpoint})).toMatchObject({endpoint});
 expect(()=>parsePushSubscription({...sub,keys:{...sub.keys,auth:'invalid'}})).toThrow();expect(()=>parsePushSubscription({...sub,keys:{...sub.keys,p256dh:Buffer.alloc(65).toString('base64url')}})).toThrow();
});
it('prunes expired notification history while retaining running observations and the baseline',()=>{const {store,file}=fixture(),id=randomUUID(),now=Date.now();store.subscribe('public:one',id,subscription(),'');store.enqueue(event());store.saveObservation('notification-baseline',{at:new Date(now).toISOString()});for(const status of ['running','completed'])store.saveObservation('source:'+status,{status,updatedAt:new Date(now).toISOString()});store.prune(now+31*86400000);expect(store.observation('source:running')).not.toBeNull();expect(store.observation('source:completed')).toBeNull();expect(store.observation('notification-baseline')).not.toBeNull();const db=new DatabaseSync(file,{readOnly:true});try{expect(db.prepare('SELECT count(*) AS n FROM jobs').get()!.n).toBe(0);expect(db.prepare('SELECT count(*) AS n FROM events').get()!.n).toBe(0);}finally{db.close();}});
it('rejects an expired browser subscription before storing or sending it',()=>{const {store}=fixture();expect(()=>store.subscribe('public:one',randomUUID(),{...subscription(),expirationTime:Date.now()-1000},'')).toThrow('过期');expect(store.activeDevices()).toEqual([]);});

it('delivers personal reminders only to the selected device, independently of session completions',()=>{
 const {store}=fixture(),owner='public:owner',a=randomUUID(),b=randomUUID();
 store.subscribe(owner,a,subscription(),'');store.subscribe(owner,b,subscription(),'');store.subscribe('public:other',randomUUID(),subscription(),'');
 store.preferences(owner,a,{completed:false});
 const input={...event(),source:'personal' as const,sessionId:'personal-reminders'};
 expect(store.enqueue(input)).toBe(0);
 expect(store.enqueue(input,{owner,deviceId:a})).toBe(1);expect(store.enqueue(input,{owner,deviceId:a})).toBe(0);
 expect(store.pending(Date.now())).toMatchObject([{owner,deviceId:a}]);
});

it('cancels queued reminders and failed delivery retries only on the device that opted out',()=>{
 const {store}=fixture(),owner='public:owner',a=randomUUID(),b=randomUUID();
 for(const deviceId of [a,b])store.subscribe(owner,deviceId,subscription(),'');
 for(const deviceId of [a,a,b])store.enqueue({...event(),source:'personal',sessionId:'personal-reminders'},{owner,deviceId});
 store.enqueue(event(),{owner,deviceId:a});
 const sending=store.pending(Date.now())[0];
 expect(store.claim(sending.id)).toBe(true);
 store.cancelPersonal(owner,a);
 store.retry(sending.id,Date.now());
 const remaining=store.pending(Date.now());
 expect(remaining).toHaveLength(2);
 expect(remaining.filter(job=>job.event.source==='personal')).toMatchObject([{owner,deviceId:b}]);
 expect(remaining.filter(job=>job.event.source!=='personal')).toMatchObject([{owner,deviceId:a}]);
});
