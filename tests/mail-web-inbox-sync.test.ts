import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {DailyChromeHost} from '../src/server/browser/daily-chrome/host';
import {DailyChromeBrowserService} from '../src/server/browser/daily-chrome/service';
import type {ChromeSourcePort} from '../src/server/browser/chrome/source';
import {WebArchive} from '../src/server/mail/web-archive';
import type {MailService} from '../src/server/mail/service';
import {createMailHandlers} from '../src/server/remote/mail';
import {createRemoteDispatcher} from '../src/server/remote/dispatcher';
import {executableHandlers} from '../src/server/remote/domain';
import {matchRemoteCall} from '../src/shared/remote/registry';
import {startWebInboxSync} from '../src/server/mail/web-inbox-sync';
import type {ChromeNode,ChromeOp} from '../src/shared/chrome-browser';
import {packChromeWire} from '../src/shared/chrome-wire';
import {readWebmailDocument} from '../src/shared/webmail-document';
import type {WebmailRow} from '../src/shared/webmail';

const address='owner@example.test';
function list(provider:'qq'|'gmail',unread=true,count=1):ChromeNode[]{
 const gmail=provider==='gmail';
 return [
  gmail?{id:1,tag:'header',attrs:{id:'gb'},children:[{id:2,tag:'a',attrs:{'aria-label':'Google Account: '+address}}]}:
   {id:1,tag:'span',attrs:{id:'useraddr'},text:address},
  gmail?{id:3,tag:'nav',attrs:{role:'navigation'},children:[{id:4,tag:'a',attrs:{'aria-current':'page'},text:'Inbox'}]}:
   {id:3,tag:'a',attrs:{id:'folder_1',class:'active'},text:'收件箱'},
  {id:5,tag:'div',attrs:{class:gmail?'zt':'mail-list'},children:Array.from({length:count},(_,i)=>({
   id:10+i*3,tag:gmail?'tr':'div',attrs:{class:gmail?(unread?'zA zE':'zA yO'):'mail-list-item '+(unread?'unread':'read')},
   children:[{id:11+i*3,tag:'span',attrs:{class:gmail?'yP':'mail-list-item-from'},text:'Pat'},
    {id:12+i*3,tag:'span',attrs:{class:gmail?'bog':'mail-list-item-subject'},text:'News '+i}],
  }))},
 ];
}

it('uses Gmail row flags and keeps conflicting evidence out of confirmed reads',()=>{
 const nodes=list('gmail',false,5);
 const flags:Record<string,string>[]=[{'data-unread':'true'},{'data-read':'false'},{'data-unread':'false'},{'data-read':'true'},{'data-read':'true',class:'zA zE'}];
 nodes[2].children!.forEach((row,i)=>{row.attrs={class:'zA',...flags[i]};});
 const doc=readWebmailDocument('gmail',{url:'https://mail.google.com/mail/u/0/#inbox',documentId:'doc',revision:1,title:'Inbox',nodes});
 expect(doc.rows.map(row=>row.unread)).toEqual([true,true,false,false,true]);
 expect(doc.confirmedRead).toEqual(new Set(doc.rows.slice(2,4).map(row=>row.key)));
});

// Exercise real native-source ownership, document projection and SQLite. The
// synthetic source port only knows fixture pages. It has no browser or network.
function setup(){
 const dir=mkdtempSync(join(tmpdir(),'mail-web-sync-'));
 const webArchive=new WebArchive(dir);
 const connections=new Set<()=>void>(),calls:string[]=[],pages=new Map<string,string>(),clicks:{owner:string;nodeId:number}[]=[];
 const hooks={feedback:vi.fn(),evaluate:vi.fn(),close:vi.fn()};
 const state:ChromeSourcePort['state']={connected:true,capabilities:{networkStream:true,feedbackProtocol:1}};
 const port:ChromeSourcePort={
  state,create:async()=>({sourceId:randomUUID(),value:undefined}),
  call:async(owner,id,command,options)=>{
   options?.beforeDispatch?.();
   calls.push(command.kind);
   if(command.kind==='navigate')pages.set(id,command.url);
   else if(command.kind==='close'){await hooks.close();pages.delete(id);}
   else if(command.kind==='feedback'){
    if(command.action.kind!=='click')throw Error('unexpected input');
    clicks.push({owner,nodeId:command.action.nodeId});
    hooks.feedback();
   }else if(command.kind==='protocol'&&command.method==='Runtime.evaluate'){
    hooks.evaluate();
    return {result:{value:['https://example.test/notice']}};
   }
  },
  onEvent:()=>()=>{},onConnection:fn=>{connections.add(fn);return ()=>connections.delete(fn);},
  releasePending:async()=>{},adopt:()=>{},recover:()=>{},
 };
 const host=new DailyChromeHost(port),browser=new DailyChromeBrowserService(host,{source:'native-browser'});
 let paused=false;
 const mailboxChanged=vi.fn(()=>sync.changed());
 const mail={webArchive,mailboxChanged,accounts:async()=>[]} as unknown as MailService;
 const sync=startWebInboxSync(mail,browser,()=>paused);
 const dispatch=createRemoteDispatcher(executableHandlers(createMailHandlers(mail)));
 const directory=(accessMode:'local'|'remote'='remote')=>dispatch(matchRemoteCall('GET','/api/mail/accounts')!,{
  accessMode,csrfToken:'example',assertAuthorized(){},signal:new AbortController().signal,
 });
 const register=(provider:'qq'|'gmail',who=address)=>webArchive.save({provider,address:who,folder:'收件箱',rows:[],total:0});
 const publish=(provider:'qq'|'gmail',nodes:ChromeNode[],redirect?:string,reader:boolean|'open'=false)=>{
  const [source]=host.list((reader==='open'?'web-inbox-open:':reader?'web-inbox-reader:':'web-inbox-sync:')+provider);
  const documentId=randomUUID(),url=pages.get(source.id)!;
  source.accept({kind:'source.navigation',documentId,url:redirect??url});
  source.accept({kind:'source.initial',documentId,data:JSON.stringify(packChromeWire({
   documentId,revision:0,url:redirect??url,title:'Inbox',nodes,
  }))});
 };
 const delta=(provider:'qq'|'gmail',op?:ChromeOp,reader:boolean|'open'=false)=>{
  const [source]=host.list((reader==='open'?'web-inbox-open:':reader?'web-inbox-reader:':'web-inbox-sync:')+provider);
  const documentId=source.nativeDocumentId!;
  source.accept({kind:'source.delta',documentId,data:JSON.stringify(packChromeWire({
   documentId,revision:source.capture.revision+1,ops:[op??{kind:'meta',title:'Notification',url:source.state.url}],
  }))});
  expect(source.state.error).toBeUndefined();
 };
 return {webArchive,mailboxChanged,browser,register,publish,sync,calls,pages,clicks,directory,delta,hooks,dispatch,
  open:(id:string,row:WebmailRow,signal=new AbortController().signal,guard=()=>{})=>mail.webInbox!.open!(id,row,guard,signal),
  failReader(){host.list('web-inbox-reader:gmail')[0].accept({kind:'source.error',message:'fixture error'});},
  save:(body:unknown)=>dispatch(matchRemoteCall('POST','/api/mail/web-rooms',body)!,{
   accessMode:'remote',csrfToken:'example',assertAuthorized(){},signal:new AbortController().signal,
  }),
  pause(){paused=true;sync.changed();},
  unsupported(){state.capabilities=undefined;},
  connect(connected:boolean){state.connected=connected;for(const fn of connections)fn();},
  async dispose(){await sync.close();await browser.close();webArchive.close();rmSync(dir,{recursive:true,force:true});}};
}

