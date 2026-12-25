import {EventEmitter} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {Readable} from 'node:stream';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {MailService} from '../src/server/mail/service';
import {MailOAuth} from '../src/server/mail/oauth';
import type {MailProvider} from '../src/shared/mail';
import type {MailSecret,MailSecretVault} from '../src/server/mail/types';

const state=vi.hoisted(()=>({gate:undefined as Promise<void>|undefined,fail:new Set<string>(),validity:77n,seen:false,idle:true,polls:0,clients:[] as EventEmitter[],online:true,readOnly:false,autoIdle:false,downloads:[] as string[],ranges:[] as string[],ids:[7,2]}));
vi.mock('imapflow',()=>({ImapFlow:class extends EventEmitter{
 capabilities=new Map(state.idle?[['IDLE',true]]:[]);
 options:{disableAutoIdle:boolean};
 mailbox={get uidValidity(){return state.validity},get exists(){return state.ids.length},get uidNext(){return Math.max(...state.ids,0)+1}};
 constructor(options:{disableAutoIdle:boolean}){super();this.options=options;state.autoIdle=!options.disableAutoIdle;}
 async connect(){if(!state.online)throw Error('offline');state.clients.push(this);}
 async logout(){this.close();}
 close(){this.emit('close');}
 async list(){return [{path:'INBOX',name:'Inbox',flags:new Set(),specialUse:'\\Inbox'}];}
 async mailboxOpen(path:string,options:{readOnly:boolean}){state.polls++;state.readOnly=options.readOnly;return this.mailbox;}
 async getMailboxLock(){return {release(){}};}
 async search({uid}:{uid:string}){const [lo,hi]=uid.split(':').map(Number);return state.ids.filter(id=>id>=lo&&id<=hi);}
 async fetchAll(ids:string|number[]){
  if(typeof ids==='string')state.ranges.push(ids);
  return (Array.isArray(ids)?ids:state.ids.slice(0,state.ids.length-parseInt(ids,10)+1)).map(uid=>this.row(uid));
 }
 async fetchOne(uid:string){return this.row(Number(uid));}
 row(uid:number){return {uid,flags:new Set(state.seen?['\\Seen']:[]),size:15,envelope:{subject:'Letter '+uid},bodyStructure:{type:'text/plain',part:'1'}};}
 async download(uid:string,part:string){state.downloads.push(uid);if(state.gate)await state.gate;if(state.fail.has(uid))throw Error('temporary');return {content:Readable.from([Buffer.from('Message '+uid)])};}
}}));
const vault:MailSecretVault={available:async()=>true,get:async()=>({password:'fixture'}),put:async()=>{},replace:async()=>{},remove:async()=>{}};
let service:MailService,dir:string,id:string;
beforeEach(async()=>{
 state.gate=undefined;state.fail.clear();state.idle=true;state.polls=0;state.validity=77n;state.seen=false;state.clients=[];state.online=true;state.downloads=[];state.ranges=[];state.ids=[7,2];
 dir=await mkdtemp(join(tmpdir(),'mail-local-inbox-'));
 service=new MailService({dataDir:dir,vault});
 id=randomUUID();
 await seedAccount('qq');
});
async function seedAccount(provider:MailProvider,oauth=provider==='outlook'){
 // Insert a synthetic previously verified account without exercising SMTP.
 const {MailStore}=await import('../src/server/mail/store');
 const {mailAccountSettings}=await import('../src/server/mail/providers');
 const store=new MailStore(join(dir,'mail'));
 const settings=mailAccountSettings({provider,address:'inbox@example.test',...provider==='custom'?{
  imap:{host:'imap.example.test',port:993,security:'tls'},smtp:{host:'smtp.example.test',port:465,security:'tls'},
 }:{}});
 store.putAccount({...settings,id,credentialId:randomUUID(),createdAt:'',updatedAt:'',authMethod:oauth?'oauth2':'password',revision:1,status:'ready'});
 store.close();
}
afterEach(async()=>{await service.close();await rm(dir,{force:true,recursive:true});});
it('resumes after a temporary OAuth failure, then pauses on invalid_grant without losing the saved inbox',async()=>{
 await service.close();
 await seedAccount('gmail',true);
 let value:MailSecret={oauth:{provider:'google',accessToken:'expired',refreshToken:'fixture',expiresAt:0,scope:'https://mail.google.com/'}};
 const oauthVault:MailSecretVault={...vault,get:async()=>value,replace:async(_,updated)=>{value=updated;}};
 const oauth=new MailOAuth({vault:oauthVault,config:{googleClientId:'fixture'},onConnected:()=>{throw Error('unexpected login');}});
 const fetch=vi.fn().mockRejectedValueOnce(Error('offline'))
  .mockResolvedValueOnce(Response.json({access_token:'fresh',expires_in:3600,token_type:'Bearer'}))
  .mockImplementation(async()=>Response.json({error:'invalid_grant',error_description:'private-token'},{status:400}));
 vi.stubGlobal('fetch',fetch);
 vi.useFakeTimers();
 try{
  service=new MailService({dataDir:dir,vault:oauthVault,oauth});
  const changed=vi.fn();service.startInboxSync(changed);
  await vi.advanceTimersByTimeAsync(0);
  expect(await service.accounts()).toMatchObject([{status:'ready',sync:{state:'retrying'}}]);
  await vi.advanceTimersByTimeAsync(5000);
  await vi.waitFor(()=>expect(state.downloads).toHaveLength(2));
  await vi.advanceTimersByTimeAsync(1000);
  expect(await service.accounts()).toMatchObject([{status:'ready',sync:{state:'ready'},inboxSummary:{bodyCount:2}}]);
  const [folder]=await service.folders(id);
  const [row]=(await service.messages(id,{folderId:folder.id})).items;
  value.oauth!.expiresAt=0;
  state.clients[0].emit('close');
  await vi.advanceTimersByTimeAsync(0);
  changed.mockClear();
  await vi.advanceTimersByTimeAsync(5000);
  const [account]=await service.accounts();
  expect(account.status).toBe('needs-login');
  expect(account.sync).toBeUndefined();
  expect(changed).toHaveBeenCalledOnce();
  expect(JSON.stringify(account)).not.toContain('private-token');
  await vi.advanceTimersByTimeAsync(600_000);
  await expect(service.message(id,folder.id,row.id)).resolves.toMatchObject({text:'Message 7'});
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(changed).toHaveBeenCalledOnce();
  value={oauth:{...value.oauth!,refreshToken:'renewed-grant',accessToken:'restored',expiresAt:Date.now()+3_600_000}};
  await vi.advanceTimersByTimeAsync(300_000);
  expect(await service.accounts()).toMatchObject([{status:'ready',sync:{state:'ready'},inboxSummary:{bodyCount:2}}]);
  expect(changed).toHaveBeenCalledTimes(2);
  expect(fetch).toHaveBeenCalledTimes(3);
 }finally{await service.close();vi.useRealTimers();vi.unstubAllGlobals();}
});
it('serves the latest 20 from the host inbox then continues by UID without a gap or extra first-page connection',async()=>{
 state.ids=Array.from({length:45},(_,i)=>55-i);
 service.startInboxSync(vi.fn());
 const [folder]=await service.folders(id);
 const input={folderId:folder.id,limit:20,query:''};
 const first=await service.messages(id,input);
 expect(first).toMatchObject({source:'cache',hostStored:true});
 expect(first.items).toHaveLength(20);
 expect(state.clients).toHaveLength(1);
 expect(state.ranges).toEqual(['26:*']);
 expect((await service.messages(id,{folderId:folder.id})).items).toEqual(first.items);
 const second=await service.messages(id,{...input,cursor:first.cursor!});
 expect(second.items).toHaveLength(20);
 const third=await service.messages(id,{...input,cursor:second.cursor!});
 expect(third.cursor).toBeNull();
 expect([...first.items,...second.items,...third.items].map(m=>m.subject)).toEqual(state.ids.map(uid=>'Letter '+uid));
});

