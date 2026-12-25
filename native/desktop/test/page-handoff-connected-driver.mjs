import {registerFixtureEditing,editFrame} from './fixture-edit.mjs';
import {app,BrowserWindow} from 'electron';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {connect} from 'node:net';import {once} from 'node:events';
import {createClientProxy} from '../network/proxy.mjs';
import {randomUUID} from 'node:crypto';
import {BrowserTabs} from '../tabs.mjs';
import {createWebsiteSession,websiteRequestMethod} from '../engine.mjs';
import {createRemoteContext} from '../browser-context.mjs';
import {startHostSessionSync} from '../session-sync/transport.mjs';
import {PageEndpoint} from '../page-handoff/endpoint.mjs';
import {PageClient,hostPageConnection} from '../page-handoff/client.mjs';
const config=JSON.parse(readFileSync(process.argv[2],'utf8'));
app.setPath('userData',config.profile);app.commandLine.appendSwitch('use-mock-keychain');app.on('window-all-closed',()=>{});
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const until=async fn=>{for(let i=0;i<200;i++){const value=await fn();if(value)return value;await delay(50);}throw Error('fixture condition timed out');};
let proxy,airProxy,remote,hostSync,a,b,ca,cb,wa,wb;
async function main(){try{
 await app.whenReady();proxy=await createClientProxy(async()=>{const socket=connect(config.fixturePort,'127.0.0.1');await once(socket,'connect');return socket;});const local={mode:'local',session:await createWebsiteSession('persist:handoff-host',proxy)};
 await local.session.cookies.set({url:config.origin,name:'sid',value:'fixture-login',httpOnly:true});
 hostSync=await startHostSessionSync({cookies:local.session.cookies,configPath:config.configPath});
 remote=await createRemoteContext({target:{id:config.home,url:config.home,name:'Host',accountId:'fixture'},profile:config.profile,account:{id:'fixture',token:'x'.repeat(43)}});
 let airRequests=0;
 airProxy=await createClientProxy(async()=>{airRequests++;const socket=connect(config.fixturePort,'127.0.0.1');await once(socket,'connect');return socket;});
 const air={mode:'local',session:await createWebsiteSession('persist:air-independent',airProxy)};
 registerFixtureEditing(air.session);
 registerFixtureEditing(local.session);registerFixtureEditing(remote.session);
 wa=new BrowserWindow({show:false});wb=new BrowserWindow({show:false});
 a=new BrowserTabs({window:wa,defaultContext:local,onChange:()=>ca?.changed()});b=new BrowserTabs({window:wb,defaultContext:remote,onChange:()=>cb?.changed()});
 const ea=new PageEndpoint({tabs:a,context:local,method:websiteRequestMethod}),eb=new PageEndpoint({tabs:b,context:remote,localContext:()=>air,canFocus:ctx=>ctx===remote,method:websiteRequestMethod});
 for(const [label,endpoint] of [['local',ea],['remote',eb]]){const handle=endpoint.handle.bind(endpoint);endpoint.handle=async c=>{console.log('start',label,c.kind);try{const value=await handle(c);console.log('done',label,c.kind);return value;}catch(e){console.log('fail',label,c.kind,e.message);throw e;}};}
 ca=new PageClient({endpoint:ea,connection:()=>hostPageConnection(config.configPath),clientId:randomUUID(),name:'Host'});
 cb=new PageClient({endpoint:eb,connection:remote.pageConnection,clientId:randomUUID(),name:'Air'});
 await ca.list();await cb.list();
 for(const path of ['plain','trusted','sandbox']){
  console.log('fixture',path);const source=a.add(config.origin+path);a.select(source.id);await until(()=>!source.view.webContents.isLoading()&&source.view.webContents.getURL()===config.origin+path);
  const listed=await until(async()=>(await cb.list()).pages.find(p=>p.title===path&&p.group==='host'));
  if(path==='sandbox'){
   const wc=source.view.webContents,frame=wc.mainFrame.framesInSubtree.find(f=>f.url.endsWith('/frame'));await editFrame(wc,frame,'frame draft');
   assert.equal(wc.debugger.isAttached(),false);
  }
  const start=performance.now();const result=await cb.take(listed.id);assert.equal(result.state,'committed');assert.equal(a.items.includes(source),path==='sandbox');
  assert.equal(await b.current().view.webContents.executeJavaScript("document.querySelector('#identity').textContent"),'sid=fixture-login');
  await until(()=>!b.current().view.webContents.isLoading());assert(b.current().view.webContents.debugger.isAttached(),'network observer remains attached');await delay(350);
  const moved=(await ca.list()).pages.find(p=>p.id===listed.id);
  assert.equal(moved.canReturn,true);assert.equal(moved.originId,listed.deviceId);
  const back=path==='plain'?await cb.sendPage(listed.id,moved.deviceId,'origin'):await ca.take(listed.id);
  assert.equal(back.state,'committed');assert.equal(b.items.length,0);assert.equal(a.current().view.webContents.getURL(),config.origin+path);
  if(path==='sandbox'){
   assert.equal(a.items.length,2);
   assert.notEqual(a.current(),source);
   assert.equal(source.view.webContents.isDestroyed(),false);
   a.close(source.id);
  }
  console.log('roundtrip',path,Math.round(performance.now()-start));a.close(a.current().id);
 }
 // Sending changes network and session. A takeover above kept the host login.
 const outgoing=a.add(config.origin+'delivery');a.select(outgoing.id);
 await until(()=>!outgoing.view.webContents.isLoading()&&outgoing.view.webContents.getTitle()==='delivery');
 const sent=await until(async()=>(await ca.list()).pages.find(p=>p.title==='delivery'));
 const count=airRequests;
 assert.equal((await ca.sendPage(sent.id,sent.deviceId,(await cb.list()).viewerId)).state,'committed');
 const received=await until(()=>b.items.find(t=>!t.handoffPrepared&&t.context===air));
 assert.notEqual(b.current(),received,'remote workspace should not lose focus');
 assert.equal(received.deviceId,'local');assert.equal(received.view.webContents.session,air.session);
 assert(airRequests>count,'the destination must load over its own network');
 await until(()=>!received.view.webContents.isLoading());
 assert.equal(await received.view.webContents.executeJavaScript("document.querySelector('#identity').textContent"),'none');
 assert(!a.items.includes(outgoing));
 assert.equal(eb.snapshot().length,0);
 assert.equal(new PageEndpoint({tabs:b,context:air}).snapshot().length,1);
 assert(!(await ca.list()).pages.some(p=>p.id===sent.id));
 b.close(received.id);console.log('delivered-local:passed');
 // A normal search result opens a native child but has no live opener.
 const search=b.add(config.origin+'search',{context:remote});b.select(search.id);await until(()=>!search.view.webContents.isLoading()&&search.view.webContents.getURL().endsWith('/search'));
 await search.view.webContents.executeJavaScript("document.querySelector('#result').click()",true);
 const resultTab=await until(()=>b.items.find(t=>t!==search&&t.view?.webContents.getURL()===config.origin+'result'&&!t.view.webContents.isLoading()));
 const resultPage=await until(async()=>(await ca.list()).pages.find(p=>p.title==='result'));
 assert.equal(resultPage.blocked,undefined,'ordinary target=_blank links must be transferable');
 assert.equal((await ca.take(resultPage.id)).state,'committed');assert(!b.items.includes(resultTab));assert(b.items.includes(search));
 await until(()=>!a.current().view.webContents.isLoading());await delay(350);
 assert.equal((await cb.take(resultPage.id)).state,'committed');assert.equal(a.items.length,0);b.close(b.current().id);
 // A window with a live opener still cannot be split from its callback page.
 await search.view.webContents.executeJavaScript("document.querySelector('#login').click()",true);
 const login=await until(()=>b.items.find(t=>t!==search&&t.view?.webContents.getURL()===config.origin+'login'&&!t.view.webContents.isLoading()));
 const loginPage=await until(async()=>(await ca.list()).pages.find(p=>p.title==='login'));
 assert.match(loginPage.blocked,/原页面|关联/);await assert.rejects(ca.take(loginPage.id));assert(b.items.includes(login));
 b.close(login.id);b.close(search.id);
 console.log('connected-handoff:passed');
 }catch(error){console.error(error.stack);process.exitCode=1;}finally{ca?.close();cb?.close();a?.destroy();b?.destroy();wa?.destroy();wb?.destroy();await remote?.close();await hostSync?.close();await airProxy?.close();await proxy?.close();app.exit(process.exitCode??0);}}
void main().catch(e=>{console.error(e.stack);app.exit(1);});