let f:ReturnType<typeof setup>;
const wait=(ms:number)=>vi.advanceTimersByTimeAsync(ms);
beforeEach(()=>{vi.useFakeTimers();f=setup();});
afterEach(async()=>{try{await f.dispose();}finally{vi.useRealTimers();}});

it.each(['qq','gmail'] as const)('reports only verified %s sync state and recovers without changing the saved head',async provider=>{
 const room=f.register(provider);
 const check=async(syncState:string,notifications:number)=>{
  const result=await f.directory();
  expect(result).toMatchObject({body:{webRooms:[{id:room.id,prepared:true,syncState}]}});
  expect(JSON.stringify(result)).not.toContain('foreign@example.test');
  expect(f.mailboxChanged).toHaveBeenCalledTimes(notifications);
 };
 await wait(600);await check('checking',0);
 f.publish(provider,list(provider));await wait(500);await check('ready',1);
 const stamp=f.webArchive.read(room.id).updatedAt;
 const login=provider==='gmail'?'https://accounts.google.com/':'https://mail.qq.com/cgi-bin/loginpage';
 f.publish(provider,[],login);await wait(500);await check('login',2);
 await wait(30_000);f.publish(provider,[],login);await wait(600);await check('login',2);
 await wait(60_000);
 const foreign=list(provider);
 if(provider==='gmail')foreign[0].children![0].attrs!['aria-label']='Google Account: foreign@example.test';
 else foreign[0].text='foreign@example.test';
 f.publish(provider,foreign);await wait(500);await check('mismatch',3);
 await wait(120_000);f.publish(provider,list(provider));await wait(500);await check('ready',4);
 expect(f.webArchive.read(room.id).updatedAt).toBe(stamp);
 f.connect(false);await wait(800);await check('offline',5);
 f.connect(true);await wait(800);await check('checking',6);
 f.publish(provider,list(provider));await wait(500);await check('ready',7);
 expect(f.webArchive.read(room.id).updatedAt).toBe(stamp);
});

it('reports ready for the matched account only and distinguishes ambiguous content from login',async()=>{
 f.register('qq');f.register('qq','second@example.test');await wait(600);
 f.publish('qq',list('qq'));await wait(500);
 const states=async()=>{
  const reply=await f.directory();
  if(reply.kind!=='json')throw Error();
  return (reply.body as {webRooms:{syncState:string}[]}).webRooms.map(room=>room.syncState).sort();
 };
 expect(await states()).toEqual(['mismatch','ready']);
 f.publish('qq',[]);await wait(32_000);
 expect(await states()).toEqual(['offline','offline']);
});

it('uses a new foreground inbox only as a bounded retry hint, never as proof of recovery',async()=>{
 f.register('qq');await wait(600);
 const login='https://mail.qq.com/cgi-bin/loginpage';
 f.publish('qq',[],login);await wait(600);
 const nodes=list('qq');
 const {rows}=readWebmailDocument('qq',{url:'https://mail.qq.com/',documentId:'doc',revision:1,title:'Inbox',nodes});
 const view={provider:'qq',address,folder:'收件箱',rows};
 await f.save({...view,older:true});await wait(600);
 expect(f.calls).toEqual(['navigate','close']);
 expect(await f.save(view)).toMatchObject({body:{syncState:'login'}});
 await wait(600);
 expect(f.calls).toEqual(['navigate','close','navigate']);
 f.publish('qq',[],login);await wait(600);
 await f.save(view);await wait(1000);
 expect(f.calls).toEqual(['navigate','close','navigate','close']);
 expect(await f.directory()).toMatchObject({body:{webRooms:[{syncState:'login'}]}});
});

it('saves only the current inbox head and pushes changed flags without any frontend',async()=>{
 const qq=f.register('qq'),gmail=f.register('gmail');
 await wait(600);
 expect([...f.pages.values()].sort()).toEqual(['https://mail.google.com/mail/u/0/#inbox','https://mail.qq.com/']);
 f.publish('qq',list('qq',true,26));f.publish('gmail',list('gmail'));
 await wait(3000);
 expect(f.webArchive.read(qq.id)).toMatchObject({stored:20,saved:[]});
 expect(f.webArchive.read(gmail.id).rows).toMatchObject([{from:'Pat',subject:'News 0',unread:true}]);
 expect(f.mailboxChanged).toHaveBeenCalledTimes(2);
 const row=f.webArchive.read(qq.id).rows[0];
 expect(row.unread).toBe(true);
 const message={key:row.key,from:row.from,subject:row.subject,date:row.date,text:'Already saved',attachments:[]};
 f.webArchive.save({provider:'qq',address,folder:'收件箱',rows:[row],message});
 const prior=f.webArchive.read(qq.id);
 f.publish('qq',list('qq',true,26));
 await wait(12_000);
 expect(f.webArchive.read(qq.id).updatedAt).toEqual(prior.updatedAt);
 expect(f.mailboxChanged).toHaveBeenCalledTimes(2);
 f.publish('qq',list('qq',false,26));
 await wait(12_000);
 expect(f.webArchive.read(qq.id).rows[0]).toEqual({...prior.rows[0],unread:false});
 expect(f.webArchive.message(qq.id,row.key)).toEqual(message);
 expect(f.mailboxChanged).toHaveBeenCalledTimes(3);
 expect(f.calls).toEqual(['navigate','navigate']);
});

it('ignores other tabs, reaps abandoned owned sources and closes on removal and shutdown',async()=>{
 const local=await f.browser.open({kind:'local'},{requestId:randomUUID()});
 const old=await f.browser.host.open('web-inbox-sync:qq');
 const qq=f.register('qq');f.register('gmail');
 await wait(600);
 expect(old.closed).toBe(true);
 f.webArchive.remove(qq.id);f.sync.changed();
 await wait(600);
 expect([...f.pages.values()]).toEqual(['https://mail.google.com/mail/u/0/#inbox']);
 expect(f.webArchive.list().map(r=>r.provider)).toEqual(['gmail']);
 await f.sync.close();
 expect(f.pages.size).toBe(0);
 expect(f.browser.list({kind:'local'}).tabs.map(tab=>tab.tabId)).toEqual([local.tabId]);
 expect(f.mailboxChanged).not.toHaveBeenCalled();
});

it('does not start a source until the native bridge and a room exist, and releases it during an upgrade',async()=>{
 await wait(1000);
 f.connect(false);f.register('gmail');f.sync.changed();
 await wait(5000);expect(f.calls).toEqual([]);
 f.connect(true);await wait(600);expect(f.pages.size).toBe(1);
 f.pause();await wait(60_000);
 expect(f.calls).toEqual(['navigate','close']);
});