it('keeps all 30 cached rows offline when the new reader requests 20, including the old continuation',async()=>{
 service.startInboxSync(vi.fn());
 const [folder]=await service.folders(id);
 await service.close();
 const {MailStore}=await import('../src/server/mail/store');
 const store=new MailStore(join(dir,'mail'));
 const account=store.assertAccount(id),saved=store.inbox(account)!;
 const items=Array.from({length:30},(_,i)=>({...saved.page.items[0],id:'legacy-'+i}));
 store.putInbox(account,{...saved,page:{...saved.page,items,cursor:'old-provider-cursor'}});
 for(const index of [0,19,20])store.putInboxBody(account,{...items[index],text:'Cached',attachments:[]});
 store.close();
 state.online=false;
 service=new MailService({dataDir:dir,vault});
 service.startInboxSync(vi.fn());
 const input={folderId:folder.id,limit:20};
 const first=await service.messages(id,input);
 expect(await service.accounts()).toMatchObject([{inboxSummary:{bodyCount:2,bodyTotal:20}}]);
 expect(first.items).toEqual(items.slice(0,20));
 expect(first.cursor).toBeTruthy();
 expect(first.cursor).not.toBe('old-provider-cursor');
 const second=await service.messages(id,{...input,cursor:first.cursor!});
 expect(second).toMatchObject({source:'cache',hostStored:true,cursor:'old-provider-cursor',items:items.slice(20)});
 expect((await service.messages(id,{...input,limit:30})).items).toEqual(items);
 await expect(service.messages(id,{...input,folderId:'wrong-folder',cursor:first.cursor!})).rejects.toMatchObject({status:409});
});

