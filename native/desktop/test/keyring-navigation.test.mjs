import test from 'node:test';
import {readFileSync} from 'node:fs';
import {EventEmitter} from 'node:events';
import {runInNewContext} from 'node:vm';
import assert from 'node:assert/strict';
import {DeviceWorkspaces} from '../device-workspaces.mjs';
import {targetPartition} from '../browser-target.mjs';
import {keyringNavigation} from '../keyring-navigation.mjs';

const home='http://127.0.0.1:4327/',entry=home+'?keyringOverlay=1';
const remoteId='01234567-89ab-cdef-0123-456789abcdef',url='https://hub.example/computers/'+remoteId+'/';
const devURL='https://hub.example:8445/';
function fixture(dev=false,brain=false){
 const target={url,id:url,accountId:'owner'},developmentTarget={...target,development:true,url:devURL};
 const local={id:'local',local:true,available:true,name:'Air'};
 const remote={id:url,target,developmentTarget,hostId:remoteId,name:brain?'Mini':'Linux',available:true,status:'online'};
 const catalog={accountId:'owner',selectedId:url,get:id=>id===url?remote:id==='local'?local:null,
  resolve:id=>id,select(){assert.fail('must not switch workspaces');}};
 const main=new EventEmitter(),children=[];
 Object.assign(main,{isDestroyed:()=>false,isFocused:()=>true,contentView:{children,addChildView(view){children.push(view);},removeChildView(view){children.splice(children.indexOf(view),1);}}});
 const f={main,children,bounds:{x:0,y:48,width:1200,height:650},language:'zh-CN',sent:[]};
 function createView(address){
  const wc=Object.assign(new EventEmitter(),{
   mainFrame:{url:address},isDestroyed(){return !!this.destroyed;},isFocused(){return this.focused;},focused:true,
   focus(){this.focused=true;},setWindowOpenHandler(fn){this.popup=fn;},
   send(...args){f.sent.push(args);},
   async loadURL(value){this.mainFrame.url=value;this.emit('did-navigate',{},value,200);await f.delay;this.emit('dom-ready');},
   close(){this.destroyed=true;this.emit('destroyed');},
  });
  return {webContents:wc,setBackgroundColor(value){this.color=value;},getBounds:()=>f.bounds,setBounds(bounds){this.bounds=bounds;},
   setVisible(value){this.visible=value;},getVisible(){return this.visible!==false;}};
 }
 const chosen=dev?developmentTarget:target;
 const air={id:'local',deviceId:'local',home:true,view:createView(home),workspace:true,context:{mode:'local'}};
 const source={id:url,deviceId:url,gateway:true,view:createView(chosen.url+'?app=codex&workspaceSession=original'),
  context:{mode:'connected',target:{...chosen},id:targetPartition(chosen)},workspace:true};
 const tabs={items:[air,source],current(){return this.active;},active:source,hidden:false,layout(){},select(){assert.fail('must not select another tab');}};
 const spaces=new DeviceWorkspaces({catalog,tabs,home,localContext:air.context,developmentDevices:dev?[url]:[],onChange(){}});
 spaces.consoleContexts.set(url,source.context);
 const accounts={generation:1,data:{account:{id:'owner',brainId:brain?remoteId:'brain'},session:{id:'session',expiresAt:Date.now()+60000},
  hosts:[{id:remoteId,name:remote.name,url,developmentUrl:devURL},...brain?[]:[{id:'brain',name:'Mini'}]]},credential(id){assert.equal(id,'owner');}};
 const nav=keyringNavigation({tabs,accounts,home,workspaces:spaces,window:main,blocked:()=>f.blocked,
  language:()=>f.language,createView:(address,options)=>{
   assert.equal(address,entry);
   f.options=options;return f.layer=createView('about:blank');
  }});
 const event=tab=>({sender:tab.view.webContents,senderFrame:tab.view.webContents.mainFrame});
 const overlay=()=>event({view:f.layer});
 return Object.assign(f,{accounts,tabs,air,source,spaces,remote,nav,event,overlay,open:mode=>nav.navigate(event(source),'open',mode),
  close:()=>nav.navigate(overlay(),'close')});
}

