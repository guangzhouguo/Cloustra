import test from 'node:test';
import assert from 'node:assert/strict';

test('restored account pages require a current owned device and exact normal or development target',async()=>{
 const {ownedWebsiteTarget}=await import('../browser-state.mjs');
 const target={id:'https://hub.example/computers/self/',url:'https://hub.example/computers/self/',accountId:'owner'};
 const dev={...target,url:'https://hub.example:8445/',development:true};
 const device={available:true,target,developmentTarget:dev};
 const catalog={resolve:id=>id===target.id?'local':id,get:id=>id==='local'?device:undefined};
 assert.equal(ownedWebsiteTarget({...target},catalog,'owner'),target);
 assert.equal(ownedWebsiteTarget({...dev,development:undefined},catalog,'owner'),dev,'restoring uses the current directory flags');
 for(const input of [{...target,accountId:'other'},{...target,url:'https://evil.example/'},{...target,id:'https://hub.example/computers/foreign/'},null])assert.equal(ownedWebsiteTarget(input,catalog,'owner'),null);
 device.available=false;assert.equal(ownedWebsiteTarget(target,catalog,'owner'),null);
 device.available=true;assert.equal(ownedWebsiteTarget(target,catalog,'other'),null);
 delete device.developmentTarget;assert.equal(ownedWebsiteTarget(dev,catalog,'owner'),null);
});

test('offline account pages remain deferred until a fresh directory confirms ownership',async()=>{
 const {restoreOwnedWebsiteEntries}=await import('../browser-state.mjs');
 const target={id:'https://hub.example/computers/self/',url:'https://hub.example/computers/self/',accountId:'owner'};
 const device={available:true,target},catalog={resolve:id=>id,get:()=>device};
 const entry={id:'saved',url:'https://site.example/',context:{mode:'connected',target}},added=[];
 const options={catalog,accountId:'owner',getContext:async target=>({mode:'connected',target}),add:(url,options)=>added.push({url,...options})};
 const deferred=await restoreOwnedWebsiteEntries([entry],{...options,directoryReady:false});
 assert.deepEqual(deferred,[entry]);assert.equal(added.length,0,'cached available metadata is not a fresh authorization');
 await restoreOwnedWebsiteEntries(deferred,{...options,directoryReady:true});
 assert.equal(added.length,1);assert.equal(added[0].lazy,true);assert.equal(added[0].context.target,target);
 delete device.target;
 assert.deepEqual(await restoreOwnedWebsiteEntries([entry],{...options,directoryReady:true}),[],'revoked entries are dropped after a successful refresh');
 assert.equal(added.length,1);
 assert.deepEqual(await restoreOwnedWebsiteEntries([entry],{...options,accountId:'other',directoryReady:false}),[],'deferred pages never cross account changes');
});

test('restoring ordinary tabs drops only duplicate entrances of a verified, open workspace',async()=>{
 const {restoreOwnedWebsiteEntries}=await import('../browser-state.mjs');
 const url='https://hub.example/computers/self/',preview='https://hub.example:8445/';
 const target={id:url,url,accountId:'owner'};
 const device={available:true,target,developmentTarget:{...target,url:preview,development:true}};
 const catalog={resolve:id=>id===url?'local':id,get:id=>id==='local'?device:undefined};
 const saved=(url,extra={})=>({id:url,url,context:{mode:'connected',target},...extra});
 const entries=[saved(url),saved(url.slice(0,-1)+'?home=1&town=1'),saved(preview+'?app=codex&workspaceSession=22222222-2222-4222-8222-222222222222'),
  saved(url,{context:{mode:'connected',target:device.developmentTarget}})];
 const retained=[saved(url+'?code=callback&state=test'),saved(preview+'#access_token=test'),saved(preview+'?hostBrowser=1'),
  saved(preview+'?butlerToolWindow=files'),saved(url+'login'),saved('https://hub.example/computers/other/'),
  saved('https://other.example:8445/'),saved('https://hub.example:8446/'),saved(url,{hostBrowser:true}),
  saved(preview,{deviceId:'another-device'}),saved(preview,{taskId:'login-task'})];
 const restored=[];
 const options={catalog,accountId:'owner',directoryReady:true,getContext:async target=>({mode:'connected',target}),add:url=>restored.push(url),
  hasWorkspace:(id,verified)=>id==='local'&&[target,device.developmentTarget].includes(verified)};
 assert.deepEqual(await restoreOwnedWebsiteEntries([...entries,...retained],options),[]);
 assert.deepEqual(restored,retained.map(row=>row.url));
 restored.length=0;
 await restoreOwnedWebsiteEntries(entries,{...options,hasWorkspace:()=>false});
 assert.deepEqual(restored,entries.map(row=>row.url),'never discard pages without a main workspace');
 restored.length=0;
 assert.deepEqual(await restoreOwnedWebsiteEntries(entries,{...options,directoryReady:false}),entries);
 assert.deepEqual(restored,[],'offline pages stay deferred even if a cached workspace exists');
 for(const mismatch of [{id:'another-device'},{accountId:'another-owner'},{url:'https://other.example:8445/'}]){
  device.developmentTarget={...target,url:preview,development:true,...mismatch};
  restored.length=0;
  await restoreOwnedWebsiteEntries([saved(device.developmentTarget.url)],options);
  assert.deepEqual(restored,[device.developmentTarget.url]);
 }
});
