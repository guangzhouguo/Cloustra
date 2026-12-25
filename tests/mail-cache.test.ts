import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {MailService} from '../src/server/mail/service';
import type {MailSecret,MailSecretVault,MailTransport} from '../src/server/mail/types';
let dir:string,service:MailService,vault:MailSecretVault,transport:MailTransport,id:string,tag:string,calls:number;
beforeEach(async()=>{
 vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2026-11-08T00:00:00Z'));dir=await mkdtemp(join(tmpdir(),'mail-cache-'));const values=new Map<string,MailSecret>();tag='old';calls=0;
 vault={available:async()=>true,get:async id=>values.get(id)!,put:async(id,value)=>{values.set(id,value);},replace:async(id,value)=>{values.set(id,value);},remove:async id=>{values.delete(id);}};
 transport={verify:async()=>{},folders:async()=>{calls++;return [{id:'inbox',name:tag,path:'INBOX',role:'inbox'}];},messages:async()=>{calls++;return {items:[],cursor:null,source:'server',syncedAt:tag};},message:async()=>{calls++;return {id:'message',folderId:'inbox',subject:tag,from:[],to:[],date:null,unread:false,flagged:false,hasAttachments:false,size:3,text:tag,attachments:[]};},attachment:async()=>{throw Error('unused');},flags:async()=>{},send:async(_c,input)=>({messageId:input.messageId}),close:async()=>{}};
 service=new MailService({dataDir:dir,vault,transport});id=(await service.connect({requestId:randomUUID(),input:{provider:'qq',address:'fixture@qq.com'},password:'synthetic-only'})).id;
});
afterEach(async()=>{await service.close();vi.useRealTimers();await rm(dir,{recursive:true,force:true});});
it('revalidates folder, list and body caches after 30 seconds without extending age on reads',async()=>{
 await service.folders(id);await service.messages(id,{folderId:'inbox'});await service.message(id,'inbox','message');expect(calls).toBe(3);
 tag='new';vi.setSystemTime(new Date('2026-11-08T00:00:29.999Z'));expect((await service.folders(id))[0].name).toBe('old');expect((await service.messages(id,{folderId:'inbox'})).source).toBe('cache');expect((await service.message(id,'inbox','message')).text).toBe('old');expect(calls).toBe(3);
 vi.setSystemTime(new Date('2026-11-08T00:00:30Z'));expect((await service.folders(id))[0].name).toBe('new');expect((await service.messages(id,{folderId:'inbox'})).source).toBe('server');expect((await service.message(id,'inbox','message')).text).toBe('new');expect(calls).toBe(6);
});
it('expires persisted cache across restarts and honours explicit refresh before expiry',async()=>{
 await service.message(id,'inbox','message');await service.close();tag='new';vi.setSystemTime(new Date('2026-11-08T00:00:31Z'));service=new MailService({dataDir:dir,vault,transport});expect((await service.message(id,'inbox','message')).text).toBe('new');tag='refreshed';expect((await service.message(id,'inbox','message',true)).text).toBe('refreshed');expect(calls).toBe(3);
});
it('does not consider future-dated cache fresh after a clock correction',async()=>{
 await service.message(id,'inbox','message');tag='new';vi.setSystemTime(new Date('2026-11-07T00:00:00Z'));expect((await service.message(id,'inbox','message')).text).toBe('new');expect(calls).toBe(2);
});
it('revalidates invalid persisted timestamps for folders, lists and bodies',async()=>{
 await service.folders(id);await service.messages(id,{folderId:'inbox'});await service.message(id,'inbox','message');await service.close();
 const db=new DatabaseSync(join(dir,'mail','mail.sqlite'));
 try{db.prepare('UPDATE mail_cache SET saved=?').run('invalid timestamp');}finally{db.close();}
 service=new MailService({dataDir:dir,vault,transport});tag='new';
 expect((await service.folders(id))[0].name).toBe('new');expect((await service.messages(id,{folderId:'inbox'})).source).toBe('server');expect((await service.message(id,'inbox','message')).text).toBe('new');expect(calls).toBe(6);
});
it('propagates revalidation failures instead of returning expired cached data',async()=>{
 await service.folders(id);await service.messages(id,{folderId:'inbox'});await service.message(id,'inbox','message');
 vi.setSystemTime(new Date('2026-11-08T00:00:30Z'));
 const unavailable=async()=>{throw Error('synthetic provider unavailable');};transport.folders=unavailable;transport.messages=unavailable;transport.message=unavailable;
 await expect(service.folders(id)).rejects.toThrow('synthetic provider unavailable');
 await expect(service.messages(id,{folderId:'inbox'})).rejects.toThrow('synthetic provider unavailable');
 await expect(service.message(id,'inbox','message')).rejects.toThrow('synthetic provider unavailable');
});

