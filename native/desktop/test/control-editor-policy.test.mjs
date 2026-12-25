import test from 'node:test';
import assert from 'node:assert/strict';
import {controlEditorPolicy,markEditorWorkbench} from '../control-editor-policy.mjs';

const home='https://hub.example/computers/123/',origin='https://docs.example',bridgeUrl=origin+'/docs/cloustra-editor.html';
function fixture(status={configured:true,available:true,editorOrigin:origin,bridgeUrl},options={},entry=home){
 const top={url:entry,frameTreeNodeId:1,parent:null,framesInSubtree:[]};
 const frame={url:'about:blank',frameTreeNodeId:2,parent:top};
 const wc={id:4,mainFrame:top,isDestroyed:()=>false,once(){}};
 top.framesInSubtree=[top,frame];
 const details=(url,extra={})=>({webContents:wc,webContentsId:wc.id,frame,method:'GET',initiatorOrigin:new URL(entry).origin,resourceType:'subFrame',url,...extra});
 markEditorWorkbench({webContents:wc});
 const policy=controlEditorPolicy(entry,async()=>status,options);
 return {top,frame,wc,details,policy};
}

const charts='https://persistent.oaistatic.com/plugins/visualize/charts/',runner='tools/visualization/1/index.html';
const chartScript={resourceType:'script',initiatorOrigin:'null'};
test('only the opaque sketch can load pinned chart modules without account or host headers',async()=>{
 for(const [entry,pinned] of [['http://127.0.0.1:4327/','_developer-preview/r/dev.4/'],[home,'_client/dev.4/']]){
   const {details,policy,frame}=fixture(undefined,{},entry);
   frame.origin='null';
   for(const prefix of ['',pinned]){
     frame.url=entry+prefix+runner;
     for(const path of ['1.13.7/plot.js','1.0.0/dashboard.js','a'.repeat(64)+'/controls.js']){
       const request=details(charts+path,chartScript);
       assert.equal(await policy.allow(request),true);
       assert.equal(policy.controls(request),false);
       const requestHeaders={Origin:'null',Cookie:'fixture',Cookie2:'fixture',Authorization:'Bearer fixture','Proxy-Authorization':'fixture',Referer:entry,'X-Butler-Test':'fixture','X-Cloustra-Account':'fixture'};
       assert.deepEqual(policy.requestHeaders({...request,requestHeaders},true),{Origin:'null'});
       assert.deepEqual(policy.responseHeaders({...request,responseHeaders:{'Set-Cookie':['fixture'],'Clear-Site-Data':['fixture'],'Access-Control-Allow-Origin':['*']}}),{'Access-Control-Allow-Origin':['*']});
     }
   }
 }
});

test('chart imports cannot grant other callers, hosts, versions, paths, or request types network access',async()=>{
 const {details,policy,frame,wc,top}=fixture();
 frame.origin='null';
 frame.url=home+runner;
 const valid=charts+'1.13.7/plot.js';
 for(const url of [valid+'?',valid+'?x',valid+'#x',valid.replace('https:','http:'),valid.replace('.com/','.com.example/'),
     valid.replace('.com/','.com:8443/'),valid.replace('persistent','user@persistent'),valid.replace('charts','other'),
     ...['latest/plot.js','1.2/plot.js','a'.repeat(63)+'/plot.js','A'.repeat(64)+'/plot.js','1.0.0/index.js','1.0.0/plot.css','1.0.0/a/../plot.js','1.0.0/%70lot.js'].map(path=>charts+path)]){
   assert.equal(await policy.allow(details(url,chartScript)),false,url);
 }
 for(const extra of [{method:'POST'},{resourceType:'xhr'},{resourceType:'stylesheet'},{resourceType:'subFrame'},
     {initiatorOrigin:undefined},{initiatorOrigin:new URL(home).origin},{webContents:{...wc}},{webContentsId:99},
     {frame:null},{frame:top},{frame:{...frame,origin:new URL(home).origin}},{frame:{...frame,frameTreeNodeId:3,parent:frame}}]){
   assert.equal(await policy.allow(details(valid,{...chartScript,...extra})),false);
 }
 for(const source of [home+runner+'?x',home+'office.html',home+'_developer-preview/r/id/'+runner,
     'https://hub.example/computers/other/'+runner,'https://elsewhere.example/'+runner]){
   frame.url=source;
   assert.equal(await policy.allow(details(valid,chartScript)),false,source);
 }
 frame.url=home+runner;
 top.url='https://hub.example/computers/other/';
 assert.equal(await policy.allow(details(valid,chartScript)),false);
});