it('keeps one read-only connection, coalesces duplicate events and reopens host inbox and bodies while the provider is offline',async()=>{
 const changed=vi.fn();
 let release!:()=>void;
 state.gate=new Promise<void>(resolve=>{release=resolve;});
 service.startInboxSync(changed);
 service.startInboxSync(changed);
 const [folderBefore]=await service.folders(id);
 const initial=(await service.accounts())[0].inboxSummary!;
 release();
 expect(initial).toMatchObject({folderId:folderBefore.id,bodyCount:0,indexRevision:expect.any(String)});
 await vi.waitFor(()=>expect(state.downloads).toEqual(['7','2']));
 expect((await service.accounts())[0].inboxSummary).toMatchObject({bodyCount:2,indexRevision:initial.indexRevision});
 expect(state.clients).toHaveLength(1);
 expect(state.readOnly&&state.autoIdle).toBe(true);
 expect(changed).toHaveBeenCalledTimes(1);
 state.ids.unshift(24);
 state.clients[0].emit('exists');state.clients[0].emit('exists');
 await vi.waitFor(()=>expect(state.downloads).toEqual(['7','2','24']));
 expect((await service.accounts())[0].inboxSummary!.indexRevision).not.toEqual(initial.indexRevision);
 expect(changed).toHaveBeenCalledTimes(2);
 expect(state.clients).toHaveLength(1);
 await service.close();
 state.online=false;
 service=new MailService({dataDir:dir,vault});
 service.startInboxSync(changed);
 const [folder]=await service.folders(id);
 const page=await service.messages(id,{folderId:folder.id,limit:30,query:''});
 expect(page.items.map(m=>m.subject)).toEqual(['Letter 24','Letter 7','Letter 2']);
 expect(page.source).toBe('cache');
 expect(await service.message(id,folder.id,page.items[0].id)).toMatchObject({text:'Message 24',unread:true});
 await expect(service.message(id,folder.id,page.items[0].id,true)).rejects.toThrow();
 await service.removeAccount(id);
 await expect(service.message(id,folder.id,page.items[0].id)).rejects.toMatchObject({status:404});
});

