import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {createOfficialMail} from '../official-mail.mjs';
import {targetPartition} from '../browser-target.mjs';
import {PageEndpoint} from '../page-handoff/endpoint.mjs';
import {NativeHostPages} from '../native-browser/host-pages.mjs';

const home='http://127.0.0.1:4327/';
const entry='https://hub.example/computers/11111111-1111-4111-8111-111111111111/';
const address='owner@example.test';
function fixture(local=false){
 const target={id:entry,url:entry,accountId:'owner'};
 const session={},deviceId=local?'local':entry;
 const context=local?{id:'local',mode:'local',session}:{id:targetPartition(target),mode:'connected',target,session,mailReady:false,carrierReady:true,
  async prepareMailWebsite(){this.mailSession={};this.mailReady=true;}};
 context.track=(wc,options)=>{wc.tracked=options;};
 const sender={mainFrame:{url:(local?home:entry)+'?mail=1'}},event={sender,senderFrame:sender.mainFrame};
 const caller={id:'workspace',home:local,workspace:true,gateway:!local,context,deviceId,view:{webContents:sender}};
 const tabs={
  current(){return this.items.find(t=>t.id===this.active);},active:caller.id,items:[caller],
  window:{getContentSize:()=>[1024,900]},
  add(url,{context,deviceId,preparedWebsite}){
   const tab={id:'website-'+this.items.length,url,context,deviceId,view:preparedWebsite};
   this.items.push(tab);
   return tab;
  },
  select(id){this.active=id;},
 };
 const accounts={data:{account:{id:'owner'}},generation:1,credential:id=>assert.equal(id,'owner')};
 const ws={generation:1,selected:{id:deviceId,available:true},context,status:'ready',consoleTab:caller,
  permitsWebTabAction:t=>!!t&&!t.sensitive,localWorkspace:local,targetFor:()=>target};
 const contents=[];
 const createView=used=>{
  assert.equal(used,local?session:context.mailSession);
  const wc=Object.assign(new EventEmitter(),{
   session:used,url:'',calls:[],address,loads:0,getURL(){return this.url;},
   isDestroyed(){return !!this.dead;},close(){this.dead=true;this.emit('destroyed');},
   setWindowOpenHandler(handler){this.popup=handler;},async loadURL(url){this.loads++;this.url=url;},
   async executeJavaScriptInIsolatedWorld(world,[{code}]){
    assert.equal(world,1042);this.calls.push(code);
    if(this.intercept)return this.intercept();
    const node=extras=>({closest:()=>null,checkVisibility:()=>true,getClientRects:()=>[{}],getAttribute:()=>null,...extras});
    // Exercise the real serialized script using a tiny isolated provider DOM.
    const identity=node({innerText:this.address});
    const compose=node({innerText:'Compose',click:()=>{this.clicked=(this.clicked??0)+1;}});
    const document={querySelectorAll:selector=>{
     if(selector.startsWith('#gb ')||selector.startsWith('#useraddr,'))return [identity];
     if(selector.startsWith('[gh="cm"]')||selector.startsWith('#composebtn'))return [compose];
     if(selector.startsWith('[contenteditable')&&this.draft)return [node({})];
     return [];
    }};
    const window={};window.top=window;
    return runInNewContext(code,{location:{href:this.url},URL,document,window});
   },
  });
  contents.push(wc);
  return {webContents:wc,setVisible:v=>assert.equal(v,false),setBounds:()=>{}};
 };
 const api=createOfficialMail({tabs,accounts,workspace:()=>ws,home,createView});
 const open=(action='inbox',provider='gmail',email=address)=>api.open(event,provider,email,action);
 return {api,tabs,caller,ws,context,accounts,event,contents,open};
}
test('preparation is private, selecting a verified tab does not navigate or duplicate a draft',async()=>{
 for(const local of [true,false])for(const provider of ['gmail','qq']){
  const f=fixture(local);
  if(!local)f.ws.status='unknown'; // restored connected workspace
  await f.open('prepare',provider);await f.open('prepare',provider);
  assert.equal(f.contents.length,local?1:0);assert.equal(f.tabs.current(),f.caller);
  assert.equal(f.tabs.items.length,1);
  if(local){
   const [pending]=f.contents;
   assert.equal(f.api.isPreparing(pending),true);
   assert.equal(pending.popup().action,'deny');assert.equal(pending.calls.length,0);
  }else assert.equal(f.context.mailSession,undefined);
  assert.equal(await f.open('compose',provider),true);
  const [wc]=f.contents;
  assert.deepEqual(wc.tracked,{restore:true});
  assert.equal(wc.getURL(),provider==='gmail'?'https://mail.google.com/mail/u/0/#inbox':'https://mail.qq.com/');
  if(!local)assert.notEqual(f.context.session,wc.session);
  assert.equal(wc.clicked,1);assert.equal(f.api.isPreparing(wc),false);
  const tab=f.tabs.current();
  assert.equal(tab.context,f.context);assert.equal(tab.view.webContents,wc);assert.equal(tab.returnWorkspaceId,f.caller.id);
  wc.draft=true;f.tabs.select(f.caller.id);
  assert.equal(await f.open('compose',provider),true);
  assert.equal(f.tabs.current(),tab);assert.equal(wc.clicked,1);assert.equal(wc.loads,1);
  f.api.reset();assert.equal(wc.isDestroyed(),false);
 }
});
test('connected Gmail waits for host identity beyond four seconds without opening early',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout']});
 const f=fixture(),prepare=f.context.prepareMailWebsite.bind(f.context);
 let release;
 f.context.prepareMailWebsite=async()=>{await new Promise(resolve=>{release=resolve;});await prepare();};
 const opening=f.open('compose');
 t.mock.timers.tick(4100);
 await new Promise(setImmediate);
 assert.equal(f.contents.length,0);
 release();
 assert.equal(await opening,true);
 assert.equal(f.contents.length,1);
 assert.equal(f.contents[0].loads,1);
 assert.equal(f.contents[0].clicked,1);
});
test('a cold host route starts while the isolated mailbox prepares, only on explicit open',async()=>{
 const f=fixture();
 f.context.carrierReady=false;
 f.context.activate=()=>{f.context.carrierReady=true;};
 await f.open('prepare');
 assert.equal(f.context.carrierReady,false);
 const prepare=f.context.prepareMailWebsite.bind(f.context);
 let started;
 f.context.prepareMailWebsite=()=>{started=f.context.carrierReady;return prepare();};
 assert.equal(await f.open(),true);
 assert.equal(started,true);
});
test('a returning mailbox can become verifiable again without reloading or replaying compose',async()=>{
 const f=fixture();
 assert.equal(await f.open(),true);
 const tab=f.tabs.current(),wc=tab.view.webContents;
 f.tabs.select(f.caller.id);
 wc.intercept=()=>{delete wc.intercept;return false;};
 assert.equal(await f.open('compose'),true);
 assert.equal(f.tabs.current(),tab);
 assert.equal(f.contents.length,1);assert.equal(wc.loads,1);
 assert.equal(wc.clicked,1);
 f.tabs.select(f.caller.id);
 wc.address='other@example.test';
 assert.equal(await f.open('compose'),false);
 assert.equal(f.tabs.current(),f.caller);assert.equal(wc.clicked,1);
});
test('the host sync and page probe share a deadline and a late probe cannot compose',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout']});
 const f=fixture(),prepare=f.context.prepareMailWebsite.bind(f.context);
 let finish;
 f.context.prepareMailWebsite=async()=>{await new Promise(resolve=>setTimeout(resolve,6000));await prepare();};
 f.context.track=wc=>{
  wc.url='https://mail.google.com/mail/u/0/#inbox';
  wc.intercept=()=>new Promise(resolve=>{finish=resolve;});
 };
 const opening=f.open('compose');
 t.mock.timers.tick(6000);
 await new Promise(setImmediate);
 assert.equal(typeof finish,'function');
 t.mock.timers.tick(6000);
 await new Promise(setImmediate);
 assert.equal(f.contents[0].isDestroyed(),true);
 finish(true);
 assert.equal(await opening,false);
 assert.equal(f.tabs.current(),f.caller);
 assert.equal(f.contents[0].calls.length,1);
});
test('rejects mismatched mailbox, stale account, non-owner and unsupported operations',async()=>{
 const f=fixture(true);
 for(const action of ['send','open','close','refresh','delete'])assert.equal(await f.open(action),false);
 assert.equal(await f.open('prepare','https://arbitrary.test/'),false);
 assert.equal(await f.open('prepare','qq','bad\n@example.test'),false);
 assert.equal(f.contents.length,0);
 await f.open('prepare');
 const [wc]=f.contents;wc.address='wrong@example.test';
 assert.equal(await f.open('compose'),false);assert.equal(wc.clicked,undefined);
 assert.equal(wc.isDestroyed(),true);assert.equal(f.tabs.items.length,1);
 for(const mutate of [g=>g.accounts.data.account.id='switched',g=>g.context.outdated=true,
  g=>g.ws.selected.id='other',g=>g.tabs.hidden=true,g=>g.ws.context={mode:'local',session:{}},
  g=>g.event.senderFrame={...g.event.senderFrame}]){
  const g=fixture();mutate(g);
  assert.equal(await g.open('inbox'),false);assert.equal(g.contents.length,0);
 }
});
test('device changes while loading, pending reauthentication and interrupted requests fail closed',async()=>{
 const remote=fixture();
 remote.context.prepareMailWebsite=async()=>{};
 assert.equal(await remote.open('compose'),false);assert.equal(remote.contents.length,0);
 remote.context.mailSession=remote.context.session;remote.context.mailReady=true;
 assert.equal(await remote.open('compose'),false);assert.equal(remote.contents.length,0);
 const f=fixture(true);await f.open('prepare');
 const [wc]=f.contents;wc.intercept=()=>{f.ws.generation++;return true;};
 assert.equal(await f.open('compose'),false);assert.equal(wc.clicked,undefined);
 assert.equal(f.tabs.current(),f.caller);assert.equal(wc.isDestroyed(),true);
 const g=fixture(true);await g.open('prepare');
 const [staged]=g.contents;
 let stopped=false;
 staged.emit('will-redirect',{preventDefault:()=>{stopped=true;}},'https://bad.example/path');
 assert.equal(stopped,true);assert.equal(staged.isDestroyed(),true);
 const h=fixture(true);await h.open('prepare');
 h.accounts.generation++;h.api.onChange();assert.equal(h.contents[0].isDestroyed(),true);
});
test('no automatic click replay when the selected device changes or a second action races',async()=>{
 const f=fixture(true);await f.open('prepare');
 const [wc]=f.contents;
 let release;
 wc.intercept=()=>new Promise(resolve=>{release=resolve;});
 const first=f.open('compose');
 assert.equal(await f.open('compose'),false);
 f.ws.selected.id='new';release(true);
 assert.equal(await first,false);assert.equal(wc.calls.length,1);assert.equal(wc.clicked,undefined);
});
test('mail launch bridge is scoped to top-level workspace and requires user activation',async()=>{
 for(const [name,base] of [['workbench',home],['console',entry]]){
  const context=(active,main=true)=>{
   const exposed={},calls=[];
   const arg=name==='workbench'?'--cloustra-workbench-origin='+new URL(base).origin:'--cloustra-console-url='+base;
   const ipcRenderer={on(){},invoke:async(...args)=>{calls.push(args);return true;}};
   runInNewContext(readFileSync(new URL('../'+name+'-preload.cjs',import.meta.url),'utf8'),{
    require:()=>({contextBridge:{exposeInMainWorld:(k,v)=>exposed[k]=v},ipcRenderer}),
    window:{addEventListener(){}},process:{isMainFrame:main,argv:[arg]},navigator:{userActivation:{isActive:active}},location:new URL(base),URL,
   });
   return {api:exposed.cloustraOfficialMail,calls};
  };
  assert.equal(context(true,false).api,undefined);
  const hidden=context(false);
  assert.equal(await hidden.api.open('qq',address,'compose'),false);
  assert.equal(await hidden.api.prepare('qq',address),undefined);
  assert.deepEqual(hidden.calls,[['official-mail:open','qq',address,'prepare']]);
  const active=context(true);
  assert.equal(await active.api.open('qq',address,'send'),false);
  assert.equal(await active.api.open('gmail',address,'inbox'),true);
  assert.deepEqual(active.calls,[['official-mail:open','gmail',address,'inbox']]);
 }
});

test('mail tabs and popups are private to the desktop, even on the host',async()=>{
 const context={},local=[false,true].map(popup=>({id:String(popup),context,officialMail:true,popup,
   view:{webContents:{isDestroyed:()=>false,getURL:()=>'https://mail.qq.com/',getTitle:()=>'Private'}}}));
 const tabs={items:local},endpoint=new PageEndpoint({tabs,context});
 assert.deepEqual(endpoint.pages(),[]);
 assert.deepEqual(new NativeHostPages({tabs,context}).list().pages,[]);
});