test('only an exact declared bridge can load beneath the pinned workbench',async()=>{
 const {details,policy,frame,top}=fixture();
 assert.equal(await policy.allow(details(bridgeUrl,{resourceType:'mainFrame'})),false);
 assert.equal(await policy.allow(details(origin+'/somewhere/cloustra-editor.html')),false);
 assert.equal(await policy.allow(details(bridgeUrl+'?redirect=1')),false);
 assert.equal(await policy.allow(details(bridgeUrl,{initiatorOrigin:origin})),false);
 assert.equal(await policy.allow(details(bridgeUrl)),true);
 frame.url=bridgeUrl+'#channel=2';
 const nested={frameTreeNodeId:3,parent:frame,url:origin+'/apps/documenteditor/index.html'};
 assert.equal(await policy.allow(details(origin+'/assets/editor.js',{resourceType:'script',frame:nested,initiatorOrigin:origin})),true);
 assert.deepEqual(policy.requestHeaders(details(origin+'/api/data',{resourceType:'xhr',frame:nested,initiatorOrigin:origin,requestHeaders:{Authorization:'Bearer editor-fixture',Cookie:'paired=fixture'}}),true),{Authorization:'Bearer editor-fixture'});
 assert.equal(await policy.allow(details('wss://docs.example/socket',{resourceType:'webSocket',frame:null,initiatorOrigin:origin})),true);
 assert.equal(await policy.allow(details(origin+'/assets/editor.js',{frame:top,resourceType:'script'})),false);
 assert.equal(await policy.allow(details('https://elsewhere.example/assets/logo',{frame:nested,resourceType:'image',initiatorOrigin:origin})),false);
 assert.equal(await policy.allow(details(home+'api/bootstrap',{frame:nested,resourceType:'xhr',initiatorOrigin:origin})),false);
 assert.equal(await policy.allow(details(home+'api/bootstrap',{frame:null,resourceType:'xhr',initiatorOrigin:origin})),false);
 top.url='https://hub.example/computers/other/';
 assert.equal(await policy.allow(details(origin+'/assets/editor.js',{frame:nested,resourceType:'script',initiatorOrigin:origin})),false);
});

test('account cookies and host headers belong only to the control origin',async()=>{
 const {details,policy}=fixture();
 const requestHeaders={Cookie:'paired=fixture','x-Butler-token':'csrf','x-Cloustra-account':'spoof','Accept-Language':'zh'};
 assert.deepEqual(policy.requestHeaders(details(bridgeUrl,{requestHeaders}),true),{'Accept-Language':'zh'});
 assert.equal(policy.requestHeaders(details(home+'api/bootstrap',{requestHeaders}),true)['X-Cloustra-Account'],'1');
 assert.deepEqual(policy.responseHeaders({url:bridgeUrl,responseHeaders:{'SeT-CoOkIe':['poison=1'],'Clear-Site-Data':['"cookies"'],'Content-Type':['text/html']}}),{'Content-Type':['text/html']});
});


test('a native relay accepts only the configured loopback service bridge and widens only frame-src',async()=>{
 const relayOrigin='http://'+'f'.repeat(32)+'.localhost:19211';
 const editorOrigin='http://127.0.0.1:18483';
 const {details,policy,wc}=fixture({configured:true,available:true,editorOrigin,bridgeUrl:editorOrigin+'/cloustra-editor.html'},{relayOrigin});
 const target=relayOrigin+'/cloustra-editor.html';
 assert.equal(await policy.allow(details(target)),true);
 assert.equal(await policy.allow(details(editorOrigin+'/cloustra-editor.html')),false);
 assert.equal(await policy.allow(details(target,{webContents:{...wc}})),false);
 assert.equal(await policy.allow(details('http://'+'e'.repeat(32)+'.localhost:19211/cloustra-editor.html')),false);
 assert.throws(()=>fixture(undefined,{relayOrigin:'http://127.0.0.1:19211'}));
 const headers=policy.responseHeaders(details(home,{resourceType:'mainFrame',responseHeaders:{'content-type':['text/html'],'Content-Security-Policy':["default-src 'self'; script-src 'self'; connect-src 'self'; frame-src 'self'"]}}));
 assert.equal(headers['Content-Security-Policy'][0],"default-src 'self'; script-src 'self'; connect-src 'self'; frame-src 'self' "+relayOrigin);
});