it('shares the initial connection with a concurrent front-end load and preserves UID generations',async()=>{
 const changed=vi.fn();
 service.startInboxSync(changed);
 const [folder]=await service.folders(id);
 expect(state.clients).toHaveLength(1);
 const page=await service.messages(id,{folderId:folder.id});
 expect(page.items[0].unread).toBe(true);
 await vi.waitFor(()=>expect(state.downloads).toHaveLength(2));
 state.seen=true;
 state.clients[0].emit('flags');
 await vi.waitFor(()=>expect(changed).toHaveBeenCalledTimes(2));
 expect((await service.message(id,folder.id,page.items[0].id)).unread).toBe(false);
 expect(state.downloads).toHaveLength(2);
 state.validity++;
 state.clients[0].emit('exists');
 await vi.waitFor(()=>expect(state.downloads).toHaveLength(4));
 expect((await service.messages(id,{folderId:folder.id})).items[0].id).not.toBe(page.items[0].id);
 state.ids=[];
 state.clients[0].emit('expunge');
 await vi.waitFor(()=>expect(changed).toHaveBeenCalledTimes(4));
 expect((await service.messages(id,{folderId:folder.id})).items).toHaveLength(0);
 await service.removeAccount(id);
 expect(state.clients[0].listenerCount('exists')).toBe(0);
});
it('backs off one lost session, catches up after reconnect and tears down recurring work',async()=>{
 const changed=vi.fn();
 service.startInboxSync(changed);
 await vi.waitFor(()=>expect(state.downloads).toHaveLength(2));
 vi.useFakeTimers();
 try{
  state.clients[0].emit('close');
  state.ids.unshift(50);
  await vi.advanceTimersByTimeAsync(4_999);
  expect(state.clients).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(state.clients).toHaveLength(2);
  expect(state.downloads).toEqual(['7','2','50']);
  expect(changed).toHaveBeenCalledTimes(3); // first sync, interruption, recovered inbox
  await service.close();
  await vi.advanceTimersByTimeAsync(600_000);
  expect(state.clients).toHaveLength(2);
  expect(vi.getTimerCount()).toBe(0);
 }finally{vi.useRealTimers();}
});

it('re-examines an empty non-IDLE mailbox after one minute, picking up changes without unsolicited EXISTS',async()=>{
 state.idle=false;state.ids=[];
 const changed=vi.fn();
 vi.useFakeTimers();
 try{
  service.startInboxSync(changed);
  await vi.advanceTimersByTimeAsync(0);
  expect(changed).toHaveBeenCalledTimes(1);
  state.ids=[78];
  await vi.advanceTimersByTimeAsync(59_999);
  expect(state.polls).toBe(1);
  await vi.advanceTimersByTimeAsync(1);
  await vi.waitFor(()=>expect(state.downloads).toEqual(['78']));
  expect(state.polls).toBe(2);
  expect(state.clients).toHaveLength(1);
  expect(changed).toHaveBeenCalledTimes(2);
 }finally{vi.useRealTimers();}
});
it('reports a bounded retry time without exposing provider errors and clears it even when the recovered inbox is unchanged',async()=>{
 const {ProtocolInbox}=await import('../src/server/mail/protocol-inbox');
 const {MailStore}=await import('../src/server/mail/store');
 const {createMailTransport}=await import('../src/server/mail/transports');
 const store=new MailStore(join(dir,'mail'));
 const transport=createMailTransport(),changed=vi.fn();
 const observer=new ProtocolInbox(store,transport,async account=>({account,secret:{password:'fixture'}}),work=>work(),changed);
 const account=store.assertAccount(id);
 vi.useFakeTimers();
 try{
  observer.start(account);
  expect(observer.status(id)).toEqual({state:'starting'});
  await vi.waitFor(()=>expect(state.downloads).toHaveLength(2));
  expect(observer.status(id)).toEqual({state:'ready'});
  state.online=false;
  state.clients[0].emit('close');
  await vi.advanceTimersByTimeAsync(0);
  expect(observer.status(id)).toEqual({state:'retrying',retryAt:new Date(Date.now()+5_000).toISOString()});
  expect(changed).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(observer.status(id)).toEqual({state:'retrying',retryAt:new Date(Date.now()+10_000).toISOString()});
  expect(changed).toHaveBeenCalledTimes(3);
  state.online=true;
  await vi.advanceTimersByTimeAsync(10_000);
  expect(observer.status(id)).toEqual({state:'ready'});
  expect(changed).toHaveBeenCalledTimes(4);
  expect(state.downloads).toHaveLength(2);
  observer.stop(id);
  expect(observer.status(id)).toBeUndefined();
 }finally{observer.close();await transport.close();store.close();vi.useRealTimers();}
});

