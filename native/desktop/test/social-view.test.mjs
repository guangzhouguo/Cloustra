import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {AccountSocialView} from '../social-view.mjs';
function fixture(options={}){let requestFilter,sessionId;const cookieCalls=[],views=[],visibility=[];const ses={cookies:{set:async cookie=>cookieCalls.push(cookie)},setProxy:async()=>{},setPermissionRequestHandler(){},setPermissionCheckHandler(){},webRequest:{onBeforeRequest:(_filter,fn)=>{requestFilter=fn;}},clearStorageData:async()=>{ses.cleared=true;}};const account={id:'owner',activation:'active'},accounts={data:{account},origin:'https://cloud.example',generation:1,refresh:async()=>{},credential:id=>{assert.equal(id,'owner');return {token:'private-bearer'};}};const children=[],window={contentView:{addChildView:v=>children.push(v),removeChildView:v=>children.splice(children.indexOf(v),1)},getContentSize:()=>[1000,700]};const view=new AccountSocialView({window,accounts,sessionFor:id=>{sessionId=id;return ses;},createView:()=>{const wc=new EventEmitter();Object.assign(wc,{setWindowOpenHandler:fn=>wc.popup=fn,getURL:()=>wc.url,loadURL:async url=>{wc.url=url;(wc.loads??=[]).push(url);},isDestroyed:()=>false,close:()=>{wc.closed=true;},reload(){wc.reloaded=true;}});const v={webContents:wc,setBounds:value=>{v.bounds=value;},setVisible:value=>{v.visible=value;}};views.push(v);return v;},onVisibility:v=>visibility.push(v),onError:()=>{},...options});return {view,accounts,ses,views,cookieCalls,visibility,filter:details=>new Promise(resolve=>requestFilter(details,resolve)),sessionId:()=>sessionId};}
test('opens a private account-only view without a host or credential exposure in URL',async()=>{const f=fixture();await f.view.open();assert.equal(f.view.opened,true);assert.equal(f.views[0].webContents.url,'https://cloud.example/social/');assert.doesNotMatch(f.sessionId(),/private-bearer/);assert.equal(f.cookieCalls[0].httpOnly,true);assert.equal(f.cookieCalls[0].secure,true);assert.equal(f.cookieCalls[0].value,'private-bearer');assert.deepEqual(f.views[0].bounds,{x:0,y:48,width:1000,height:652});assert.deepEqual(await f.filter({url:'https://evil.example/'}),{cancel:true});assert.deepEqual(await f.filter({url:'https://cloud.example/computers/anything/api/sessions'}),{cancel:true});assert.deepEqual(await f.filter({url:'https://cloud.example/api/account/social/state'}),{cancel:false});f.view.hide();assert.equal(f.view.opened,false);assert.equal(f.views[0].visible,false);await f.view.clear();assert.equal(f.ses.cleared,true);assert.equal(f.views[0].webContents.closed,true);});
test('does not open when signed out and cancels pending opens after account invalidation',async()=>{const f=fixture();f.accounts.data=null;await assert.rejects(()=>f.view.open(),/登录/);assert.equal(f.views.length,0);f.accounts.data={account:{id:'owner',activation:'active'}};let done;f.accounts.refresh=()=>new Promise(resolve=>{done=resolve;});const opening=f.view.open();await f.view.clear();done();await assert.rejects(()=>opening,/改变|取消/);assert.equal(f.views.length,0);});
test('device space covers the message page and returns to the same view',async()=>{
 let covered=false;
 const f=fixture({isCovered:()=>covered});
 await f.view.openFuel();
 const page=f.views[0];
 covered=true;f.view.layout();
 assert.equal(page.visible,false);
 assert.equal(f.view.opened,true);
 covered=false;f.view.layout();
 assert.equal(page.visible,true);
 assert.equal(f.view.view,page);
 assert.equal(page.webContents.url,'https://cloud.example/social/#fuel');
});