it.each(['success','failure'] as const)('invalidates pre-mutation folder/list/body reads and cached results on flags %s',async outcome=>{
 let release!:()=>void;const gate=new Promise<void>(r=>release=r),started=new Set<string>();let unread=true;
 const snapshot=()=>({id:'message',folderId:'inbox',subject:'test',from:[],to:[],date:null,unread,flagged:false,hasAttachments:false,size:3,text:'body',attachments:[]});
 transport.folders=async()=>{const value=[{id:'inbox',name:'Inbox',path:'INBOX',role:'inbox' as const,unread:unread?1:0}];started.add('folders');await gate;return value;};
 transport.messages=async()=>{const value={items:[snapshot()],cursor:null,source:'server' as const,syncedAt:new Date().toISOString()};started.add('list');await gate;return value;};
 transport.message=async()=>{const value=snapshot();started.add('body');await gate;return value;};
 const reads=[service.folders(id),service.messages(id,{folderId:'inbox'}),service.message(id,'inbox','message')].map(p=>p.then(value=>({value}),error=>({error})));
 await vi.waitFor(()=>expect(started.size).toBe(3));const revision=(await service.accounts())[0].revision;
 transport.flags=async()=>{unread=false;if(outcome==='failure')throw Error('uncertain mutation');};
 try{await service.flags(id,'inbox','message',{unread:false});}catch{expect(outcome).toBe('failure');}finally{release();}
 for(const read of reads)expect(await read).toMatchObject({error:{status:409}});
 expect((await service.accounts())[0].revision).toBe(revision);
 expect((await service.folders(id))[0].unread).toBe(0);expect((await service.messages(id,{folderId:'inbox'})).items[0].unread).toBe(false);expect((await service.message(id,'inbox','message')).unread).toBe(false);
 expect((await service.messages(id,{folderId:'inbox'})).source).toBe('cache');
});
it('rejects cache reads while flags are pending and invalidates on uncertain send',async()=>{
 await service.folders(id);await service.messages(id,{folderId:'inbox'});await service.message(id,'inbox','message');
 let release!:()=>void,started=false;transport.flags=async()=>{started=true;await new Promise<void>(r=>release=r);};
 const mutation=service.flags(id,'inbox','message',{unread:false});await vi.waitFor(()=>expect(started).toBe(true));
 try{for(const read of [()=>service.folders(id),()=>service.messages(id,{folderId:'inbox'}),()=>service.message(id,'inbox','message')])await expect(read()).rejects.toMatchObject({status:409});}finally{release();await mutation;}
 await service.folders(id);transport.send=async()=>{tag='after-send';throw Error('uncertain');};
 const draft=service.saveDraft({accountId:id,to:'someone@example.test',subject:'test',text:'test'}),preview=await service.previewSend(draft.id);
 expect((await service.send(draft.id,{requestId:randomUUID(),revision:draft.revision,confirmationHash:preview.confirmationHash})).status).toBe('uncertain');
 expect((await service.folders(id))[0].name).toBe('after-send');
});
