import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {installDesktopWorkspaceAssets} from '../workspace-assets.mjs';

const root='https://work.example/computers/one/';
async function fixture(entry=root){
 const commands=[],reads=[];
 const contents=new EventEmitter(),controller=contents.debugger=new EventEmitter();
 contents.isDestroyed=()=>false;
 controller.attach=()=>{};
 controller.sendCommand=async(name,data)=>{
  commands.push({name,data});
  if(name==='Fetch.getResponseBody')return {body:'<meta name="butler-client-base" content="/computers/one/_client/build"><script>other()</script>'};
 };
 await installDesktopWorkspaceAssets(contents,entry,async path=>{
  reads.push(path);
  return new Response('<head></head><script src="./assets/app.js"></script>',{headers:{'Content-Type':'text/html'}});
 });
 async function pause({url=entry,method='GET',status=200,type='text/html; charset=UTF-8',policy}={}){
  const listener=controller.listeners('message')[0];
  await listener({},'Fetch.requestPaused',{requestId:'one',request:{url,method},responseStatusCode:status,
   responseHeaders:[{name:'content-type',value:type},{name:'Set-Cookie',value:'fixture=ok; HttpOnly'},...(policy?[{name:'Content-Security-Policy',value:policy}]:[])]});
  return commands.at(-1);
 }
 return {pause,reads,commands};
}

test('installed workspace preserves access denials, offline responses and original routes',async()=>{
 const {pause,reads}=await fixture();
 for(const properties of [{status:401},{status:403},{status:503},{status:302},{status:0},{type:'text/plain'},{method:'POST'},{url:root+'api/hosts'},{url:'https://work.example/computers/two/'}]){
  assert.equal((await pause(properties)).name,'Fetch.continueRequest');
 }
 assert.deepEqual(reads,[]);
});

test('successful workspace loads installed UI with the selected host scope and response cookie',async()=>{
 const {pause,reads}=await fixture();
 const {name,data}=await pause({url:root+'?fixture=1'});
 assert.equal(name,'Fetch.fulfillRequest');
 assert.equal(data.responseCode,200);
 assert.deepEqual(reads,['index.html']);
 const html=Buffer.from(data.body,'base64').toString('utf8');
 assert.ok(html.includes('/computers/one/_client/build'));
 assert.ok(html.includes('/computers/one/_cloustra/desktop-ui/assets/app.js'));
 assert.ok(!html.includes('other()'));
 assert.ok(data.responseHeaders.some(h=>h.name==='Set-Cookie'&&h.value==='fixture=ok; HttpOnly'));
});

const social='https://work.example/social/';
test('conference lobby and nine-digit room load the installed entry and assets under the social origin',async()=>{
 const {pause,reads}=await fixture(social);
 const policy="default-src 'self'; script-src 'self'; media-src 'self' blob:; connect-src 'self' wss://work.example";
 for(const url of [social+'conferences',social+'conferences/',social+'conferences/001234567?source=invite',social+'conferences/001234567/']){
  const {name,data}=await pause({url,policy});
  assert.equal(name,'Fetch.fulfillRequest');
  const html=Buffer.from(data.body,'base64').toString('utf8');
  assert.ok(html.includes('src="/social/_cloustra/desktop-ui/assets/app.js"'));
  assert.ok(data.responseHeaders.some(h=>h.name.toLowerCase()==='content-security-policy'&&h.value===policy));
  assert.ok(data.responseHeaders.some(h=>h.name==='Set-Cookie'&&h.value==='fixture=ok; HttpOnly'));
 }
 await pause({url:social+'_cloustra/desktop-ui/assets/conference-entry.js',type:'text/javascript'});
 assert.deepEqual(reads,['index.html','index.html','index.html','index.html','assets/conference-entry.js']);
});

test('conference assets cannot override a gateway refusal, redirect, another origin or an unrelated social route',async()=>{
 const {pause,reads}=await fixture(social);
 const room=social+'conferences/001234567';
 for(const properties of [{status:401},{status:403},{status:404},{status:503},{status:302},{status:0},{type:'application/json'},{method:'POST'},
  {url:'https://other.example/social/conferences/001234567'},{url:'https://work.example:9443/social/conferences/'},
  {url:social+'meet/11111111-1111-4111-8111-111111111111'},{url:social+'conferences/00123456'},{url:social+'conferences/0012345678'},
  {url:social+'conferences/00123456x'},{url:room+'/join'},{url:social+'conferences/assets/main.js'}]){
  assert.equal((await pause({url:room,...properties})).name,'Fetch.continueRequest');
 }
 assert.deepEqual(reads,[]);
 const workspace=await fixture();
 assert.equal((await workspace.pause({url:room})).name,'Fetch.continueRequest');
 assert.equal((await workspace.pause({url:root+'conferences/001234567'})).name,'Fetch.continueRequest');
});
