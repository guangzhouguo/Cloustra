import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {documentTabCaller,reportDocumentTabs,requestDocumentTab} from '../document-tabs.mjs';

const id='11111111-1111-4111-8111-111111111111';
test('document tab reports are bounded and closing requests the existing page save flow',()=>{
 const sent=[],tab={view:{webContents:{send:(channel,value)=>sent.push({channel,value}),isDestroyed:()=>false}}};
 assert.equal(reportDocumentTabs(tab,{version:1,tabs:[{id,title:'文档.docx',dirty:true,path:'/ignored'}],activeId:id}),true);
 assert.deepEqual(tab.documentTabs,{tabs:[{id,title:'文档.docx',dirty:true}],activeId:id});
 requestDocumentTab(tab,'close',id);assert.deepEqual(sent,[{channel:'document-tabs:command',value:{action:'close',id}}]);assert.equal(tab.documentTabs.tabs.length,1);
 assert.throws(()=>requestDocumentTab(tab,'detach',id,{left:10,top:20}));
 reportDocumentTabs(tab,{version:1,tabs:[{id,title:'文档.pdf',dirty:true,detachable:true}],activeId:id});
 requestDocumentTab(tab,'detach',id,{left:-700,top:24});
 assert.deepEqual(sent.at(-1).value,{action:'detach',id,position:{left:-700,top:24}});
 requestDocumentTab(tab,'select',null);assert.equal(sent.at(-1).value.id,null);
 assert.throws(()=>requestDocumentTab(tab,'close',null));assert.throws(()=>requestDocumentTab(tab,'select','other'));
 const before=tab.documentTabs;for(const value of [{version:1,tabs:[{id,title:'x',dirty:false},{id,title:'x',dirty:false}],activeId:id},{version:1,tabs:[],activeId:id},{version:1,tabs:[{id,title:'x'.repeat(513),dirty:true}],activeId:id}])assert.throws(()=>reportDocumentTabs(tab,value));assert.equal(tab.documentTabs,before);
 tab.context={outdated:true};assert.throws(()=>requestDocumentTab(tab,'select',id));
});
test('only the current fixed console or local workbench main frame can report labels',()=>{
 const sender={mainFrame:{url:'https://host.example/computers/device/'}},event={sender,senderFrame:sender.mainFrame};
 const tab={gateway:true,context:{target:{url:'https://host.example/computers/device/'}},view:{webContents:sender}},tabs={items:[tab]};
 assert.equal(documentTabCaller(event,tabs),tab);
 assert.throws(()=>documentTabCaller({...event,senderFrame:{url:sender.mainFrame.url}},tabs));
 sender.mainFrame.url='https://host.example/computers/other/';assert.throws(()=>documentTabCaller(event,tabs));
 sender.mainFrame.url='https://other.example/computers/device/';assert.throws(()=>documentTabCaller(event,tabs));
 sender.mainFrame.url=tab.context.target.url;tab.context.outdated=true;assert.throws(()=>documentTabCaller(event,tabs));tab.context.outdated=false;
 tab.gateway=false;assert.throws(()=>documentTabCaller(event,tabs));tab.home=true;sender.mainFrame.url='http://127.0.0.1:4327/';assert.equal(documentTabCaller(event,tabs,'http://127.0.0.1:4327/'),tab);
});
test('console preload exposes the label bridge only at its fixed main-frame URL',()=>{
 const source=readFileSync(new URL('../console-preload.cjs',import.meta.url),'utf8');
 for(const [main,href,expected] of [[true,'https://host.example/computers/device/',true],[false,'https://host.example/computers/device/',false],[true,'https://host.example/other/',false],[true,'https://other.example/computers/device/',false]]){
  const exposed={},listeners=[];runInNewContext(source,{require:()=>({contextBridge:{exposeInMainWorld:(key,value)=>{exposed[key]=value;}},ipcRenderer:{}}),window:{addEventListener:name=>listeners.push(name)},process:{isMainFrame:main,argv:['--cloustra-console-url=https://host.example/computers/device/']},location:new URL(href),URL});
  assert.deepEqual(listeners,expected?['DOMContentLoaded']:[]);
  assert.equal(!!exposed.cloustraDocumentTabs,expected);assert.equal(exposed.cloustraFileSync,undefined);assert.equal(exposed.cloustraTaskBrowser,undefined);
 }
});

test('a classic workspace can take over the bar without hiding web, login or document controls',async()=>{
 const {inlineWorkspaceBar}=await import('../document-tabs.mjs');
 const tab={workspace:true,inlineToolbar:true,documentTabs:{activeId:null}};
 assert.equal(inlineWorkspaceBar(tab),true);
 assert.equal(inlineWorkspaceBar({...tab,expandedTools:true}),true);
 for(const extra of [{workspace:false},{inlineToolbar:false},{management:true},{taskId:'t'},{loginHandoffBar:true},{loadFailed:true},{context:{outdated:true}},{documentTabs:{activeId:id}}]){
  assert.equal(inlineWorkspaceBar({...tab,...extra}),false);
 }
 reportDocumentTabs(tab,{version:1,inline:true,tabs:[{id,title:'图片.png',dirty:false}],activeId:id});
 assert.equal(inlineWorkspaceBar(tab),true);
});

test('clipboard writes are limited to the visible, focused workbench and its own main frame',async()=>{
 const {allowWorkbenchClipboardWrite}=await import('../document-tabs.mjs');
 const home='http://127.0.0.1:5134/',remote='https://hub.test/computers/demo/';
 for(const url of [home,remote]){
  const sender={mainFrame:{url},isDestroyed:()=>false,isFocused:()=>true};
  const tab={home:url===home,gateway:url===remote,context:{target:{url}},view:{webContents:sender,getVisible:()=>true}};
  const tabs={items:[tab],current:()=>tab};
  const allowed=(details={})=>allowWorkbenchClipboardWrite(sender,{isMainFrame:true,requestingUrl:url,...details},tabs,home);
  assert.equal(allowed(),true);
  assert.equal(allowed({isMainFrame:false}),false);
  assert.equal(allowed({requestingUrl:'https://elsewhere.test/'}),false);
  assert.equal(allowed({requestingUrl:url+'api/file'}),false);
  sender.mainFrame.url=url+'api/file';assert.equal(allowed({requestingUrl:sender.mainFrame.url}),false);sender.mainFrame.url=url;
  assert.equal(allowWorkbenchClipboardWrite(sender,{isMainFrame:true,requestingUrl:url},{...tabs,current:()=>null},home),false);
  sender.isFocused=()=>false;assert.equal(allowed(),false);sender.isFocused=()=>true;
  tab.view.getVisible=()=>false;assert.equal(allowed(),false);tab.view.getVisible=()=>true;
  tab.context.outdated=true;assert.equal(allowed(),false);tab.context.outdated=false;
  tab.home=tab.gateway=false;assert.equal(allowed(),false);
 }
});