test('returning to a project cancels an unfinished message open',async()=>{const f=fixture();let done;f.accounts.refresh=()=>new Promise(resolve=>{done=resolve;});const opening=f.view.open();f.view.hide();done();await assert.rejects(()=>opening,/取消|改变/);assert.equal(f.views.length,0);});

test('clears account storage after the window is destroyed without laying out its tabs',async()=>{
 const f=fixture();
 await f.view.open();
 f.view.window.isDestroyed=()=>true;
 f.view.window.contentView.removeChildView=()=>assert.fail('detached from a destroyed window');
 f.views[0].setVisible=()=>assert.fail('updated a destroyed view');
 f.view.onVisibility=()=>assert.fail('requested tab layout after closing');
 await f.view.clear();await f.view.clear();
 assert.equal(f.view.opened,false);assert.equal(f.ses.cleared,true);
});
test('opens the fixed fuel room in the account partition and refuses an account change in flight',async()=>{const f=fixture();await f.view.openFuel();assert.equal(f.views[0].webContents.url,'https://cloud.example/social/#fuel');assert.equal(f.view.accountId,'owner');assert.doesNotMatch(f.views[0].webContents.url,/private-bearer/);const g=fixture();let done;g.accounts.refresh=()=>new Promise(resolve=>{done=resolve;});const opening=g.view.openFuel();g.accounts.data={account:{id:'different',activation:'active'}};await g.view.clear();done();await assert.rejects(()=>opening,/改变|取消/);assert.equal(g.views.length,0);});

test('routes owned expert Session links through the app without exposing the message session to host APIs',async()=>{const opened=[],external=[],errors=[],computerId='00000000-0000-4000-8000-000000000001',sessionId='00000000-0000-4000-8000-000000000002',f=fixture({onOpenSession:async target=>opened.push(target),openExternal:url=>external.push(url),onError:e=>errors.push(e)});f.accounts.data.hosts=[{id:computerId}];await f.view.open();const wc=f.views[0].webContents;assert.deepEqual(wc.popup({url:'https://cloud.example/computers/'+computerId+'/?app=codex&workspaceSession='+sessionId}),{action:'deny'});await new Promise(setImmediate);assert.deepEqual(opened,[{computerId,sessionId,accountId:'owner'}]);assert.equal(external.length,0);assert.equal(f.view.opened,false);assert.deepEqual(await f.filter({url:'https://cloud.example/computers/'+computerId+'/api/bootstrap'}),{cancel:true});await f.view.open();wc.popup({url:'https://cloud.example/computers/00000000-0000-4000-8000-000000000003/?app=codex&workspaceSession='+sessionId});assert.equal(errors.length,1);assert.equal(opened.length,1);assert.equal(external.length,0);});

test('opens fuel for the owned workbench device and omits a stale device',async()=>{
 const device='00000000-0000-4000-8000-000000000001',remote='00000000-0000-4000-8000-000000000002';
 const f=fixture({localFuelDevice:()=>device});
 f.accounts.data.hosts=[{id:device},{id:remote}];f.accounts.selectedId=remote;
 await f.view.openFuel();
 assert.equal(f.views[0].webContents.url,'https://cloud.example/social/?device='+device+'#fuel');
 f.accounts.data.hosts=[{id:remote}];
 await f.view.openFuel();
 assert.equal(f.views[0].webContents.url,'https://cloud.example/social/#fuel');
});

test('opens messages after leaving fuel and keeps an existing conversation when reopening the hall',async()=>{
 const f=fixture();
 await f.view.openFuel();f.view.hide();
 await f.view.openMessages();
 const page=f.views[0].webContents;
 assert.equal(page.url,'https://cloud.example/social/');
 const count=page.loads.length;
 f.view.hide();await f.view.openMessages();
 assert.equal(page.loads.length,count);
 assert.equal(f.views.length,1);
});

test('prepares the installed message interface once before navigating the account view',async()=>{
 const prepared=[];
 const f=fixture({prepareMessages:async(contents,url)=>{
  assert.equal(contents.getURL(),undefined);
  prepared.push(url);
 }});
 await f.view.openConference();
 await f.view.openMessages();
 await f.view.openFuel();
 assert.deepEqual(prepared,['https://cloud.example/social/']);
 assert.equal(f.views.length,1);
 assert.deepEqual(f.views[0].webContents.loads,[
  'https://cloud.example/social/conferences/','https://cloud.example/social/','https://cloud.example/social/#fuel'
 ]);
});

