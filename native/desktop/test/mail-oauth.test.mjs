import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {openGoogleMailOAuth} from '../mail-oauth.mjs';

const home='http://127.0.0.1:4327/',consoleURL='https://cloud.example/computers/11111111-1111-4111-8111-111111111111/';
const localCallback='http://127.0.0.1:52111/oauth/callback',webCallback=consoleURL+'api/mail/oauth/callback';
function authorization(redirect=localCallback){
 const url=new URL('https://accounts.google.com/o/oauth2/v2/auth');
 url.search=new URLSearchParams({client_id:'example.apps.googleusercontent.com',response_type:'code',redirect_uri:redirect,scope:'openid email https://mail.google.com/',state:'s'.repeat(43),code_challenge:'a'.repeat(43),code_challenge_method:'S256',access_type:'offline',prompt:'consent'}).toString();
 return url.href;
}
function preload(name,entry,href,main=true){
 const source=readFileSync(new URL('../'+name+'-preload.cjs',import.meta.url),'utf8');
 const exposed={},calls=[],argument=name==='workbench'?'--cloustra-workbench-origin='+new URL(entry).origin:'--cloustra-console-url='+entry;
 const ipcRenderer={on(){},invoke:async(...args)=>{calls.push(args);return true;}};
 runInNewContext(source,{require:()=>({contextBridge:{exposeInMainWorld:(key,value)=>{exposed[key]=value;}},ipcRenderer}),window:{addEventListener(){}},process:{isMainFrame:main,argv:[argument]},location:new URL(href),URL});
 return {bridge:exposed.cloustraMailOAuth,webmail:exposed.cloustraWebmail,calls};
}
test('the top-level workbench and paired console only expose a dedicated Google mail action',async()=>{
 for(const [name,entry] of [['workbench',home],['console',consoleURL]]){
  const {bridge,calls}=preload(name,entry,entry+'?surface=mail');
  assert.deepEqual(Object.keys(bridge),['openGoogle']);
  assert.equal(await bridge.openGoogle(authorization()),true);
  assert.deepEqual(calls,[['mail-oauth:open-google',authorization()]]);
  assert.equal(preload(name,entry,entry,false).bridge,undefined);
  assert.equal(preload(name,entry,'https://other.example/').bridge,undefined);
  assert.equal(preload(name,entry,entry+'api/other').bridge,undefined);
 }
});
function fixture(remote=false){
 const sender={mainFrame:{url:(remote?consoleURL:home)+'?surface=mail'}},event={sender,senderFrame:sender.mainFrame};
 const context=remote?{mode:'connected',target:{url:consoleURL,id:consoleURL,accountId:'owner'}}:{mode:'local'};
 const tab={home:!remote,gateway:remote,workspace:true,context,view:{webContents:sender}},opened=[];
 const tabs={items:[tab],current:()=>tab},accounts={credential:id=>assert.equal(id,'owner')};
 const options={tabs,home,accounts,openExternal:async url=>{opened.push(url);}};
 const open=url=>openGoogleMailOAuth(event,url,options);
 return {event,tab,tabs,options,opened,open};
}
test('Google code + PKCE requests use the system browser exactly once for local and connected mail',async()=>{
 for(const [remote,callback] of [[false,localCallback],[false,'https://mail.example/api/mail/oauth/callback'],[true,webCallback]]){
  const f=fixture(remote),url=authorization(callback);
  assert.equal(await f.open(url),true);assert.deepEqual(f.opened,[url]);
 }
 const preview=fixture(true);
 preview.tab.context.target.url='https://cloud.example:8445/';
 preview.event.senderFrame.url=preview.tab.context.target.url;
 assert.equal(await preview.open(authorization(webCallback)),true);
 assert.deepEqual(preview.opened,[authorization(webCallback)]);
 const f=fixture();
 f.options.openExternal=async()=>{throw Error('browser unavailable');};
 assert.equal(await f.open(authorization()),false);
});
test('untrusted senders, different page paths, inactive consoles and revoked sessions cannot launch a browser',async()=>{
 for(const change of [
  f=>{f.event.senderFrame={...f.event.senderFrame};},f=>{f.event.senderFrame.url=consoleURL;},
  f=>{f.event.senderFrame.url=home+'api/content';},f=>{f.tab.home=false;},f=>{f.tab.taskId='task';},
  f=>{f.tab.hostBrowser=true;},f=>{f.tab.management=true;},f=>{f.tab.popup=true;},f=>{f.tab.context.outdated=true;},
  f=>{f.tabs.current=()=>null;},f=>{f.tabs.hidden=true;},
 ]){
  const f=fixture();change(f);assert.equal(await f.open(authorization()),false);assert.deepEqual(f.opened,[]);
 }
 const f=fixture(true);f.options.accounts.credential=()=>{throw Error('revoked');};
 assert.equal(await f.open(authorization(webCallback)),false);assert.deepEqual(f.opened,[]);
});
test('the native action rejects non-Google endpoints, duplicate or altered parameters, and unsafe callbacks',async()=>{
 const f=fixture(),url=authorization();
 for(const bad of [null,{},'about:blank','file:///tmp/other',url.replace('https:','http:'),url.replace('.com/','.com.invalid/'),
  url.replace('.com/','.com:8443/'),url.replace('accounts.','user@accounts.'),url.replace('/auth?','/other?'),url+'#fragment',
  url+'&redirect_uri='+encodeURIComponent(localCallback),url+'&state=duplicate',url+'&continue=somewhere',url.replace('S256','plain'),
  url.replace('response_type=code','response_type=token'),url.replace('mail.google.com','other.example'),url.replace('state=','missing='),
 ])assert.equal(await f.open(bad),false);
 for(const bad of ['http://localhost:54321/oauth/callback','http://127.0.0.1/oauth/callback','http://127.0.0.1:12345/not-mail',
  'http://notlocal.example:5555/oauth/callback','https://127.0.0.1/api/mail/oauth/callback','https://localhost/api/mail/oauth/callback',
  'https://[::1]/api/mail/oauth/callback','https://host.localhost/api/mail/oauth/callback','https://*.example/api/mail/oauth/callback',
  webCallback+'?next=1',webCallback+'#fragment',webCallback.replace('https://','https://other@'),webCallback.replace('/api/','/other/'),
 ])assert.equal(await f.open(authorization(bad)),false);
 assert.deepEqual(f.opened,[]);
 const remote=fixture(true);
 for(const bad of [localCallback,webCallback.replace('cloud.example','other.example'),webCallback.replace('11111111-','22222222-')])assert.equal(await remote.open(authorization(bad)),false);
 assert.deepEqual(remote.opened,[]);
});

test('web inbox bridge cannot be used from a child, third-party page or API response',async()=>{
 for(const [name,entry] of [['workbench',home],['console',consoleURL]]){
  const {webmail,calls}=preload(name,entry,entry+'?surface=mail');
  assert.deepEqual(Object.keys(webmail).sort(),['request','subscribe']);
  await webmail.request({action:'list'});assert.deepEqual(calls,[['webmail:request',{action:'list'}]]);
  assert.equal(preload(name,entry,entry,false).webmail,undefined);
  assert.equal(preload(name,entry,'https://mail.google.com/').webmail,undefined);
  assert.equal(preload(name,entry,entry+'api/other').webmail,undefined);
 }
});