for(const dev of [false,true])for(const brain of [false,true])test('stays in '+(brain?'Mini':'Linux')+' workspace at '+(dev?'development':'standard')+' entrance',async()=>{
 const f=fixture(dev,brain),before=f.source.view.webContents.mainFrame.url;
 assert.equal(await f.open(),true);
 f.source.view.webContents.emit('did-start-navigation',{},before,true,true);
 assert.equal(f.nav.opened,true);
 assert.equal(f.tabs.current(),f.source);assert.equal(f.spaces.consoleTab,f.source);
 assert.equal(f.children.length,1);assert.equal(f.children[0],f.layer);
 assert.equal(f.overlay().senderFrame.url,entry);assert.deepEqual(f.layer.bounds,f.bounds);
 assert.equal(f.layer.visible,true);assert.equal(f.nav.owns(f.overlay()),true);
 f.nav.assertOverlay(f.overlay());
 assert.deepEqual(f.nav.devices(f.accounts.data.hosts),{remote:true,selected:brain?'Mini':'Linux',brain:'Mini',selectedBrain:brain});
 f.bounds={...f.bounds,width:530};f.nav.refresh();assert.deepEqual(f.layer.bounds,f.bounds);
 assert.equal(await f.nav.navigate(f.event(f.source),'close'),false);
 assert.equal(await f.open(),false);
 assert.equal(await f.close(),true);assert.equal(await f.close(),false);
 assert.equal(f.nav.opened,false);assert.equal(f.children.length,0);assert.equal(f.layer.webContents.destroyed,true);
 assert.equal(f.tabs.current(),f.source);assert.equal(f.source.view.webContents.mainFrame.url,before);
 assert.equal(f.spaces.catalog.selectedId,url);
});

test('the trusted overlay starts in the desktop language and follows changes without reopening',async()=>{
 const f=fixture(true,true);
 f.language='en';
 assert.equal(await f.open(),true);
 assert.deepEqual(f.options,{language:'en',mode:'credentials'});
 const first=f.layer;
 f.nav.refresh();
 assert.deepEqual(f.sent,[]);
 f.language='zh-CN';f.nav.refresh();f.nav.refresh();
 f.language='en';f.nav.refresh();
 assert.equal(f.layer,first);
 assert.deepEqual(f.sent,[['keyring:language','zh-CN'],['keyring:language','en']]);
 await f.close();f.language='zh-CN';f.nav.refresh();
 assert.equal(f.sent.length,2);
});

test('model requests use the same trusted URL and retain language changes while loading',async()=>{
 const f=fixture(false,true);
 for(const mode of ['other',{mode:'model'},null])assert.equal(await f.open(mode),false);
 let finish;
 f.delay=new Promise(done=>{finish=done;});
 const opening=f.open('model');
 assert.deepEqual(f.options,{language:'zh-CN',mode:'model'});
 f.language='en';f.nav.refresh();
 assert.deepEqual(f.sent,[]);
 finish();
 assert.equal(await opening,true);
 assert.equal(f.overlay().senderFrame.url,entry);
 assert.deepEqual(f.sent,[['keyring:language','en']]);
 assert.equal(await f.close(),true);
});

test('inactive, unpaired, blocked, stale or mismatched consoles cannot open a keyring',async()=>{
 for(const change of [f=>{f.tabs.hidden=true;},f=>{f.source.context.outdated=true;},f=>{f.blocked=true;},
  f=>{delete f.source.context.target.accountId;},f=>{f.accounts.data.account.id='other';},f=>{f.remote.hostId='unknown';},
  f=>{f.source.context.target.id='other';},f=>{f.source.view.webContents.mainFrame.url='https://other.example/';},
  f=>{f.source.view.webContents.focused=false;},f=>{f.tabs.active=f.air;},f=>{f.accounts.data.session.expiresAt=0;}]){
  const f=fixture();change(f);assert.equal(await f.open(),false);assert.equal(await f.open('model'),false);assert.equal(f.children.length,0);
 }
 const f=fixture();
 assert.equal(await f.nav.navigate({...f.event(f.source),senderFrame:{url}},'open'),false);
 assert.equal(await f.nav.navigate(f.event(f.source),'model-setup'),false);
 assert.equal(await f.nav.navigate(f.event(f.source),'ready'),false);
 assert.equal(await f.nav.navigate(f.event(f.source),'close'),false);
});