test('opens conferences directly in the account session and offers the fixed login-capable web entry when signed out',async()=>{
 const external=[],f=fixture({openExternal:url=>external.push(url)}),url='https://cloud.example/social/conferences/';
 await f.view.openConference();
 assert.deepEqual(f.views[0].webContents.loads,[url]);
 f.view.window.getContentSize=()=>[860,520];
 f.view.layout();
 assert.deepEqual(f.views[0].bounds,{x:0,y:48,width:860,height:472});
 assert.equal(f.cookieCalls[0].httpOnly,true);
 assert.deepEqual(await f.filter({url:'https://cloud.example/api/account/meetings/conferences/session'}),{cancel:false});
 const wc=f.views[0].webContents;
 await wc.loadURL(url+'001234567');f.view.hide();await f.view.openConference();
 assert.deepEqual(wc.loads,[url,url+'001234567']);
 await f.view.openMessages();assert.equal(wc.url,'https://cloud.example/social/');
 await f.view.openConference();assert.equal(wc.url,url);
 const g=fixture({openExternal:value=>external.push(value)});g.accounts.data=null;
 await g.view.openConference();assert.deepEqual(external,[url]);assert.equal(g.views.length,0);
 const login='https://cloud.example/account/?conference=001234567';let intercepted=false;
 wc.emit('will-navigate',{preventDefault(){intercepted=true;}},login);
 assert.equal(intercepted,true);assert.deepEqual(external,[url,login]);
});

test('reopens the same account inbox after clearing sign-in data without wiping encrypted local mail',async()=>{
 const f=fixture(),cleanups=[];
 f.ses.clearStorageData=async options=>cleanups.push(options);
 await f.view.open();
 const first=f.sessionId();
 await f.view.clear();
 await f.view.open();
 assert.equal(first,f.sessionId());
 assert.match(first,/^persist:cloustra-social-[a-f0-9]{24}$/);
 assert.equal(cleanups.length,1);
 assert.ok(cleanups[0].storages.includes('cookies'));
 assert.ok(!cleanups[0].storages.includes('indexdb'));
 assert.ok(!cleanups[0].storages.includes('indexeddb'));
 const other=fixture();other.accounts.origin='https://other.example';await other.view.open();
 assert.notEqual(other.sessionId(),first);
});
test('active restored accounts enroll in the social partition without opening chat or subscribing',async()=>{
 const f=fixture();
 const wc=new EventEmitter();
 Object.assign(wc,{setWindowOpenHandler:()=>{},close(){this.closed=true;},isDestroyed(){return !!this.closed;},
  loadURL:async url=>{wc.url=url;wc.emit('page-title-updated',{},'inbox-ready');}});
 let loads=0;
 f.view.createSetupView=ses=>{assert.equal(ses,f.ses);loads++;return {webContents:wc};};
 f.accounts.data.session={id:'current'};
 f.accounts.data.inboxStart='enroll';
 f.accounts.status='online';
 f.accounts.data.account.activation='pending';
 await f.view.startInbox();
 assert.equal(loads,0);
 f.accounts.data.account.activation='active';
 await Promise.all([f.view.startInbox(),f.view.startInbox()]);
 await f.view.startInbox();
 assert.equal(loads,1);
 assert.equal(wc.url,'https://cloud.example/social/assets/inbox-start-v2.html');
 assert.ok(wc.closed);
 assert.equal(f.view.opened,false);
 assert.equal(f.views.length,0);
 assert.deepEqual(f.visibility,[]);
 const partition=f.sessionId();
 await f.view.open();
 assert.equal(f.sessionId(),partition);
 await f.view.clear();
 assert.ok(f.ses.cleared);
});
test('desktop never opens an enrollment page for old hubs, offline or already enrolled accounts',async()=>{
 const f=fixture();
 f.view.createSetupView=()=>assert.fail('unexpected setup');
 f.accounts.data.session={id:'active'};
 f.accounts.status='online';
 await f.view.startInbox();
 f.accounts.status='offline';f.accounts.data.inboxStart='enroll';
 await f.view.startInbox();
 assert.equal(f.cookieCalls.length,0);
});