it.each(['qq','gmail','exmail','custom'] as const)('syncs all 20 %s bodies without waiting for the next poll and retries only failed downloads',async provider=>{
 if(provider!=='qq')await seedAccount(provider);
 state.ids=Array.from({length:20},(_,i)=>40-i);
 const ids=state.ids.map(String);
 for(const uid of ids.slice(0,5))state.fail.add(uid);
 vi.useFakeTimers();
 try{
  service.startInboxSync(vi.fn());
  await vi.waitFor(()=>expect(state.downloads).toHaveLength(20));
  expect(state.downloads).toEqual(ids);
  state.fail.clear();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(state.downloads).toEqual([...ids,...ids.slice(0,5)]);
  expect(state.clients).toHaveLength(1);
  expect(state.readOnly).toBe(true);
  await service.close();
  state.online=false;
  service=new MailService({dataDir:dir,vault});
  service.startInboxSync(vi.fn());
  const [folder]=await service.folders(id);
  const page=await service.messages(id,{folderId:folder.id});
  expect(page.items).toHaveLength(20);
  for(const [i,item] of page.items.entries())
   expect(await service.message(id,folder.id,item.id)).toMatchObject({text:'Message '+ids[i],unread:true});
 }finally{vi.useRealTimers();}
});
it.each(['gmail','qq'] as const)('prioritizes an arriving %s letter over failed downloads without retrying on every EXISTS',async provider=>{
 if(provider!=='qq')await seedAccount(provider);
 state.fail.add('7');
 vi.useFakeTimers();
 try{
  service.startInboxSync(vi.fn());
  await vi.waitFor(()=>expect(state.downloads).toHaveLength(2));
  state.ids.unshift(8);
  state.clients[0].emit('exists');
  await vi.advanceTimersByTimeAsync(0);
  expect(state.downloads).toEqual(['7','2','8']);
  state.fail.clear();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(state.downloads).toEqual(['7','2','8','7']);
 }finally{vi.useRealTimers();}
});

it('coalesces committed body progress and reports completion after a retry without a new arrival',async()=>{
 state.ids=Array.from({length:20},(_,i)=>40-i);
 state.fail.add('31');
 const changed=vi.fn();
 vi.useFakeTimers();
 try{
  service.startInboxSync(changed);
  await vi.waitFor(()=>expect(state.downloads).toHaveLength(20));
  await vi.advanceTimersByTimeAsync(2000);
  expect(await service.accounts()).toMatchObject([{inboxSummary:{bodyCount:19,bodyTotal:20,recent:20,unread:20}}]);
  expect(changed).toHaveBeenCalledTimes(2); // Index, then one update for the batch.
  state.fail.clear();
  await vi.advanceTimersByTimeAsync(31_000);
  expect(await service.accounts()).toMatchObject([{inboxSummary:{bodyCount:20,bodyTotal:20}}]);
  expect(changed).toHaveBeenCalledTimes(3);
  await service.close();
  expect(vi.getTimerCount()).toBe(0);
 }finally{vi.useRealTimers();}
});