test('only the exact isolated main document can submit and close',async()=>{
 const f=fixture();await f.open();
 const nested={...f.overlay(),senderFrame:{url:entry}};
 for(const event of [nested,f.event(f.source),f.event(f.air)]){
  assert.throws(()=>f.nav.assertOverlay(event));
  assert.equal(await f.nav.navigate(event,'close'),false);
 }
 assert.deepEqual(f.overlay().sender.popup({}),{action:'deny'});
 let denied=false;
 f.overlay().sender.emit('will-navigate',{preventDefault(){denied=true;}},home);
 assert.equal(denied,true);
 f.overlay().senderFrame.url=entry+'&extra=1';
 assert.throws(()=>f.nav.assertOverlay(f.overlay()));
 f.nav.clear();
});

test('account, device and document changes destroy the isolated view without changing the selection',async()=>{
 for(const change of [f=>{f.accounts.generation++;},f=>{f.spaces.generation++;},f=>{f.source.context.outdated=true;},
  f=>{f.accounts.data.account.brainId=remoteId;},f=>{f.accounts.data.session.id='new';},f=>{f.remote.available=false;},
  f=>{f.tabs.items.pop();},f=>{f.source.view.webContents.mainFrame={url};},f=>{f.tabs.active=f.air;},
  f=>{f.source.view.webContents.mainFrame.url=url+'?workspaceSession=other';},f=>{f.tabs.hidden=true;},
  f=>{f.source.view.webContents.emit('destroyed');},f=>{f.main.emit('minimize');},f=>{f.layer.webContents.emit('render-process-gone');}]){
  const f=fixture();await f.open();const event=f.overlay();
  change(f);const selected=f.tabs.current();f.nav.refresh();
  assert.throws(()=>f.nav.assertOverlay(event));
  assert.equal(f.nav.opened,false);assert.equal(f.children.length,0);
  assert.equal(f.tabs.current(),selected);
 }
});

test('stale completion cannot replace or close a newer view',async()=>{
 const f=fixture();let finish;
 f.delay=new Promise(resolve=>{finish=resolve;});
 const opening=f.open();const stale=f.overlay();f.nav.clear();
 f.delay=undefined;assert.equal(await f.open(),true);
 finish();assert.equal(await opening,false);
 assert.equal(await f.nav.navigate(stale,'close'),false);
 assert.equal(f.nav.opened,true);assert.equal(await f.close(),true);
});