async function inMeeting(){
 const f=fixture(),url=f.accounts.origin+'/social/conferences/001234567';
 f.accounts.data.session={id:'signed-in'};
 await f.view.openConference();
 const room=f.view.view,wc=room.webContents;
 await wc.loadURL(url);
 wc.getTitle=()=>wc.title;
 wc.title='云舱会议中 · Cloustra';
 wc.emit('page-title-updated',{},wc.title);
 return {...f,room,wc,url};
}

test('return to session then enter the hall reuses the call, without reloading or rebinding',async()=>{
 const {view,room,wc,accounts,views,cookieCalls}=await inMeeting();
 view.hide();
 accounts.refresh=()=>assert.fail('a retained call should not need a fresh page');
 await view.openMessages({fromHall:true});
 assert.equal(view.view,room);
 assert.equal(room.visible,true);
 assert.equal(wc.loads.length,2);
 assert.equal(views.length,1);
 assert.equal(cookieCalls.length,1);
 assert.equal(view.hasActiveConference(),true);
});

test('messages, fuel and an invitation draft share a second surface without replacing the meeting',async()=>{
 const {view,room,wc,views,url}=await inMeeting();
 await view.openMessages();
 const inbox=view.view;
 assert.notEqual(inbox,room);
 assert.equal(inbox.visible,true);
 assert.equal(room.visible,false);
 assert.equal(wc.url,url);
 let blocked=false;
 inbox.webContents.emit('will-navigate',{preventDefault(){blocked=true;}},'https://cloud.example/social/conferences/');
 assert.ok(blocked);
 assert.equal(view.view,room);
 assert.equal(inbox.visible,false);
 await view.openFuel();
 assert.equal(view.view,inbox);
 await view.openConference();
 await view.draftSpace('网页空间：你好\ncloustra-space/1:card');
 await view.openConference();
 assert.equal(view.view,room);
 assert.equal(room.visible,true);
 assert.equal(views.length,2);
 assert.equal(wc.loads.length,2);
 await view.clear();
 assert.equal(wc.closed,true);
 assert.equal(inbox.webContents.closed,true);
 assert.equal(view.hasActiveConference(),false);
});

test('leaving or changing account sessions cannot restore a stale call',async()=>{
 const {view,wc,accounts}=await inMeeting();
 view.hide();
 accounts.data.session={id:'another'};
 assert.equal(view.hasActiveConference(),false);
 await assert.rejects(view.openMessages({fromHall:true}),/改变|取消/);
 assert.equal(view.opened,false);
 accounts.data.session={id:'signed-in'};
 wc.title='云舱会议';
 wc.emit('page-title-updated',{},wc.title);
 assert.equal(view.hasActiveConference(),false);
 await view.openMessages({fromHall:true});
 assert.equal(view.view.webContents.getURL(),'https://cloud.example/social/');
});

test('failure to prepare the inbox leaves the original room visible and usable',async()=>{
 const {view,room,wc}=await inMeeting();
 view.prepareMessages=async()=>{throw Error('offline');};
 await assert.rejects(view.openMessages(),/offline/);
 assert.equal(view.view,room);
 assert.equal(room.visible,true);
 assert.equal(wc.loads.length,2);
 assert.ok(!wc.closed);
});