it.each(['login','wrong account','message','other folder','empty','foreign site'])('preserves the archive and backs off on %s',async scenario=>{
 const prior=f.register('qq');
 await wait(600);
 const nodes=list('qq');
 if(scenario==='wrong account')nodes[0].text='other@example.test';
 if(scenario==='other folder')nodes[1].text='已发送';
 if(scenario==='empty')nodes[2].children=[];
 if(scenario==='message')nodes.push({id:90,tag:'div',attrs:{id:'mailContentContainer'},text:'private body'});
 const url=scenario==='login'?'https://mail.qq.com/cgi-bin/loginpage':
  scenario==='foreign site'?'https://mail.qq.com.example.test/':undefined;
 f.publish('qq',nodes,url);
 await wait(36_000);
 expect(f.webArchive.list()).toEqual([prior]);
 const syncState=scenario==='login'?'login':scenario==='wrong account'?'mismatch':'offline';
 expect(await f.directory()).toMatchObject({body:{webRooms:[{syncState}]}});
 expect(f.mailboxChanged).toHaveBeenCalledTimes(1); // One health transition, no SQL write.
 expect(f.calls.slice(0,2)).toEqual(['navigate','close']);
 expect(f.calls.filter(kind=>kind==='navigate').length).toBeLessThanOrEqual(2);
});

it('recovers after a disconnected native source without duplicating a tab or rewriting unchanged mail',async()=>{
 const {id}=f.register('qq');
 await wait(600);f.publish('qq',list('qq'));await wait(3000);
 const stamp=f.webArchive.read(id).updatedAt;
 f.connect(false);await wait(1000);
 f.connect(true);await wait(1000);
 expect(f.pages.size).toBe(1);
 f.publish('qq',list('qq'));await wait(3000);
 expect(f.webArchive.read(id).stored).toBe(1);
 expect(f.webArchive.read(id).updatedAt).toBe(stamp);
 expect(f.mailboxChanged).toHaveBeenCalledTimes(4); // ready, offline, checking, ready
 expect(f.calls).toEqual(['navigate','resync','close','navigate']);
});

it('never recreates a room removed after its website responded but before the archive write',async()=>{
 const {id}=f.register('qq');
 await wait(600);f.publish('qq',list('qq'));
 f.webArchive.remove(id);
 await wait(30_000);
 expect(f.webArchive.list()).toEqual([]);
 expect(f.pages.size).toBe(0);
 expect(f.mailboxChanged).not.toHaveBeenCalled();
});

it('does not discard older saved mail on a transient shorter head snapshot',async()=>{
 const {id}=f.register('qq');
 await wait(600);f.publish('qq',list('qq',true,5));await wait(3000);
 const nodes=list('qq',false);
 nodes.push({id:99,tag:'span',text:'共 1 封'});
 f.publish('qq',nodes);await wait(12_000);
 expect(f.webArchive.read(id)).toMatchObject({stored:5});
 expect(f.webArchive.read(id).rows[0].unread).toBe(false);
});

it('does not open a mailbox on an unsupported native bridge',async()=>{
 f.unsupported();f.register('qq');
 await wait(60_000);
 expect(f.calls).toEqual([]);
});

it('retries a login redirect with increasing delays even when the archive directory is busy',async()=>{
 f.register('qq');await wait(600);
 f.publish('qq',[],'https://mail.qq.com/cgi-bin/loginpage');await wait(3000);
 for(let i=0;i<5;i++){f.sync.changed();await wait(5000);}
 expect(f.calls).toEqual(['navigate','close']);
 await wait(5000);
 expect(f.pages.size).toBe(1);
 f.publish('qq',[],'https://mail.qq.com/cgi-bin/loginpage');await wait(45_000);
 expect(f.calls).toEqual(['navigate','close','navigate','close']);
 expect(f.mailboxChanged).toHaveBeenCalledTimes(1); // The same login redirect is not a new transition.
});

type Provider='gmail'|'qq';
const date='2026年12月22日 11:05';
function dated(provider:Provider,count=1){
 const nodes=list(provider,false,count);
 nodes[2].children!.forEach((row,i)=>row.children!.push({id:100+i,tag:'time',text:date}));
 return nodes;
}
function body(provider:Provider,subject='News 0'):ChromeNode[]{
 const gmail=provider==='gmail';
 return [
  list(provider)[0],
  {id:31,tag:'h2',attrs:gmail?{class:'hP'}:{id:'subject'},text:subject},
  {id:32,tag:'span',attrs:gmail?{class:'gD'}:{id:'from'},text:'Pat'},
  {id:33,tag:'time',text:date},
  {id:34,tag:'div',attrs:gmail?{class:'a3s'}:{id:'mailContentContainer'},text:'Complete body'},
 ];
}

async function unreadHead(provider:Provider,count=2){
 const {id}=f.register(provider);
 const nodes=dated(provider,count);
 for(const row of nodes[2].children!)row.attrs!.class=provider==='qq'?'mail-list-item unread':'zA zE';
 await wait(600);f.publish(provider,nodes);await wait(500);
 return {id,nodes,row:f.webArchive.read(id).rows[0]};
}

it.each(['gmail','qq'] as const)('opens only the explicitly selected unread %s row and keeps it unread in SQL until a view receipt',async provider=>{
 const {id,nodes,row}=await unreadHead(provider);
 expect(f.pages.size).toBe(1);
 const pending=f.open(id,row);await wait(5);
 await expect(f.open(id,row)).rejects.toThrow();
 f.publish(provider,nodes,undefined,'open');await wait(450);
 expect(f.clicks).toEqual([{owner:'web-inbox-open:'+provider,nodeId:12}]);
 expect(f.webArchive.read(id).saved).toEqual([]);
 expect(f.webArchive.recentUnread(id)).toBe(2);
 f.publish(provider,body(provider),undefined,'open');await wait(600);
 const result=await pending;
 expect(result).toMatchObject({key:row.key,text:'Complete body'});
 expect(result.rich).toBeDefined();
 expect(f.webArchive.message(id,row.key)).toEqual(result);
 expect(f.webArchive.recentUnread(id)).toBe(2);
 expect(f.pages.size).toBe(1);
 expect(await f.open(id,row)).toEqual(result);
 expect(f.clicks).toHaveLength(1);
 f.webArchive.save({provider,address,folder:provider==='qq'?'收件箱':'Inbox',older:true,viewedIn:id,rows:[{...row,unread:false}]});
 expect(f.webArchive.recentUnread(id)).toBe(1);
 expect(f.sync.diagnostics(provider).attempted).toBe(0);
});

it.each(['cancel','denied','wrong account','wrong subject','removed','unsafe title','duplicate','replaced'])('never clicks an unverified explicit request after %s',async reason=>{
 const {id,nodes,row}=await unreadHead('gmail');
 const c=new AbortController();let authorized=true;
 const result=f.open(id,row,c.signal,()=>{if(!authorized)throw Error('denied');}).catch(e=>e);
 await wait(5);
 if(reason==='denied')authorized=false;
 if(reason==='wrong account')nodes[0].children![0].attrs!['aria-label']='Google Account: foreign@example.test';
 if(reason==='wrong subject')nodes[2].children![0].children![1].text='Different';
 if(reason==='removed')f.webArchive.remove(id);
 if(reason==='replaced')f.webArchive.save({provider:'gmail',address,folder:'Inbox',rows:[{...row,preview:'Replaced'}]});
 if(reason==='unsafe title')nodes[2].children![0].children![1].tag='a';
 if(reason==='duplicate')nodes[2].children![1].children![1].text='News 0';
 f.publish('gmail',nodes,undefined,'open');
 if(reason==='cancel')c.abort();
 await wait(13_000);
 expect(await result).toBeInstanceOf(Error);
 expect(f.clicks).toHaveLength(0);
 expect(f.pages.size).toBe(reason==='removed'?0:1);
});