function preload(file,location,active=true,main=true,args=[]){
 const calls=[],api={};
 const ipcRenderer=Object.assign(new EventEmitter(),{invoke:async(...args)=>{calls.push(args);return true;}});
 const bridge={ipcRenderer,contextBridge:{exposeInMainWorld:(name,value)=>{api[name]=value;}}};
 const argv=['--cloustra-console-url='+url,'--cloustra-keyring-url='+entry,'--cloustra-workbench-origin='+new URL(home).origin,...args];
 runInNewContext(readFileSync(new URL('../'+file+'-preload.cjs',import.meta.url),'utf8'),{
  process:{argv,isMainFrame:main},location:new URL(location),URL,require:name=>{assert.equal(name,'electron');return bridge;},
  navigator:{userActivation:{isActive:active}},window:{addEventListener(){}},
 });
 return {calls,api,ipcRenderer,bar:api.cloustraWorkspaceBar};
}
test('connected preload accepts only a user click and never exposes vault APIs',async()=>{
 const connected=preload('console',url),passive=preload('console',url,false);
 assert.equal(connected.api.cloustraPersonalKeyring,undefined);
 assert.equal(connected.api.cloustraKeyringOverlay,undefined);
 assert.equal(connected.bar.openModelSetup,undefined);
 assert.equal(connected.bar.closeKeyring,undefined);
 assert.equal(connected.bar.onKeyringOpen,undefined);
 assert.equal(preload('console',url,true,false).bar,undefined);
 assert.equal(await passive.bar.openKeyring(),false);assert.equal(await passive.bar.openKeyring('model'),false);assert.deepEqual(passive.calls,[]);
 assert.equal(await connected.bar.openKeyring('ignored'),true);
 assert.equal(await connected.bar.openKeyring('model'),true);
 assert.deepEqual(connected.calls,[['keyring:navigate','open'],['keyring:navigate','open','model']]);
 const local=preload('workbench',home);
 assert.equal(local.bar.onKeyringOpen,undefined);
 assert.equal(typeof local.api.cloustraPersonalKeyring.trustWebsite,'function');
});
test('overlay preload is a loopback-only bridge, with no device trust, workspace or host controls',async()=>{
 const file='keyring-overlay';
 for(const address of [home,url,entry+'&modelSetup=1',entry+'&x=1',entry+'#test','https://hub.example/?keyringOverlay=1'])
  assert.deepEqual(preload(file,address).api,{});
 assert.deepEqual(preload(file,entry,true,false).api,{});
 const f=preload(file,entry);
 assert.equal(f.api.cloustraKeyringOverlay.mode,'credentials');
 assert.equal(f.api.cloustraKeyringOverlay.language,'zh-CN');
 assert.deepEqual(Object.keys(f.api).sort(),['cloustraKeyringOverlay','cloustraPersonalKeyring']);
 assert.deepEqual(Object.keys(f.api.cloustraPersonalKeyring).sort(),['connect','send']);
 await f.api.cloustraPersonalKeyring.connect();await f.api.cloustraPersonalKeyring.send('handle',null);
 await f.api.cloustraKeyringOverlay.close();
 assert.deepEqual(f.calls,[['keyring:operation',null],['keyring:operation','handle',null],['keyring:navigate','close']]);
});
test('the isolated preload relays language values only, including changes before React subscribes',()=>{
 const f=preload('keyring-overlay',entry,true,true,['--cloustra-language=en','--cloustra-keyring-mode=model']);
 const overlay=f.api.cloustraKeyringOverlay;
 assert.equal(overlay.language,'en');
 assert.equal(overlay.mode,'model');
 const change=value=>f.ipcRenderer.emit('keyring:language',{sender:'private'},value);
 change('zh-CN');
 const received=[];
 const stop=overlay.onLanguage((...args)=>received.push(args));
 change({language:'en'});change('other');change('en');stop();change('zh-CN');
 assert.deepEqual(received,[['zh-CN'],['en']]);
 assert.deepEqual(f.calls,[]);
});
for(const file of ['workbench','keyring-overlay'])test(file+' sends only the model setup query or sealed input to IPC',async()=>{
 const f=preload(file,file==='workbench'?home:entry);
 const send=f.api.cloustraPersonalKeyring.send;
 const input={model:'deepseek-flash',ticket:remoteId,publicKey:Buffer.alloc(65,4).toString('base64'),
  box:{iv:Buffer.alloc(12).toString('base64'),data:Buffer.alloc(48).toString('base64')}};
 const op={action:'model-setup',input},query={action:'model-setup',input:null};
 const owner={publicKey:Buffer.alloc(91,1).toString('base64'),signature:Buffer.alloc(64,2).toString('base64')};
 const unsigned={ticket:input.ticket,publicKey:input.publicKey,intent:'edit',box:input.box};
 const edit={...unsigned,owner};
 const manage={...edit,intent:'manage',box:{...edit.box,data:'A'.repeat(16384)}};
 for(const value of ['plain-input',{...input,apiKey:'plain-input'},{...input,model:'untrusted'},
  {...manage,apiKey:'plain-input'},{...manage,owner:undefined},{...manage,box:{...manage.box,data:'A'.repeat(16388)}},
  {...edit,box:manage.box},{...input,box:manage.box},{...manage,owner:{...owner,apiKey:'plain-input'}},
  unsigned,{...edit,owner:{...owner,apiKey:'plain-input'}},{...edit,owner:{...owner,signature:'bad'}},
  {...edit,owner:{...owner,publicKey:'bad'}},{...input,owner},
  {...edit,apiKey:'plain-input'},{...edit,model:input.model},{...edit,intent:'other'},{...edit,box:{...edit.box,key:'plain-input'}},
  {...input,ticket:'not-a-ticket'},{...input,publicKey:'plain-input'},{...input,box:{...input.box,key:'plain-input'}},
  {...input,box:{...input.box,data:'plain-input'}},{...input,box:{...input.box,iv:'bad'}}])
  await assert.rejects(send(remoteId,{...op,input:value}));
 await assert.rejects(send(remoteId,{...op,apiKey:'plain-input'}));
 await assert.rejects(send(remoteId,{...query,apiKey:'plain-input'}));
 await assert.rejects(send(null,op));
 assert.deepEqual(f.calls,[]);
 const pro={...op,input:{...input,model:'deepseek-v4-pro'}};
 const requests=[query,op,pro,{...op,input:edit},{...op,input:manage}];
 for(const request of requests)await send(remoteId,request);
 assert.deepEqual(f.calls,requests.map(request=>['keyring:operation',remoteId,request]));
});
