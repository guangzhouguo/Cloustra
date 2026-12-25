import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {mkdtempSync,rmSync,statSync,symlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {tmpdir} from 'node:os';
import {WebArchive} from '../src/server/mail/web-archive';
import {createMailHandlers} from '../src/server/remote/mail';
import {createRemoteDispatcher} from '../src/server/remote/dispatcher';
import {executableHandlers} from '../src/server/remote/domain';
import {matchRemoteCall} from '../src/shared/remote/registry';
import type {RemoteContext} from '../src/server/remote/types';
import type {MailService} from '../src/server/mail/service';

const summary={key:'qq-test-one',subject:'Example',from:'Someone',date:'周一'};
const rows=[{...summary,preview:'Short',unread:true,hasAttachments:false}];
const message={...summary,text:'Longer plain text',attachments:['some-file.zip']};
const input={address:'User@example.test',provider:'qq' as const,folder:'收件箱' as const,total:1220,rows,message};
const context:RemoteContext={accessMode:'public',csrfToken:'example',assertAuthorized(){},signal:new AbortController().signal};
let directory:string,archive:WebArchive;
beforeEach(()=>{directory=mkdtempSync(join(tmpdir(),'mail-web-db-'));archive=new WebArchive(directory);});
afterEach(()=>{archive.close();rmSync(directory,{recursive:true,force:true});});
const changed=vi.fn();
it.each([false,true])('does not undo a newer unread=%s inbox observation when an old body arrives',unread=>{
 const {id}=archive.save({...input,message:undefined,rows:[{...rows[0],unread}]});
 archive.save({...input,rows:[{...rows[0],unread:!unread}]});
 expect(archive.recentUnread(id)).toBe(Number(unread));
 expect(archive.message(id,summary.key)).toEqual(message);
 archive.save({...input,message:undefined,rows:[{...rows[0],unread:!unread}]});
 expect(archive.recentUnread(id)).toBe(Number(!unread));
});
function execute(){
 const service={webArchive:archive,accounts:async()=>[],mailboxChanged:changed} as unknown as MailService;
 return createRemoteDispatcher(executableHandlers(createMailHandlers(service)));
}
it('serves cached webmail from another authorized session after a restart, without adding protocol accounts',async()=>{
 changed.mockClear();
 const save=await execute()(matchRemoteCall('POST','/api/mail/web-rooms',input)!,context);
 expect(save).toMatchObject({status:200,body:{provider:'qq',id:expect.any(String),updatedAt:expect.any(Number)}});
 if(save.kind!=='json')throw Error('Expected JSON');
 const id=(save.body as {id:string}).id;
 expect(changed).toHaveBeenCalledTimes(1);
 archive.close();
 if(process.platform!=='win32')expect(statSync(join(directory,'web-archive.sqlite')).mode&0o077).toBe(0);
 archive=new WebArchive(directory);
 const browser={...context,csrfToken:'different',accessMode:'remote' as const};
 const path='/api/mail/web-rooms/'+id;
 const dispatch=execute(),get=(url:string)=>dispatch(matchRemoteCall('GET',url)!,browser);
 expect(await get('/api/mail/accounts')).toMatchObject({body:{accounts:[],webRooms:[{id,unread:1}]}});
 const listing=await get(path);
 expect(listing).toMatchObject({body:{rows,total:1220,saved:[summary.key]},httpHeaders:{'Cache-Control':'private, no-store'}});
 expect(JSON.stringify(listing)).not.toContain(message.text);
 expect(await get(path+'/messages/'+summary.key)).toMatchObject({status:200,body:message});
 await dispatch(matchRemoteCall('DELETE',path,{})!,browser);
 expect(changed).toHaveBeenCalledTimes(2);
 expect(await get(path+'/messages/'+summary.key)).toMatchObject({status:404});
 expect(await get('/api/mail/accounts')).toMatchObject({body:{webRooms:[]}});
});
it('prevents stale or cross-account bodies on reused web row keys and keeps a unique room',()=>{
 const {id}=archive.save(input);
 const other=archive.save({...input,address:'other@example.test',message:undefined});
 expect(other.id).not.toBe(id);
 expect(archive.read(other.id).saved).toEqual([]);
 expect(()=>archive.message(other.id,message.key)).toThrow();
 expect(archive.save({...input,address:input.address.toLowerCase(),message:undefined}).id).toBe(id);
 expect(archive.message(id,message.key)).toEqual(message);
 archive.save({...input,rows:[{...rows[0],preview:'Changed'}],message:undefined});
 expect(archive.read(id).saved).toEqual([]);
 expect(()=>archive.message(id,message.key)).toThrow();
});
it('does not accept credentials, foreign keys, ambiguous rows or arbitrary HTML in place of text',async()=>{
 const dispatch=execute();
 for(const bad of [{url:'https://example.test/'},{cookies:'secret'},{provider:'gmail'},{rows:[...rows,...rows]},
    {older:'yes'},{rows:Array(101).fill(rows[0])},{message:{...message,key:'qq-wrong-key'}},{message:{...message,from:'another'}},
    {message:{...message,html:'<script>bad()</script>'}},{message:{...message,text:' '.repeat(15)}}]){
  const reply=await dispatch({operation:'mail.webSave',params:{},query:{},body:{...input,...bad}},context);
  expect(reply.status).toBe(400);
 }
 expect(archive.list()).toEqual([]);
});
it('denies revoked access before writing and reading',async()=>{
 const denied={...context,assertAuthorized(){throw Object.assign(Error('Access denied'),{status:403});}};
 const dispatch=execute();
 expect(await dispatch(matchRemoteCall('POST','/api/mail/web-rooms',input)!,denied)).toMatchObject({status:403});
 expect(archive.list()).toEqual([]);
 const room=archive.save(input);
 const call=matchRemoteCall('GET','/api/mail/web-rooms/'+room.id+'/messages/'+message.key)!;
 const reply=await dispatch(call,denied);
 expect(reply.status).toBe(403);
 expect(JSON.stringify(reply)).not.toContain(message.text);
});
it.skipIf(process.platform==='win32')('rejects an archive symlink',()=>{
 const temp=join(directory,'second');
 const victim=join(directory,'target');
 writeFileSync(victim,'',{mode:0o600});
 const folder=mkdtempSync(temp);
 symlinkSync(victim,join(folder,'web-archive.sqlite'));
 const other=new WebArchive(folder);
 try{expect(()=>other.list()).toThrow();}finally{other.close();}
});
it('keeps a previously downloaded older page on a partial first-page refresh, then drops it on an authoritative deletion',()=>{
 const newer={...rows[0],key:'qq-test-two',subject:'New'};
 const {id}=archive.save({...input,rows:[newer,...rows]});
 archive.save({...input,rows:[newer],message:undefined});
 expect(archive.read(id).rows).toEqual([newer,...rows]);
 expect(archive.message(id,message.key)).toEqual(message);
 archive.save({...input,rows:[newer],message:undefined,total:1});
 expect(archive.read(id).rows).toEqual([newer]);
 expect(()=>archive.message(id,message.key)).toThrow();
});
const batch=(start:number,length:number)=>Array.from({length},(_,n)=>({...rows[0],key:'qq-test-'+(start+n),subject:'Row '+(start+n)}));
const page=(start:number,count:number,older=false)=>({...input,rows:batch(start,count),older,message:undefined});
it('paginates by indexed room-bound cursors past 100 and holds the boundary across new deliveries',async()=>{
 const dispatch=execute();
 const {id}=archive.save(page(1,75));
 const url='/api/mail/web-rooms/'+id;
 expect(await dispatch(matchRemoteCall('POST','/api/mail/web-rooms',page(65,65,true))!,context)).toMatchObject({status:200});
 const first=archive.read(id);
 expect(first).toMatchObject({stored:129,rows:batch(1,20),total:1220,nextCursor:expect.any(String)});
 expect(JSON.stringify(first.nextCursor)).not.toMatch(/Row|user|example|@/i);
 const cursor=encodeURIComponent(first.nextCursor!);
 const other=archive.save({...page(1,75),address:'different@example.test'});
 expect(await dispatch(matchRemoteCall('GET','/api/mail/web-rooms/'+other.id+'?cursor='+cursor)!,context)).toMatchObject({status:409});
 archive.save({...page(0,25),total:1221});
 expect(await dispatch(matchRemoteCall('GET',url+'?cursor='+cursor)!,context)).toMatchObject({status:200,
  body:{rows:batch(21,20),stored:130,total:1221},httpHeaders:{'Cache-Control':'private, no-store'}});
 let next=first.nextCursor;
 const received=[...first.rows];
 while(next&&received.length<150){
  const part=archive.read(id,next);
  expect(part.rows.length).toBeLessThanOrEqual(20);
  received.push(...part.rows);next=part.nextCursor;
 }
 expect(next).toBeUndefined();
 expect(received).toEqual(batch(1,129));
 archive.save({...page(0,0),total:0});
 expect(archive.read(id)).toMatchObject({stored:0,rows:[],saved:[],total:0});
 expect(await dispatch(matchRemoteCall('GET',url+'?cursor='+cursor)!,context)).toMatchObject({status:409});
});
it('retains partial batches and attaches a body to its existing page without moving the row',()=>{
 const {id}=archive.save(input);
 const head=batch(0,20);
 archive.save({...input,rows:head,total:undefined,message:undefined});
 expect(archive.read(id).rows).toEqual(head);
 expect(archive.message(id,message.key)).toEqual(message);
 archive.save(page(20,90,true));
 archive.save({...input,total:undefined});
 archive.save(page(0,20));
 const first=archive.read(id);
 expect(first).toMatchObject({stored:111,rows:head,saved:[]});
 expect(archive.read(id,first.nextCursor)).toMatchObject({saved:[summary.key],rows:[...rows,...batch(20,19)]});
 archive.save({...input,rows:[{...rows[0],preview:'Reused'}],older:true,message:undefined});
 expect(()=>archive.message(id,message.key)).toThrow();
 expect(archive.read(id).rows).toEqual(head);
});
it('invalidates cursors and late body responses when a provider reuses a key for a different letter',async()=>{
 const {id}=archive.save(page(1,30));
 const before=archive.read(id);
 const old=before.rows.at(-1)!;
 const replacement={...old,preview:'Different letter'};
 archive.save({...page(1,20),rows:[...before.rows.slice(0,19),replacement]});
 expect(()=>archive.read(id,before.nextCursor)).toThrow();
 const response=await execute()(matchRemoteCall('POST','/api/mail/web-rooms',{
  ...input,rows:[old],message:{...message,key:old.key,subject:old.subject},
 })!,context);
 expect(response.status).toBe(409);
 const refreshed=archive.read(id);
 expect(refreshed.rows.at(-1)).toEqual(replacement);
 expect(refreshed.saved).toEqual([]);
 expect(archive.read(id,refreshed.nextCursor).rows).toEqual(batch(21,10));
});
it('upgrades the 1.2.92 archive in place and maintains counts after a restart',()=>{
 const file=join(directory,'web-archive.sqlite');
 writeFileSync(file,'',{mode:0o600});
 const db=new DatabaseSync(file);
 const id='22222222-2222-4222-8222-222222222222';
 try{
  db.exec(`CREATE TABLE rooms(id TEXT PRIMARY KEY,provider TEXT NOT NULL,address TEXT NOT NULL,updatedAt INTEGER NOT NULL,
   folder TEXT NOT NULL,total INTEGER,UNIQUE(provider,address));
   CREATE TABLE letters(room TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,key TEXT NOT NULL,position INTEGER NOT NULL,summary TEXT NOT NULL,PRIMARY KEY(room,key));
   CREATE TABLE bodies(room TEXT NOT NULL,key TEXT NOT NULL,size INTEGER NOT NULL,body TEXT NOT NULL,PRIMARY KEY(room,key),FOREIGN KEY(room,key) REFERENCES letters(room,key) ON DELETE CASCADE);`);
  db.prepare('INSERT INTO rooms VALUES(?,?,?,?,?,?)').run(id,input.provider,input.address.toLowerCase(),10,input.folder,input.total);
  db.prepare('INSERT INTO letters VALUES(?,?,?,?)').run(id,summary.key,0,JSON.stringify(rows[0]));
  const body=JSON.stringify(message);
  db.prepare('INSERT INTO bodies VALUES(?,?,?,?)').run(id,summary.key,Buffer.byteLength(body),body);
 }finally{db.close();}
 expect(archive.read(id)).toMatchObject({rows,saved:[summary.key],stored:1});
 archive.save(page(1,30,true));
 archive.close();archive=new WebArchive(directory);
 expect(archive.read(id)).toMatchObject({rows:[...rows,...batch(1,19)],stored:31});
 expect(archive.message(id,message.key)).toEqual(message);
 archive.remove(id);
 expect(archive.list()).toEqual([]);
});
it('opens the archive lazily and preserves protocol account access when the archive is damaged',async()=>{
 archive.close();
 writeFileSync(join(directory,'web-archive.sqlite'),'damaged',{mode:0o600});
 archive=new WebArchive(directory);
 const dispatch=execute();
 expect(await dispatch(matchRemoteCall('GET','/api/mail/accounts')!,context)).toMatchObject({status:200,body:{accounts:[],webArchiveUnavailable:true}});
 expect(await dispatch(matchRemoteCall('POST','/api/mail/web-rooms',input)!,context)).toMatchObject({status:503});
});

it('propagates provider read flags without losing an already archived body',async()=>{
 const {id}=archive.save(input);
 const dispatch=execute();
 for(const unread of [false,true]){
  archive.save({...input,rows:[{...rows[0],unread}],message:undefined});
  expect(await dispatch(matchRemoteCall('GET','/api/mail/accounts')!,context))
   .toMatchObject({body:{webRooms:[{id,unread:Number(unread)}]}});
  expect(archive.read(id).rows[0].unread).toBe(unread);
  expect(archive.message(id,summary.key)).toEqual(message);
 }
});

it('marks a saved body viewed across clients without reviving a deleted room or overwriting a replacement',async()=>{
 const {id}=archive.save(input);
 const read={address:input.address,provider:'qq',folder:'收件箱',older:true,viewedIn:id,rows:[{...rows[0],unread:false}]};
 const view=()=>execute()(matchRemoteCall('POST','/api/mail/web-rooms',read)!,context);
 expect(await view()).toMatchObject({status:200});
 expect(archive.recentUnread(id)).toBe(0);
 expect(archive.message(id,summary.key)).toEqual(message);
 archive.save({...input,message:undefined,rows:[{...rows[0],preview:'Replacement'}]});
 expect(await view()).toMatchObject({status:404});
 expect(archive.recentUnread(id)).toBe(1);
 archive.remove(id);
 expect(await view()).toMatchObject({status:404});
 expect(archive.list()).toEqual([]);
});

it('retains a local view across restarts and stale observations until the provider confirms the read',()=>{
 const {id}=archive.save(input);
 const viewed={...rows[0],unread:false};
 const receipt={...input,total:undefined,message:undefined,older:true,viewedIn:id,rows:[viewed]};
 archive.save(receipt);
 archive.close();archive=new WebArchive(directory);
 const other=archive.save({...input,address:'another@example.test'});
 archive.save({...input,message:undefined});
 archive.save({...input,message:undefined,older:true});
 archive.save({...input,rows:[viewed]}); // a body is not a provider acknowledgment
 archive.save({...input,message:undefined});
 expect(archive.read(id).rows).toEqual([viewed]);
 expect(archive.recentUnread(id)).toBe(0);
 expect(archive.recentUnread(other.id)).toBe(1);
 archive.save({...input,message:undefined,rows:[viewed]});
 archive.save(receipt); // delayed duplicate after the provider already caught up
 archive.save({...input,message:undefined});
 expect(archive.read(id).rows).toEqual(rows);
 expect(archive.recentUnread(id)).toBe(1);
});

it('never transfers a view through an attachment change or an authoritative removal',()=>{
 const {id}=archive.save(input);
 const receipt={...input,total:undefined,message:undefined,older:true,viewedIn:id,rows:[{...rows[0],unread:false}]};
 archive.save(receipt);
 archive.save({...input,message:undefined,rows:[{...rows[0],hasAttachments:true}]});
 expect(archive.recentUnread(id)).toBe(1);
 archive.save({...input,message:undefined});
 expect(archive.recentUnread(id)).toBe(1);
 archive.save(receipt);
 archive.save({...input,message:undefined,rows:[],total:0});
 archive.save(input);
 expect(archive.recentUnread(id)).toBe(1);
});

it('prepares only the requested page, keeping the legacy list small and both rooms isolated',async()=>{
 const many=Array.from({length:24},(_,i)=>({...rows[0],key:'qq-prep-'+i,subject:'Letter '+i}));
 const {id}=archive.save({...input,rows:many,message:undefined});
 for(const [index,row] of many.entries())archive.save({...input,rows:[row],
  message:{...row,text:'body '+index,attachments:[]}});
 archive.save({...input,address:'second@example.test',rows:[many[0]],message:{...many[0],text:'different inbox',attachments:[]}});
 const dispatch=execute();
 const read=async(query:string)=>{
  const result=await dispatch(matchRemoteCall('GET','/api/mail/web-rooms/'+id+query)!,context);
  expect(result).toMatchObject({status:200,httpHeaders:{'Cache-Control':'private, no-store'}});
  if(result.kind!=='json')throw Error();
  return result.body as {rows:typeof many;nextCursor:string;bodies:typeof message[]};
 };
 expect((await read('')).bodies).toBeUndefined();
 const first=await read('?prepared=true');
 expect(first.bodies.map(b=>b.text)).toEqual(many.slice(0,20).map((_,i)=>'body '+i));
 expect((await read('?cursor='+first.nextCursor+'&prepared=true')).bodies.map(b=>b.text))
  .toEqual(['body 20','body 21','body 22','body 23']);
 expect(archive.recentUnread(id)).toBe(20);
});

it('requires a matching explicit POST for one letter, never a listing, a GET or an altered key',async()=>{
 const {id}=archive.save({...input,message:undefined});
 const open=vi.fn(async()=>message);
 const s={webArchive:archive,accounts:async()=>[],webInbox:{open,state:()=>'ready'}} as unknown as MailService;
 const dispatch=createRemoteDispatcher(executableHandlers(createMailHandlers(s)));
 const path='/api/mail/web-rooms/'+id+'/messages/'+message.key;
 const directory=await dispatch(matchRemoteCall('GET','/api/mail/accounts')!,context);
 expect(directory).toMatchObject({body:{webRooms:[{id,onDemand:true}]}});
 expect(archive.summary(id,message.key)).toEqual(rows[0]);
 expect(archive.summary('other',message.key)).toBeUndefined();
 expect((await dispatch(matchRemoteCall('GET',path)!,context)).status).toBe(404);
 expect((await dispatch(matchRemoteCall('POST',path+'/open',{row:{...rows[0],key:'qq-other-id'}})!,context)).status).toBe(409);
 expect(open).not.toHaveBeenCalled();
 expect(await dispatch(matchRemoteCall('POST',path+'/open',{row:rows[0]})!,context)).toMatchObject({status:200,body:message});
 expect(open).toHaveBeenCalledTimes(1);
 expect(open.mock.calls[0].slice(0,2)).toEqual([id,rows[0]]);
});