it.each(['cancel','denied','other account','lost response','different message','changed SQL','stop'])('discards a late explicit result on %s without replaying input',async reason=>{
 const {id,nodes,row}=await unreadHead('gmail');
 const c=new AbortController();let authorized=true;
 const result=f.open(id,row,c.signal,()=>{if(!authorized)throw Error('denied');}).catch(e=>e);
 await wait(5);
 if(reason==='lost response')f.hooks.feedback.mockImplementationOnce(()=>{throw Error('no response');});
 f.publish('gmail',nodes,undefined,'open');await wait(500);
 expect(f.clicks).toHaveLength(1);
 const message=body('gmail',reason==='different message'?'Different':'News 0');
 if(reason==='other account')message[0].children![0].attrs!['aria-label']='Google Account: foreign@example.test';
 if(reason==='cancel')c.abort();
 if(reason==='denied')authorized=false;
 if(reason==='changed SQL')f.webArchive.save({provider:'gmail',address,folder:'Inbox',rows:[{...row,preview:'Replaced'}]});
 if(reason==='stop')await f.sync.close();
 else if(reason!=='lost response')f.publish('gmail',message,undefined,'open');
 await wait(13_000);
 expect(await result).toBeInstanceOf(Error);
 expect(f.webArchive.read(id).saved).toEqual([]);
 expect(f.webArchive.recentUnread(id)).toBe(2);
 expect(f.clicks).toHaveLength(1);
 expect(f.pages.size).toBe(reason==='stop'?0:1);
});

it.each(['complete','cancel','denied','changed SQL','timeout'])('waits only for a cancelled reader to close before switching letters (%s)',async reason=>{
 const {id,nodes,row}=await unreadHead('gmail');
 const next=f.webArchive.read(id).rows[1];
 const first=new AbortController(),second=new AbortController();
 let allowed=true;
 const old=f.open(id,row,first.signal).catch(e=>e);
 await wait(5);f.publish('gmail',nodes,undefined,'open');await wait(250);
 expect(f.clicks.map(c=>c.nodeId)).toEqual([12]);
 await expect(f.open(id,next)).rejects.toThrow();
 f.hooks.close.mockImplementationOnce(()=>new Promise(resolve=>setTimeout(resolve,reason==='timeout'?3000:250)));
 first.abort();await wait(5);
 await expect(f.open(id,row)).rejects.toThrow();
 const pending=f.open(id,next,second.signal,()=>{if(!allowed)throw Error('denied');}).catch(e=>e);
 await wait(50);
 await expect(f.open(id,next)).rejects.toThrow();
 expect(f.calls.filter(c=>c==='navigate')).toHaveLength(2);
 if(reason==='cancel')second.abort();
 if(reason==='denied')allowed=false;
 if(reason==='changed SQL')f.webArchive.save({provider:'gmail',address,folder:'Inbox',rows:[{...next,preview:'Replaced'}]});
 await wait(3100);
 expect(await old).toBeInstanceOf(Error);
 if(reason==='complete'){
  expect(f.pages.size).toBe(2);
  f.publish('gmail',nodes,undefined,'open');await wait(250);
  f.publish('gmail',body('gmail','News 1'),undefined,'open');await wait(250);
  expect(await pending).toMatchObject({key:next.key,text:'Complete body'});
  expect(f.clicks.map(c=>c.nodeId)).toEqual([12,15]);
  expect(f.webArchive.read(id).saved).toEqual([next.key]);
 }else{
  expect(await pending).toBeInstanceOf(Error);
  expect(f.calls.filter(c=>c==='navigate')).toHaveLength(2);
  expect(f.clicks.map(c=>c.nodeId)).toEqual([12]);
  expect(f.webArchive.read(id).saved).toEqual([]);
 }
 expect(f.pages.size).toBe(1);
 expect(f.webArchive.recentUnread(id)).toBe(2);
});

it('refuses a stale client summary before opening the website',async()=>{
 const {id,row}=await unreadHead('gmail');
 await expect(f.open(id,{...row,preview:'changed'})).rejects.toThrow();
 expect(f.calls).toEqual(['navigate']);
});

it('waits for the selected subject when Gmail publishes a partial inbox before the target row',async()=>{
 const {id,nodes}=await unreadHead('gmail');
 const row=f.webArchive.read(id).rows[1];
 const pending=f.open(id,row).catch(e=>e);await wait(5);
 const partial=structuredClone(nodes);
 partial[2].children!.pop();
 f.publish('gmail',partial,undefined,'open');await wait(1700);
 expect(f.clicks).toHaveLength(0);
 expect(f.pages.size).toBe(2);
 f.publish('gmail',nodes,undefined,'open');await wait(250);
 expect(f.clicks).toEqual([{owner:'web-inbox-open:gmail',nodeId:15}]);
 f.publish('gmail',body('gmail','News 1'),undefined,'open');await wait(250);
 expect(await pending).toMatchObject({key:row.key,text:'Complete body'});
 expect(f.webArchive.read(id).saved).toEqual([row.key]);
});

it.each(['gmail','qq'] as const)('prepares the %s body before any client opens mail when the date arrives later',async provider=>{
 const {id}=f.register(provider);
 const rows=dated(provider);
 await wait(600);f.publish(provider,rows);await wait(500);
 const [row]=f.webArchive.read(id).rows;
 f.publish(provider,rows,undefined,true);await wait(450);
 const partial=body(provider);
 partial.find(n=>n.id===33)!.text='';
 f.publish(provider,partial,undefined,true);await wait(500);
 expect(f.webArchive.read(id).saved).toEqual([]);
 f.delta(provider,{kind:'text',id:33,text:date},true);await wait(500);
 expect(f.webArchive.read(id).saved).toEqual([row.key]);
 expect(f.webArchive.message(id,row.key).text).toBe('Complete body');
 expect(f.clicks).toEqual([{owner:'web-inbox-reader:'+provider,nodeId:12}]);
});

it('waits for Gmail message metadata after body text without clicking the unread row again',async()=>{
 const {id,nodes,row}=await unreadHead('gmail');
 const pending=f.open(id,row).catch(e=>e);await wait(5);
 f.publish('gmail',nodes,undefined,'open');await wait(450);
 const partial=body('gmail');
 partial.find(n=>n.id===33)!.text='';
 f.publish('gmail',partial,undefined,'open');await wait(500);
 expect(f.webArchive.read(id).saved).toEqual([]);
 expect(f.pages.size).toBe(2);
 f.delta('gmail',{kind:'text',id:33,text:date},'open');await wait(500);
 expect(await pending).toMatchObject({key:row.key,text:'Complete body'});
 expect(f.webArchive.read(id).saved).toEqual([row.key]);
 expect(f.webArchive.recentUnread(id)).toBe(2);
 expect(f.clicks).toEqual([{owner:'web-inbox-open:gmail',nodeId:12}]);
});