test('switching surfaces keeps the meeting transport and does not share media permission grants',async()=>{
 const f=fixture({confirmMeetingMedia:async()=>true});
 let check,request;
 f.ses.setPermissionCheckHandler=fn=>{check=fn;};
 f.ses.setPermissionRequestHandler=fn=>{request=fn;};
 await f.view.openConference();
 const wc=f.view.view.webContents;
 await wc.loadURL(f.accounts.origin+'/social/conferences/001234567');
 wc.emit('page-title-updated',{},'云舱会议中 · Cloustra');
 const details=contents=>({isMainFrame:true,requestingUrl:contents.getURL(),mediaTypes:['audio'],mediaType:'audio'});
 const allowed=contents=>check(contents,'media',f.accounts.origin,details(contents));
 assert.ok(await new Promise(resolve=>request(wc,'media',resolve,details(wc))));
 assert.ok(allowed(wc));
 f.view.hide();
 assert.equal(allowed(wc),false);
 f.ses.setProxy=()=>assert.fail('never reconfigure a connected room');
 await f.view.openMessages();
 assert.equal(allowed(f.view.view.webContents),false);
 assert.equal(allowed(wc),false);
 await f.view.openConference();
 assert.ok(allowed(wc));
});

test('a background meeting ending releases its return shortcut and cannot steal focus',async()=>{
 const {view,wc}=await inMeeting();
 await view.openMessages();
 const messages=view.view;
 wc.emit('page-title-updated',{},'云舱会议 · Cloustra');
 assert.equal(view.resumeConference(),false);
 assert.equal(view.view,messages);
 assert.ok(messages.visible);
 await view.clear();
});

test('retains the English in-call view, restores bounds before revealing it and repaints once',async()=>{
 const {view,room,wc}=await inMeeting();
 wc.emit('page-title-updated',{},'In a meeting · Cloustra');
 view.hide();
 const events=[];
 room.isVisible=()=>room.visible;
 room.setVisible=visible=>{room.visible=visible;events.push(visible?'show':'hide');};
 room.setBounds=()=>events.push('bounds');
 wc.invalidate=()=>events.push('paint');
 assert.equal(view.resumeConference(),true);
 assert.deepEqual(events,['bounds','show','paint']);
 view.layout();
 assert.equal(events.filter(x=>x==='paint').length,1);
 wc.emit('page-title-updated',{},'Cloustra Meetings');
 assert.equal(view.resumeConference(),false);
});

test('language changes reach both the hidden conference and active community without reloading',async()=>{
 const {view,wc}=await inMeeting();
 await view.openMessages();
 const sent=[],messages=view.view.webContents;
 for(const page of [wc,messages])page.send=(channel,language)=>sent.push([page===wc?'conference':'social',channel,language]);
 view.setLanguage('en');
 assert.deepEqual(sent.sort(),[['conference','social:language','en'],['social','social:language','en']]);
 assert.ok(!wc.reloaded&&!messages.reloaded);
});

test('only trusted community frames get the initial language and later changes without the IPC event',async()=>{
 const {readFileSync}=await import('node:fs');
 const {runInNewContext}=await import('node:vm');
 const source=readFileSync(new URL('../space-preload.cjs',import.meta.url),'utf8');
 for(const [pathname,isMainFrame,origin,exposed] of [['/social/',true,'https://cloud.example',true],['/social/conferences/',true,'https://cloud.example',true],['/social/',false,'https://cloud.example',false],['/social/',true,'https://other.example',false],['/account/',true,'https://cloud.example',false]]){
  const api={},ipcRenderer=new EventEmitter();
  runInNewContext(source,{require:()=>({contextBridge:{exposeInMainWorld:(name,obj)=>api[name]=obj},ipcRenderer}),
   process:{isMainFrame,argv:['--cloustra-space-social-origin=https://cloud.example','--cloustra-language=en']},location:{origin,pathname}});
  assert.equal(!!api.cloustraCommunity,exposed);
  if(!exposed)continue;
  assert.equal(api.cloustraCommunity.language,'en');
  ipcRenderer.emit('social:language',{},'zh-CN');
  const changes=[];
  const off=api.cloustraCommunity.onLanguage((...args)=>changes.push(args));
  ipcRenderer.emit('social:language',{},'invalid');
  ipcRenderer.emit('social:language',{},'en');
  off();
  ipcRenderer.emit('social:language',{},'zh-CN');
  assert.deepEqual(changes,[['zh-CN'],['en']]);
 }
});