it('polls all 20 Outlook bodies read-only, shares an in-flight click, and saves new arrivals before retrying a failure',async()=>{
 await service.close();
 await seedAccount('outlook');
 const oauthVault:MailSecretVault={...vault,get:async()=>({oauth:{provider:'microsoft',accessToken:'fixture',refreshToken:'',expiresAt:Date.now()+60_000,scope:''}})};
 const rows=Array.from({length:20},(_,i)=>({id:String(40-i),isRead:false,hasAttachments:true}));
 const ids=rows.map(row=>row.id),attempts:string[]=[],unexpected:string[]=[];
 let inboxLookups=0;
 let release!:()=>void;
 const gate=new Promise<void>(resolve=>{release=resolve;});
 vi.stubGlobal('fetch',async(raw:string,init:RequestInit)=>{
  const {pathname,searchParams}=new URL(raw);
  if(init.method&&init.method!=='GET'||pathname.includes('/$value')||searchParams.has('$expand'))unexpected.push(raw);
  if(pathname.endsWith('/mailFolders/inbox')){inboxLookups++;return Response.json({id:'primary'});}
  if(pathname.endsWith('/mailFolders'))return Response.json({value:[{id:'custom',displayName:'Inbox'},{id:'primary',displayName:'收件箱',unreadItemCount:52}]});
  if(!pathname.includes('/mailFolders/primary/messages'))unexpected.push(raw);
  if(pathname.endsWith('/messages')&&searchParams.get('$top')==='20')return Response.json({value:rows});
  if(pathname.endsWith('/attachments')){
   if(searchParams.get('$select')?.includes('contentBytes'))unexpected.push(raw);
   return Response.json({value:[{id:'a',name:'sample.pdf',contentType:'application/pdf',size:42}]});
  }
  const row=rows.find(r=>pathname.endsWith('/messages/'+r.id));
  if(!row){unexpected.push(raw);return new Response(null,{status:404});}
  attempts.push(row.id);
  if(row.id==='40')await gate;
  if(row.id==='37'&&attempts.filter(uid=>uid==='37').length===1)return new Response(null,{status:503});
  return Response.json({...row,body:{contentType:'text',content:'Body '+row.id}});
 });
 vi.useFakeTimers();
 try{
  service=new MailService({dataDir:dir,vault:oauthVault});
  service.startInboxSync(vi.fn());
  const folder=(await service.folders(id)).find(f=>f.role==='inbox')!;
  const first=await service.messages(id,{folderId:folder.id});
  const opening=service.message(id,folder.id,first.items[0].id);
  await vi.advanceTimersByTimeAsync(0);
  release();
  expect(await opening).toMatchObject({text:'Body 40',unread:true});
  await vi.advanceTimersByTimeAsync(1000);
  expect(attempts).toEqual(ids);
  expect(await service.accounts()).toMatchObject([{inboxSummary:{bodyCount:19,bodyTotal:20,unread:52}}]);
  rows.pop();rows.unshift({id:'41',isRead:false,hasAttachments:true});
  await vi.advanceTimersByTimeAsync(60_000);
  expect(attempts).toEqual([...ids,'41','37']);
  expect(unexpected).toEqual([]);
  expect(inboxLookups).toBe(1);
  await service.close();
  vi.stubGlobal('fetch',async()=>{throw Error('offline');});
  service=new MailService({dataDir:dir,vault:oauthVault});
  service.startInboxSync(vi.fn());
  const page=await service.messages(id,{folderId:folder.id});
  expect(page.items).toHaveLength(20);
  expect(await service.accounts()).toMatchObject([{inboxSummary:{bodyCount:20,bodyTotal:20}}]);
  for(const [i,item] of page.items.entries())
   expect(await service.message(id,folder.id,item.id)).toMatchObject({text:'Body '+rows[i].id,unread:true,attachments:[{name:'sample.pdf'}]});
 }finally{release();await service.close();vi.useRealTimers();vi.unstubAllGlobals();}
});

it('shares an in-flight arrival with an immediate click on the same QQ message',async()=>{
 let finish!:()=>void;
 state.gate=new Promise<void>(resolve=>{finish=resolve;});
 service.startInboxSync(vi.fn());
 try{
  const [folder]=await service.folders(id);
  const {items}=await service.messages(id,{folderId:folder.id});
  await vi.waitFor(()=>expect(state.downloads).toEqual(['7']));
  const opening=service.message(id,folder.id,items[0].id);
  await new Promise(resolve=>setImmediate(resolve));
  finish();
  expect(await opening).toMatchObject({text:'Message 7',unread:true});
  expect(state.clients).toHaveLength(1);
  expect(state.downloads.filter(uid=>uid==='7')).toHaveLength(1);
 }finally{finish();}
});