function gmailExcerpt(length:number,unread:boolean,letter='x'){
 const nodes=dated('gmail'),first=nodes[2].children![0];
 first.attrs!['data-legacy-thread-id']='fixed-example-thread-id';
 first.attrs!.class=unread?'zA zE':'zA yO';
 first.children!.push({id:200,tag:'span',attrs:{class:'y2'},text:letter.repeat(length)});
 return nodes;
}
it.each([true,false])('retains the exact SQL preview and saved body when Gmail changes excerpt length (unread=%s)',async unread=>{
 const {id}=f.register('gmail');await wait(600);
 const short=gmailExcerpt(160,unread),long=gmailExcerpt(193,unread);
 f.publish('gmail',short);await wait(500);
 const [row]=f.webArchive.read(id).rows;
 const pending=unread?f.open(id,row):undefined;await wait(5);
 const reader=unread?'open':true;
 f.publish('gmail',long,undefined,reader);await wait(500);
 expect(f.clicks.map(c=>c.nodeId)).toEqual([12]);
 f.publish('gmail',body('gmail'),undefined,reader);await wait(500);
 if(pending)await pending;
 expect(f.webArchive.read(id).saved).toEqual([row.key]);
 if(unread)f.webArchive.save({provider:'gmail',address,folder:'Inbox',older:true,viewedIn:id,rows:[{...row,unread:false}]});
 const pushes=f.mailboxChanged.mock.calls.length;
 f.publish('gmail',long);await wait(500);
 expect(f.webArchive.read(id)).toMatchObject({rows:[{...row,unread:false}],saved:[row.key]});
 expect(f.mailboxChanged).toHaveBeenCalledTimes(pushes);
 f.publish('gmail',gmailExcerpt(193,unread,'z'));await wait(500);
 expect(f.webArchive.read(id)).toMatchObject({rows:[{key:row.key,preview:'z'.repeat(193),unread}],saved:[]});
});

it.each([true,false])('never tolerates an intervening SQL edit as a live Gmail rendering difference (unread=%s)',async unread=>{
 const {id}=f.register('gmail');await wait(600);
 const short=gmailExcerpt(160,unread),long=gmailExcerpt(193,unread);
 f.publish('gmail',short);await wait(500);
 const [row]=f.webArchive.read(id).rows;
 const pending=unread?f.open(id,row).catch(e=>e):undefined;await wait(5);
 f.publish('gmail',long,undefined,unread?'open':true);
 f.webArchive.save({provider:'gmail',address,folder:'Inbox',rows:[{...row,preview:'x'.repeat(193)}]});
 await wait(500);
 if(pending)expect(await pending).toBeInstanceOf(Error);
 expect(f.clicks).toEqual([]);
 expect(f.webArchive.read(id).saved).toEqual([]);
});

it('allows a separately selected unread letter while a background reader is waiting',async()=>{
 const {id}=f.register('gmail');await wait(600);
 const rows=dated('gmail',2);
 rows[2].children![1].attrs!.class='zA zE';
 f.publish('gmail',rows);await wait(500);
 const [read,unread]=f.webArchive.read(id).rows;
 const result=f.open(id,unread);await wait(5);
 f.publish('gmail',rows,undefined,true);
 f.publish('gmail',rows,undefined,'open');await wait(500);
 expect(f.clicks).toEqual([{owner:'web-inbox-reader:gmail',nodeId:12},{owner:'web-inbox-open:gmail',nodeId:15}]);
 f.publish('gmail',body('gmail','News 1'),undefined,'open');await wait(500);
 expect(await result).toMatchObject({key:unread.key});
 f.publish('gmail',body('gmail'),undefined,true);await wait(500);
 expect(f.webArchive.read(id).saved).toEqual([read.key,unread.key]);
 expect(f.webArchive.recentUnread(id)).toBe(1);
 expect(f.pages.size).toBe(1);
});

it('coalesces page changes and observes a healthy page for more than five minutes without a new navigation',async()=>{
 const {id}=f.register('gmail');await wait(600);
 f.publish('gmail',list('gmail'));
 await wait(500);
 expect(f.webArchive.read(id).stored).toBe(1);
 for(let i=0;i<8;i++)f.publish('gmail',list('gmail',true,i+1));
 await wait(500);
 expect(f.webArchive.read(id).stored).toBe(8);
 expect(f.mailboxChanged).toHaveBeenCalledTimes(2);
 for(let i=0;i<8;i++){await wait(45_000);f.publish('gmail',list('gmail',true,8));}
 await wait(500);
 expect(f.mailboxChanged).toHaveBeenCalledTimes(2);
 expect(f.calls).toEqual(['navigate']);
});

it.each(['qq','gmail'] as const)('keeps a local %s view without re-pushing or treating it as permission to open unread mail',async provider=>{
 const {id}=f.register(provider);await wait(600);
 const unread=dated(provider);
 unread[2].children![0].attrs!.class=provider==='qq'?'mail-list-item unread':'zA zE';
 f.publish(provider,unread);await wait(500);
 const row=f.webArchive.read(id).rows[0];
 const folder=provider==='qq'?'收件箱':'Inbox';
 const message={key:row.key,from:row.from,subject:row.subject,date:row.date,text:'Saved text',attachments:[]};
 f.webArchive.save({provider,address,folder,rows:[row],message});
 f.webArchive.save({provider,address,folder,older:true,viewedIn:id,rows:[{...row,unread:false}]});
 const afterView=f.webArchive.read(id).updatedAt;
 const unknown=dated(provider);
 unknown[2].children![0].attrs!.class=provider==='qq'?'mail-list-item':'zA';
 for(const nodes of [unread,unknown,unread]){
  f.publish(provider,nodes);await wait(600);
  expect(f.webArchive.recentUnread(id)).toBe(0);
  expect(f.webArchive.read(id).updatedAt).toBe(afterView);
 }
 expect(f.calls).toEqual(['navigate']);
 expect(f.mailboxChanged).toHaveBeenCalledTimes(1);
 // A second, new message forces the whole head to be written. Lack of
 // positive proof on the first row must not acknowledge its local view.
 const next=dated(provider,2).at(-1)!.children![1];
 next.attrs!.class=unread[2].children![0].attrs!.class;
 const read=dated(provider);
 for(const nodes of [unknown,unread,read])nodes[2].children!.unshift(next);
 for(const nodes of [unknown,unread]){
  f.publish(provider,nodes);await wait(500);
  expect(f.webArchive.read(id).rows.map(r=>r.unread)).toEqual([true,false]);
 }
 expect(f.calls).toEqual(['navigate']);
 expect(f.mailboxChanged).toHaveBeenCalledTimes(2);
 f.publish(provider,read);await wait(500);
 expect(f.mailboxChanged).toHaveBeenCalledTimes(2);
 f.publish(provider,unread);await wait(500);
 expect(f.webArchive.recentUnread(id)).toBe(2);
 expect(f.mailboxChanged).toHaveBeenCalledTimes(3);
});

it.each(['qq','gmail'] as const)('prepares a verified read %s letter in a private reader without losing inbox updates',async provider=>{
 const {id}=f.register(provider);await wait(600);
 const rows=dated(provider,2);
 rows[2].children![1].attrs!['data-unread']='true';
 f.publish(provider,rows);await wait(500);
 expect(f.pages.size).toBe(2);
 f.publish(provider,rows,undefined,true);await wait(500);
 expect(f.clicks).toEqual([{owner:'web-inbox-reader:'+provider,nodeId:12}]);
 f.publish(provider,body(provider),undefined,true);await wait(1000);
 const head=f.webArchive.read(id);
 expect(head.saved).toEqual([head.rows[0].key]);
 expect(head.rows.map(row=>row.unread)).toEqual([false,true]);
 expect(f.webArchive.message(id,head.rows[0].key)).toMatchObject({text:'Complete body'});
 expect(f.clicks).toHaveLength(1);
 expect(f.pages.size).toBe(1);
 expect(f.mailboxChanged).toHaveBeenCalledTimes(2);
});

