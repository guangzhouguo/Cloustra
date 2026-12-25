import test from 'node:test';
import assert from 'node:assert/strict';
import {hostBrowserTarget,HostBrowserController} from '../host-browser.mjs';
test('host selection uses local loopback or the selected host, independently of the account brain',()=>{
 const local={},remote={},context={mode:'connected',target:{url:'https://host.example/computers/own/'},controlSession:remote};
 assert.deepEqual(hostBrowserTarget({mode:'local'},'http://127.0.0.1:4327/',local),{home:'http://127.0.0.1:4327/',session:local});
 assert.deepEqual(hostBrowserTarget(context,'http://127.0.0.1:4327/',local),{home:context.target.url,session:remote});
 assert.throws(()=>hostBrowserTarget({...context,outdated:true},'http://127.0.0.1:4327/',local));assert.throws(()=>hostBrowserTarget({mode:'local'}));
});
test('host bridge is restricted to its exact authorized top-level entry and current context',()=>{
 const sender={mainFrame:{url:'https://host.example/computers/own/?hostBrowser=1'}},tab={hostBrowser:true,hostHome:'https://host.example/computers/own/',view:{webContents:sender},context:{}};
 const controller=new HostBrowserController({tabs:{items:[tab]}}),event={sender,senderFrame:sender.mainFrame};assert.equal(controller.trusted(event),tab);
 for(const url of ['https://host.example/computers/foreign/?hostBrowser=1','https://other.example/computers/own/?hostBrowser=1','https://host.example/computers/own/']){sender.mainFrame.url=url;assert.throws(()=>controller.trusted(event));}
 sender.mainFrame.url='https://host.example/computers/own/?hostBrowser=1';assert.throws(()=>controller.trusted({...event,senderFrame:{url:sender.mainFrame.url}}));tab.context.outdated=true;assert.throws(()=>controller.trusted(event));
});
test('a destroyed view cannot receive delayed commands',()=>{
 const controller=new HostBrowserController({tabs:{items:[]}});controller.send({view:null},{kind:'reload'});controller.send({view:{}},{kind:'reload'});controller.send({view:{webContents:{isDestroyed:()=>true}}},{kind:'reload'});
});

test('closing an opening portal identifies its lifetime even before a remote page id exists',async()=>{
 const sent=[],controller=new HostBrowserController({tabs:{items:[]}}),tab={hostRequestId:'2121b12a-1067-4025-88e2-609199433960',hostHome:'https://host.test/',hostSession:{fetch:async(url,options)=>{if(url.endsWith('/api/bootstrap'))return new Response('{"csrfToken":"fixture"}');sent.push({url,body:JSON.parse(options.body)});return Response.json({closed:true});}}};
 await controller.closeTab(tab);assert.equal(sent.length,1);assert.equal(sent[0].url,'https://host.test/api/browser/chrome/interactions/close-window');assert.equal(sent[0].body.windowId,tab.hostRequestId);
});

test('failed close remains an explicit error so the caller can retain and retry the tab',async()=>{
 const controller=new HostBrowserController({tabs:{items:[]}}),tab={hostRequestId:'2121b12a-1067-4025-88e2-609199433960',hostHome:'https://host.test/',hostSession:{fetch:async url=>url.endsWith('/api/bootstrap')?Response.json({csrfToken:'fixture'}):Response.json({error:'offline'},{status:503})}};
 await assert.rejects(controller.closeTab(tab),/offline/);
});

test('ordinary local and connected pages use native views with their respective sessions',()=>{
 const local={mode:'local'},nativeTab={native:true},calls=[];const controller=new HostBrowserController({tabs:{items:[]},nativeLocal:{open:(url,options)=>{calls.push({url,options});return nativeTab;},restore:(url,_entry,options)=>({url,options,native:true})}});
 assert.equal(controller.open('https://fixture.test/',{context:local,deviceId:'local'}),nativeTab);assert.equal(calls.length,1);assert.equal(calls[0].options.context,local);assert.equal(controller.restore('https://fixture.test/',{}, {context:local}).native,true);
 assert.throws(()=>controller.open('https://fixture.test/',{context:{mode:'connected'}}));assert.equal(calls.length,1);
});

test('refresh on an authorization failure reconnects the portal without replaying a website reload',()=>{
 let reloads=0,sends=0;const controller=new HostBrowserController({tabs:{items:[]}}),tab={hostBrowser:true,hostReady:true,hostRequestId:'same-open',hostTabId:'same-page',hostState:{error:'尚未建立安全连接，请刷新后重试。'},view:{webContents:{reload:()=>reloads++,isDestroyed:()=>false,send:()=>sends++}}};
 controller.command(tab,'reload');assert.equal(reloads,1);assert.equal(sends,0);assert.equal(tab.hostTabId,'same-page');assert.equal(tab.hostRequestId,'same-open');
 tab.hostReady=true;tab.hostState={selected:true};controller.command(tab,'reload');assert.equal(reloads,1);assert.equal(sends,1);
 controller.reconnect(tab);assert.equal(reloads,2);assert.equal(sends,1);tab.context={outdated:true};assert.throws(()=>controller.reconnect(tab));
});

test('a bound lifetime close never falls through to close another selected page',async()=>{
 const sent=[],controller=new HostBrowserController({tabs:{items:[]}}),tab={hostRequestId:'2121b12a-1067-4025-88e2-609199433960',hostTabId:'selected-other-page',hostHome:'https://host.test/',hostSession:{fetch:async url=>{if(url.endsWith('/api/bootstrap'))return Response.json({csrfToken:'fixture'});sent.push(url);return Response.json({closed:true,matched:true});}}};
 await controller.closeTab(tab);assert.equal(sent.length,1);assert(sent[0].endsWith('/interactions/close-window'));
});


test('the legacy manager cannot silently create a DOM page',()=>{
 const controller=new HostBrowserController({tabs:{items:[],add:()=>{throw Error('unexpected view');}}});
 assert.throws(()=>controller.open('cloustra://newtab/',{context:{mode:'local'},manage:true}),/原生网页目录/);
});