it.each(['selected','other'])('binds a QQ detail without a mail ID to the full matching preview only (%s body)',async source=>{
 const {id}=f.register('qq');await wait(600);
 const nodes=dated('qq',2),subject='借阅通知';
 const previews=['南馆','北馆'].map(branch=>
  '亲爱的读者，您预约的图书现已到馆。请在本周五闭馆前携带本人读者证前往预约地点取书，逾期将自动取消。本次取书地点为'+branch+'一楼服务台。');
 for(const [i,row] of nodes[2].children!.entries()){
  row.attrs={class:'mail-list-item '+(i?'read':'unread'),'data-mailid':'fixture-'+i};
  row.children![1].text=subject;
  row.children![2].text='12/22';
  row.children!.push({id:200+i,tag:'span',attrs:{class:'mail-preview'},text:previews[i]});
 }
 f.publish('qq',nodes);await wait(500);
 f.publish('qq',nodes,undefined,true);await wait(500);
 const detail=body('qq',subject);
 const text=previews[source==='selected'?1:0].replace('到馆。','到馆。 ')+' 如已取书，请忽略本通知。';
 detail[4].text=text;
 f.publish('qq',detail,undefined,true);await wait(2_000);
 const head=f.webArchive.read(id),selected=head.rows[1];
 expect(head.rows.map(r=>r.preview)).toEqual(previews);
 expect(head.rows.map(r=>r.unread)).toEqual([true,false]);
 expect(f.clicks).toEqual([{owner:'web-inbox-reader:qq',nodeId:15}]);
 expect(f.pages.size).toBe(1);
 expect(head.saved).toEqual(source==='selected'?[selected.key]:[]);
 if(source==='selected'){
  const saved=f.webArchive.message(id,selected.key),calls=f.calls.length;
  expect(saved).toMatchObject({key:selected.key,text});
  expect(await f.open(id,selected)).toEqual(saved);
  expect(f.calls).toHaveLength(calls);
 }
});

it.each(['timeout','uncertain feedback','reader error'])('continues on a fresh page after %s without replaying the failed click',async reason=>{
 const {id}=f.register('gmail');await wait(600);
 const rows=dated('gmail',3);
 rows[2].children![2].attrs!.class='zA zE';
 f.publish('gmail',rows);await wait(500);
 const first=[...f.pages.keys()];
 if(reason==='uncertain feedback')f.hooks.feedback.mockImplementationOnce(()=>{throw Error('lost response');});
 f.publish('gmail',rows,undefined,true);await wait(reason==='timeout'?12_500:500);
 if(reason==='reader error'){f.failReader();await wait(500);}
 expect(f.clicks.map(item=>item.nodeId)).toEqual([12]);
 expect([...f.pages.keys()].filter(key=>!first.includes(key))).toHaveLength(1);
 f.publish('gmail',rows,undefined,true);await wait(500);
 expect(f.clicks.map(item=>item.nodeId)).toEqual([12,15]);
 f.publish('gmail',body('gmail','News 1'),undefined,true);await wait(61_000);
 const head=f.webArchive.read(id);
 expect(head.saved).toEqual([head.rows[1].key]);
 expect(head.rows[2].unread).toBe(true);
 expect(f.clicks).toHaveLength(2);
 expect(f.pages.size).toBe(1);
 expect(f.sync.diagnostics('gmail')).toEqual({rows:3,confirmedRead:2,eligible:2,attempted:2,saved:1,
  noTarget:0,rejected:0,changed:0,timeouts:Number(reason==='timeout'),errors:Number(reason!=='timeout')});
 expect(f.sync.diagnostics('qq').attempted).toBe(0);
 await f.sync.close();
 expect(Object.values(f.sync.diagnostics('gmail')).every(count=>count===0)).toBe(true);
});

it('exposes only numeric counts on the matching local mailbox, never on the remote or a different mailbox',async()=>{
 const room=f.register('gmail'),other=f.register('gmail','else@example.test');
 await wait(600);
 f.publish('gmail',dated('gmail'));await wait(500);
 const counts=f.sync.diagnostics('gmail');
 expect(counts).toMatchObject({rows:1,confirmedRead:1,eligible:1});
 expect(Object.values(counts).every(n=>Number.isSafeInteger(n))).toBe(true);
 const result=await f.directory('local');
 if(result.kind!=='json')throw Error('Expected directory JSON');
 const local=result.body as {webRooms:{id:string;syncCounts?:unknown}[]};
 expect(local.webRooms.find(r=>r.id===room.id)?.syncCounts).toEqual(counts);
 expect(local.webRooms.find(r=>r.id===other.id)?.syncCounts).toBeUndefined();
 expect(JSON.stringify(await f.directory())).not.toContain('syncCounts');
});

it.each(['gmail','qq'] as const)('opens only the verified nested %s subject, never a preview or an embedded control',async provider=>{
 const {id}=f.register(provider);await wait(600);
 const rows=dated(provider,2);
 for(const [i,row] of rows[2].children!.entries()){
  const title=row.children![1];
  delete title.text;
  title.children=[{id:200+i,tag:'span',children:[
   {id:210+i,text:'News '},{id:220+i,tag:'b',text:String(i),attrs:i?{role:'button'}:{}},
  ]}];
  row.children!.push({id:230+i,tag:'span',text:'News '+i,attrs:{class:provider==='gmail'?'y2':'mail-list-item-preview'}});
 }
 f.publish(provider,rows);await wait(500);
 f.publish(provider,rows,undefined,true);await wait(500);
 expect(f.clicks.map(item=>item.nodeId)).toEqual([12]);
 f.publish(provider,body(provider),undefined,true);await wait(500);
 if(f.pages.size===2){f.publish(provider,rows,undefined,true);await wait(500);}
 expect(f.clicks.map(item=>item.nodeId)).toEqual([12]);
 expect(f.webArchive.read(id).saved).toHaveLength(1);
});

it('does not continue on a new reader after a different account responds to the first click',async()=>{
 f.register('qq');await wait(600);
 const rows=dated('qq',2);
 f.publish('qq',rows);await wait(500);
 f.publish('qq',rows,undefined,true);await wait(500);
 const different=body('qq');different[0].text='foreign@example.test';
 f.publish('qq',different,undefined,true);await wait(500);
 expect(f.pages.size).toBe(1);
 expect(f.clicks).toHaveLength(1);
 expect(f.sync.diagnostics('qq')).toMatchObject({attempted:1,saved:0,changed:1});
});

it.each(['unrelated','unread','other account','ambiguous'])('checks an %s observer delta inside the coalescing window before clicking',async reason=>{
 const {id}=f.register('gmail');await wait(600);
 const rows=dated('gmail');
 f.publish('gmail',rows);await wait(500);
 f.publish('gmail',rows,undefined,true);await wait(60);
 if(reason==='other account')f.delta('gmail',{kind:'state',id:2,node:{id:2,tag:'a',attrs:{'aria-label':'Google Account: foreign@example.test'}}});
 else if(reason==='unrelated')f.delta('gmail');
 else f.delta('gmail',{kind:'state',id:10,node:{id:10,tag:'tr',attrs:{class:reason==='unread'?'zA zE':'zA'}}});
 await wait(50);
 if(reason!=='unrelated'){
  expect(f.clicks).toEqual([]);return;
 }
 expect(f.clicks.map(item=>item.nodeId)).toEqual([12]);
 f.publish('gmail',body('gmail'),undefined,true);await wait(160);
 f.delta('gmail');await wait(60);
 expect(f.webArchive.read(id).saved).toHaveLength(1);
});

it.each(['gmail','qq'] as const)('serves the selected %s body on a second device after successive presentation deltas',async provider=>{
 const {id,row,nodes}=await unreadHead(provider,20);
 const path='/api/mail/web-rooms/'+id;
 const context=()=>({accessMode:'remote' as const,csrfToken:'example',assertAuthorized(){},signal:new AbortController().signal});
 const pending=f.dispatch(matchRemoteCall('POST',path+'/messages/'+row.key+'/open',{row})!,context());
 await wait(5);f.publish(provider,nodes,undefined,'open');await wait(450);
 const content=body(provider);
 content[4].children=[{id:35,tag:'a',attrs:{href:'#'},text:'Notice'}];
 const update=()=>f.delta(provider,undefined,'open');
 f.hooks.evaluate.mockImplementationOnce(update).mockImplementationOnce(update);
 f.publish(provider,content,undefined,'open');await wait(1000);
 expect(await pending).toMatchObject({status:200,body:{key:row.key}});
 expect(f.clicks).toHaveLength(1);
 expect(f.webArchive.recentUnread(id)).toBe(20);
 f.connect(false);
 const loaded=await f.dispatch(matchRemoteCall('GET',path+'?prepared=true')!,context());
 expect(loaded).toMatchObject({status:200,body:{saved:[row.key],bodies:[{key:row.key}]}});
 expect(JSON.stringify(loaded)).toContain('https://example.test/notice');
 expect(f.clicks).toHaveLength(1);
});

it.each(['unrelated','changed message','other account'])('checks an %s reader delta during link preparation without another click',async reason=>{
 const {id}=f.register('gmail');await wait(600);
 const rows=dated('gmail');
 f.publish('gmail',rows);await wait(500);
 f.publish('gmail',rows,undefined,true);await wait(500);
 const nodes=body('gmail');
 nodes[4].children=[{id:35,tag:'a',attrs:{href:'#'},text:'Notice'}];
 f.hooks.evaluate.mockImplementationOnce(()=>{
  if(reason==='other account')f.delta('gmail',{kind:'state',id:2,node:{id:2,tag:'a',attrs:{'aria-label':'Google Account: foreign@example.test'}}},true);
  else if(reason==='changed message')f.delta('gmail',{kind:'text',id:34,text:'New version'},true);
  else f.delta('gmail',undefined,true);
 });
 f.publish('gmail',nodes,undefined,true);await wait(1000);
 expect(f.clicks).toHaveLength(1);
 expect(f.hooks.evaluate).toHaveBeenCalled();
 const head=f.webArchive.read(id);
 if(reason==='unrelated'){
  expect(head.saved).toEqual([head.rows[0].key]);
  expect(JSON.stringify(f.webArchive.message(id,head.rows[0].key).rich)).toContain('https://example.test/notice');
 }else expect(head.saved).toEqual([]);
});

it.each(['wrong account','wrong site','unread','conflict','no read marker','changed row','removed','pause','link'])('does not click through %s during background pickup',async reason=>{
 const {id}=f.register('qq');await wait(600);
 f.publish('qq',dated('qq'));await wait(500);
 const nodes=dated('qq'),row=nodes[2].children![0];
 if(reason==='wrong account')nodes[0].text='other@example.test';
 if(reason==='unread')row.attrs!.class='mail-list-item unread';
 if(reason==='conflict')row.attrs!['data-unread']='true';
 if(reason==='no read marker')row.attrs!.class='mail-list-item';
 if(reason==='changed row')row.children![1].text='Different';
 if(reason==='link')row.children![1].tag='a';
 if(reason==='removed')f.webArchive.remove(id);
 if(reason==='pause')f.pause();
 f.publish('qq',nodes,reason==='wrong site'?'https://mail.qq.com.example.test/':undefined,true);
 await wait(15_000);
 expect(f.clicks).toEqual([]);
 expect(f.mailboxChanged).toHaveBeenCalledTimes(reason==='pause'?2:1);
});

it.each(['wrong account','different subject','removed','marked unread','login'])('rejects a late body after %s',async reason=>{
 const {id}=f.register('gmail');await wait(600);
 f.publish('gmail',dated('gmail'));await wait(500);
 f.publish('gmail',dated('gmail'),undefined,true);await wait(500);
 expect(f.clicks).toHaveLength(1);
 const nodes=body('gmail',reason==='different subject'?'Different':'News 0');
 if(reason==='wrong account')nodes[0].children![0].attrs!['aria-label']='Google Account: other@example.test';
 if(reason==='removed')f.webArchive.remove(id);
 if(reason==='marked unread'){
  const changed=dated('gmail');
  changed[2].children![0].attrs!.class='zA zE';
  f.publish('gmail',changed);
 }
 f.publish('gmail',nodes,reason==='login'?'https://accounts.google.com/':undefined,true);
 await wait(15_000);
 if(reason==='removed')expect(f.webArchive.list()).toEqual([]);
 else expect(f.webArchive.read(id).saved).toEqual([]);
 expect(f.clicks).toHaveLength(1);
});

it.each(['gmail','qq'] as const)('keeps the latest twenty %s bodies in SQL after closing the isolated reader',async provider=>{
 const rows=dated(provider,25);
 if(provider==='qq')rows[2].children![0].children![0].text='广告邮件 12';
 const {id}=f.register(provider);
 await wait(600);
 f.publish(provider,rows);
 await wait(500);
 const first=provider==='qq'?1:0;
 for(let i=first;i<first+20;i++){
  f.publish(provider,rows,undefined,true);
  await wait(250);
  expect(f.clicks.at(-1)).toEqual({owner:'web-inbox-reader:'+provider,nodeId:12+3*i});
  const msg=body(provider,'News '+i);
  msg[4].text='Complete body '+i;
  f.publish(provider,msg,provider==='gmail'?'https://mail.google.com/mail/u/0/#inbox/'+i:undefined,true);
  await wait(500);
 }
 expect(f.pages.size).toBe(1);
 expect(f.clicks).toHaveLength(20);
 expect(f.calls.filter(c=>c==='back')).toHaveLength(provider==='gmail'?19:0);
 await f.sync.close();
 const index=f.webArchive.read(id);
 expect(index.stored).toBe(20);
 expect(index.saved).toHaveLength(20);
 for(const [i,row] of index.rows.entries()){
  expect(row.subject).toBe('News '+(first+i));
  expect(f.webArchive.message(id,row.key)).toMatchObject({text:'Complete body '+(first+i),rich:[{kind:'div',layout:{},children:['Complete body '+(first+i)]}]});
 }
});

it('refills missing read bodies when SQL invalidates a previously complete Gmail head',async()=>{
 const nodes=dated('gmail',20);
 for(const row of nodes[2].children!.slice(15))row.attrs!.class='zA zE';
 const {rows}=readWebmailDocument('gmail',{url:'https://mail.google.com/mail/u/0/#inbox',documentId:'doc',revision:1,title:'Inbox',nodes});
 const head={provider:'gmail',address,folder:'Inbox',rows} as const;
 const {id}=f.webArchive.save(head);
 for(const row of rows.slice(0,15))f.webArchive.save({...head,rows:[row],message:{
  key:row.key,from:row.from,subject:row.subject,date:row.date,text:'Complete body',attachments:[],
  rich:[{kind:'div',layout:{},children:['Complete body']}],
 }});
 await wait(600);f.publish('gmail',nodes);await wait(1000);
 expect(f.pages.size).toBe(1);
 // An intervening list invalidates bodies. Restoring the original list cannot restore those bodies.
 f.webArchive.save({...head,rows:rows.map((row,i)=>i<8?{...row,preview:'Changed preview'}:row)});
 f.publish('gmail',nodes);await wait(500);
 expect(f.webArchive.read(id).saved).toHaveLength(7);
 expect(f.sync.diagnostics('gmail')).toMatchObject({rows:20,confirmedRead:15,eligible:15});
 expect(f.pages.size).toBe(2);
 for(let i=0;i<8;i++){
  f.publish('gmail',nodes,undefined,true);await wait(250);
  f.publish('gmail',body('gmail','News '+i),undefined,true);await wait(500);
 }
 expect(f.clicks.map(item=>item.nodeId)).toEqual([12,15,18,21,24,27,30,33]);
 expect(f.webArchive.read(id).saved).toEqual(rows.slice(0,15).map(row=>row.key));
 expect(f.webArchive.read(id).rows.slice(15).every(row=>row.unread)).toBe(true);
});

it.each([false,true])('upgrades a previous plain-text copy only if text is unchanged (replaced=%s)',async replaced=>{
 const nodes=dated('gmail');
 const [row]=readWebmailDocument('gmail',{url:'https://mail.google.com/mail/u/0/#inbox',documentId:'doc',revision:1,title:'Inbox',nodes}).rows;
 const {id}=f.webArchive.save({provider:'gmail',folder:'Inbox',address,rows:[row],
  message:{key:row.key,subject:row.subject,from:row.from,date:row.date,text:'Complete body',attachments:[]}});
 await wait(600);
 f.publish('gmail',nodes);await wait(500);
 f.publish('gmail',nodes,undefined,true);await wait(500);
 const message=body('gmail');
 if(replaced)message[4].text='Different';
 f.publish('gmail',message,undefined,true);await wait(1000);
 expect(f.webArchive.message(id,row.key).rich).toEqual(replaced?undefined:[{kind:'div',layout:{},children:['Complete body']}]);
 expect(f.webArchive.message(id,row.key).text).toBe('Complete body');
 expect(f.pages.size).toBe(1);
});

it.each([true,false])('upgrades old rich text only when no saved resource is lost (hadLink=%s)',async hadLink=>{
 const nodes=dated('gmail');
 const [row]=readWebmailDocument('gmail',{url:'https://mail.google.com/mail/u/0/#inbox',documentId:'doc',revision:1,title:'Inbox',nodes}).rows;
 const rich=hadLink?[{kind:'link' as const,href:'https://example.test/link',children:['Complete body']}]:['Complete body'];
 const {id}=f.webArchive.save({provider:'gmail',folder:'Inbox',address,rows:[row],
  message:{key:row.key,subject:row.subject,from:row.from,date:row.date,text:'Complete body',attachments:[],rich}});
 await wait(600);
 f.publish('gmail',nodes);await wait(500);
 f.publish('gmail',nodes,undefined,true);await wait(500);
 f.publish('gmail',body('gmail'),undefined,true);await wait(500);
 expect(f.webArchive.message(id,row.key).rich).toEqual(hadLink?rich:[{kind:'div',layout:{},children:['Complete body']}]);
 expect(f.pages.size).toBe(1);
});

it('resynchronizes a silent observer in place before considering replacement',async()=>{
 f.register('gmail');await wait(600);
 f.publish('gmail',list('gmail'));await wait(305_000);
 expect(f.calls).toEqual(['navigate','resync']);
 f.publish('gmail',list('gmail'));await wait(40_000);
 expect(f.calls).toEqual(['navigate','resync']);
 expect(f.mailboxChanged).toHaveBeenCalledTimes(1);
});

it('allows transient empty state even after an observer has been running for a long time',async()=>{
 const {id}=f.register('gmail');
 await wait(600);
 f.publish('gmail',list('gmail',true,2));await wait(90_000);
 f.publish('gmail',[]);await wait(1000);
 expect(f.webArchive.read(id).stored).toBe(2);
 f.publish('gmail',list('gmail',true,3));await wait(1000);
 expect(f.webArchive.read(id).stored).toBe(3);
 expect(f.calls).toEqual(['navigate']);
});

it('keeps watching for new mail while a reader is waiting and does not adopt a conflicting body',async()=>{
 const {id}=f.register('gmail');
 await wait(600);
 f.publish('gmail',dated('gmail'));await wait(500);
 f.publish('gmail',dated('gmail'),undefined,true);await wait(500);
 const changed=dated('gmail',2);
 changed[2].children!.reverse();
 changed[2].children![0].attrs!.class='zA zE';
 f.publish('gmail',changed);await wait(500);
 expect(f.webArchive.read(id).rows.map(r=>r.subject)).toEqual(['News 1','News 0']);
 f.publish('gmail',body('gmail'),undefined,true);await wait(100);
 const corrected=body('gmail');
 corrected[4].text='Final text';
 f.publish('gmail',corrected,undefined,true);await wait(500);
 const head=f.webArchive.read(id);
 expect(head.saved).toEqual([head.rows[1].key]);
 expect(f.webArchive.message(id,head.rows[1].key).text).toBe('Final text');
 expect(head.rows[0].unread).toBe(true);
 expect(f.clicks).toHaveLength(1);
});

it('targets the visible Gmail subject even when the hidden sender copy appears before it',async()=>{
 const {id,nodes,row}=await unreadHead('gmail');
 const pending=f.open(id,row);await wait(5);
 const first=nodes[2].children![0];
 first.attrs!.role='row';
 const [sender,subject,time]=first.children!;
 first.children=[
  {id:401,tag:'td',attrs:{role:'gridcell'},children:[
   {id:402,tag:'div',attrs:{class:'afn'},children:[{id:403,tag:'span',attrs:{class:'bqe'},text:subject.text}]},sender]},
  {id:404,tag:'td',attrs:{role:'gridcell'},children:[
   {id:405,tag:'div',attrs:{class:'xS',role:'link'},children:[
    {id:406,tag:'div',attrs:{class:'xT'},children:[
     {id:407,tag:'div',attrs:{class:'y6'},children:[
      {...subject,text:undefined,children:[{id:408,tag:'span',attrs:{class:'bqe'},text:subject.text}]}]}]}]}]},time];
 f.publish('gmail',nodes,undefined,'open');await wait(450);
 expect(f.clicks).toEqual([{owner:'web-inbox-open:gmail',nodeId:subject.id}]);
 f.publish('gmail',body('gmail'),undefined,'open');await wait(500);
 expect(await pending).toMatchObject({key:row.key,text:'Complete body'});
 expect(f.webArchive.message(id,row.key).rich).toBeDefined();
 expect(f.webArchive.recentUnread(id)).toBe(2);
});

it('recognizes live Post Office sources by ownership across redirects, never by email URL',async()=>{
 const host=f.browser.host;
 const ordinary=await host.open('local','https://mail.google.com/mail/u/0/');
 expect(f.sync.isSource(ordinary.id)).toBe(false);
 for(const owner of ['web-inbox-sync:qq','web-inbox-reader:gmail','web-inbox-open:qq']){
  const page=await host.open(owner,'https://example.test/redirect');
  expect(f.sync.isSource(page.id)).toBe(true);
  await host.close(owner,page.id);
  expect(f.sync.isSource(page.id)).toBe(false);
 }
});
