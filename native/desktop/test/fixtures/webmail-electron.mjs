// From the repo root: node native/desktop/test/fixtures/webmail-electron.mjs
// Real Electron windows and isolated worlds. All pages are synthetic and served offline.
import {createRequire} from 'node:module';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {EventEmitter,once} from 'node:events';
import {webmailHome} from '../../webmail-sync.mjs';

// Chromium finishes writing the partition at shutdown. Remove it only after exit.
const electron=createRequire(import.meta.url)('electron');
if(!process.versions.electron){
 const root=mkdtempSync(join(tmpdir(),'webmail-electron-'));
 try{
  const env={...process.env};
  for(const name of ['ELECTRON_RUN_AS_NODE','NODE_OPTIONS','NODE_PATH','NODE_TEST_CONTEXT'])delete env[name];
  const child=spawnSync(electron,[fileURLToPath(import.meta.url),root],{env,stdio:'inherit',timeout:50000,killSignal:'SIGKILL'});
  if(child.error)throw child.error;
  process.exitCode=child.status??1;
 }finally{rmSync(root,{recursive:true,force:true,maxRetries:3});}
 process.exit(process.exitCode);
}
const {app,BrowserWindow,session,ipcMain}=electron;
const profile=mkdtempSync(join(process.argv[2]||tmpdir(),'profile-'));
app.setPath('userData',profile);
app.setPath('sessionData',profile);
app.disableHardwareAcceleration();
app.setActivationPolicy?.('prohibited');
app.commandLine.appendSwitch('use-mock-keychain');
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('host-resolver-rules','MAP * ~NOTFOUND');
app.on('window-all-closed',()=>{});


const qqList=`<form id="formlist"><div id="list">
 <table class="i M" mailid="fixture-1" onclick="location.assign('/cgi-bin/readmail')">
  <tr><td class="l"><span class="tf">Taylor</span></td>
  <td class="gt"><b id="subject">Before</b></td><td class="dt">Monday</td></tr>
 </table>
</div></form>`;
const qqMessage=`<h2 id="subject">After</h2><div id="from">Taylor</div>
 <div id="mailContentContainer">QQ body</div>
 <div id="attachlist"><span class="name">notes.txt</span></div>`;
// Five live rows per viewport. Scrolling recycles the entire DOM
// window, including the row which the user will select after collection.
const qqModernList=total=>`<header>QQ邮箱 <span>fixture@qq.com</span></header>
 <aside><button>写信</button><button>收件箱 7</button></aside>
 <main><h1>收件箱</h1><span>共 ${total} 封</span>
  <section style="height:200px;overflow-y:auto;overflow-anchor:none">
   <div style="height:${total*40}px;position:relative"><div id="batch" style="position:absolute;width:100%"></div></div>
  </section>
 </main>
 <script>
 const audit=window.audit={starts:[],clicks:[]};
 const viewport=document.querySelector('section'),batch=document.querySelector('#batch');
 function render(){
  const start=Math.floor(viewport.scrollTop/40);
  if(start===audit.starts.at(-1))return;
  audit.starts.push(start);
  batch.style.top=start*40+'px';
  batch.innerHTML=Array.from({length:5},(_,i)=>{
   const n=start+i;
   return '<div style="height:40px" data-mail-id="fixture-'+n+'"><input type="checkbox">'+
    '<span>图书馆</span><b>书目 '+n+'</b><span> - 本期推荐</span><span>09:05</span></div>';
  }).join('');
 }
 viewport.addEventListener('scroll',render);
 render();
 document.addEventListener('click',event=>{
  const row=event.target.closest('[data-mail-id]');
  audit.clicks.push(event.target.tagName==='INPUT'?'checkbox':row?.dataset.mailId||'other');
  if(!row||event.target.tagName==='INPUT')return;
  document.querySelector('main').innerHTML='<div class="mail-detail" data-mail-id="'+row.dataset.mailId+'">'+
   '<h2 class="mail-detail-subject">'+row.querySelector('b').textContent+'</h2>'+
   '<span class="mail-detail-sender">图书馆</span><div class="mail-detail-content">本期推荐正文</div></div>';
 },true);
 </script>`;
const gmailList=`<header id="gb"><a aria-label="Google Account: Owner (owner@example.test)">Owner</a></header>
 <div role="main"><table class="zt"><tr class="zA zE" onclick="location.hash='inbox/test'">
  <td class="yW"><span class="zF" email="taylor@example.test">Taylor</span></td>
  <td><span class="bog" id="subject" data-legacy-thread-id="fixture-1">Before</span></td>
 </tr></table></div>
 <script>
 addEventListener('hashchange',()=>{
  document.querySelector('[role="main"]').innerHTML='<h2 class="hP" data-legacy-thread-id="fixture-1">After</h2>'+
   '<div class="adn"><span class="gD" email="taylor@example.test">Taylor</span>'+
   '<div class="a3s">Gmail body</div><div class="aQH"><span class="aV3">notes.txt</span></div></div>';
 });
 </script>`;
const html=body=>new Response('<!doctype html><meta charset="utf-8">'+body,{headers:{'Content-Type':'text/html; charset=utf-8'}});

async function checkVirtualInbox(wc,controller,reports,waitFor,total){
 for(const count of total===17?[17]:[20,40,47]){
  if(count>20)assert.equal(await controller.action('older',undefined,false),true);
  await waitFor(count+' virtual QQ messages',()=>{
   const latest=reports.at(-1);
   return latest?.state==='list'&&latest.rows.length===count&&!latest.collecting;
  });
  const latest=reports.at(-1);
  assert.equal(!!latest.hasMore,count<total);
  assert.equal(latest.total,total);
  // The overlapping viewport contains the 21st and 41st row at the two
  // boundaries. The app must neither publish those nor scroll past them.
  assert.ok(reports.every(s=>!s.rows||s.rows.length<=count));
  assert.deepEqual(latest.rows.map(row=>row.subject),Array.from({length:count},(_,i)=>'书目 '+i));
  const {starts,clicks}=await wc.executeJavaScript('window.audit');
  assert.deepEqual(clicks,[]);
  assert.equal(Math.max(...starts),count===total?total-5:count-4);
 }
 const lists=reports.filter(s=>s.state==='list');
 assert.equal(lists[0].rows.length,5);
 assert.ok(lists.some(s=>s.rows.length>5&&s.rows.length<total));
 const {address,folder,rows}=lists.at(-1);
 assert.equal(address,'fixture@qq.com');
 assert.equal(folder,'收件箱');
 assert.equal(new Set(rows.map(row=>row.key)).size,total);
 const before=await wc.executeJavaScript('window.audit');
 assert.deepEqual(before.clicks,[]);
 assert.equal(before.starts[0],0);
 assert.equal(before.starts.at(-1),total-5);
 assert.equal(await wc.executeJavaScript(`document.querySelector('[data-mail-id="fixture-1"]')===null`),true);
 const key=lists[0].rows[1].key;
 assert.equal(await controller.action('open',key,false),true);
 await waitFor('restored QQ message',()=>reports.at(-1)?.state==='message');
 const {message}=reports.at(-1);
 assert.equal(message.key,key);
 assert.equal(message.subject,'书目 1');
 assert.equal(message.text,'本期推荐正文');
 const after=await wc.executeJavaScript('window.audit');
 assert.equal(after.starts.at(-1),0);
 assert.deepEqual(after.clicks,['fixture-1']);
}

async function smoke(createWebmailWindow,kind){
 const modern=kind==='qq-modern'||kind==='qq-paged',provider=modern?'qq':kind;
 const total=kind==='qq-paged'?47:17;
 const id=randomUUID(),partition='persist:cloustra-webmail-'+id;
 const isolated=session.fromPartition(partition),home=webmailHome(provider),gmail=provider==='gmail';
 const login=gmail?'https://accounts.google.com/signin':'https://mail.qq.com/cgi-bin/loginpage';
 let loggedIn=false,closed=0,hideCount=0;
 const reports=[],events=new EventEmitter(),unexpected=[];
 await isolated.protocol.handle('https',request=>{
  const url=new URL(request.url);
  if(url.pathname==='/favicon.ico')return new Response(null,{status:204});
  if(url.href===login)return html('<input type="password" aria-label="Synthetic login">');
  if(url.origin===new URL(home).origin){
   if(gmail&&url.pathname==='/mail/u/1/')return html('<main>Switching mailbox</main>');
   if(url.pathname===new URL(home).pathname){
    if(!loggedIn)return html('<script>location.replace('+JSON.stringify(login)+')</script>');
    if(modern)return html(qqModernList(total));
    return html(gmail?gmailList:'<span id="useraddr">owner@example.test</span><iframe name="mainFrame" src="/cgi-bin/mail_list"></iframe>');
   }
   if(!gmail&&url.pathname==='/cgi-bin/mail_list')return html(qqList);
   if(!gmail&&url.pathname==='/cgi-bin/readmail')return html(qqMessage);
  }
  unexpected.push(url.origin);
  return new Response(null,{status:403});
 });
 const report=s=>{reports.push(s);events.emit('change');};
 const waitFor=async(description,predicate)=>{
  const signal=AbortSignal.timeout(10000);
  while(!predicate()){
   try{await once(events,'change',{signal});}
   catch{assert.fail(kind+' timed out waiting for '+description+' (states '+reports.map(s=>s.state+' '+(s.rows?.length??0)).join(', ')+')');}
  }
 };
 const before=ipcMain.listenerCount('webmail:dirty'),downloads=isolated.listenerCount('will-download');
 let window;
 class HiddenBrowserWindow extends BrowserWindow{
  constructor(options){
   super({...options,show:false});
   window=this;
   assert.equal(this.webContents.session,isolated);
   this.webContents.on('did-finish-load',()=>events.emit('change'));
  }
  // Login and error paths can deliberately surface the real window. Keep this fixture hidden.
  show(){}
  hide(){hideCount++;super.hide();events.emit('change');}
  showInactive(){}
  focus(){}
 }
 let controller;
 try{
  controller=createWebmailWindow({BrowserWindow:HiddenBrowserWindow,session,ipcMain,id,provider,visible:modern,hideAfterLogin:modern,report,
   valid:()=>!closed,onClose:()=>{closed++;events.emit('change');}});
  const wc=window.webContents;
  let dirty=0;
  wc.on('ipc-message',(_event,channel)=>{
   if(channel==='webmail:dirty'&&loggedIn&&wc.getURL()===home){dirty++;events.emit('change');}
  });
  await waitFor('login',()=>reports.at(-1)?.state==='login'&&wc.getURL()===login&&!wc.isLoading());
  assert.deepEqual(reports.at(-1).rows||[],[]);
  assert.equal(window.isVisible(),false);
  assert.equal(hideCount,0);
  loggedIn=true;
  await wc.loadURL(home);
  if(modern){
   await waitFor('automatic hide after login',()=>hideCount>0&&reports.some(s=>s.state==='list'));
   await checkVirtualInbox(wc,controller,reports,waitFor,total);
   assert.equal(hideCount,1);
   assert.equal(window.isVisible(),false);
  }else{
   const list=subject=>reports.at(-1)?.state==='list'&&reports.at(-1).rows[0]?.subject===subject;
   // A pending preload notification could mask a disconnected MutationObserver.
   // Require a second notification after changing only the rendered subject.
   await waitFor('list and initial preload signal',()=>list('Before')&&dirty>0);
   const initial=dirty;
   const {address,rows:[row]}=reports.at(-1);
   assert.equal(address,'owner@example.test');assert.equal(row.unread,true);
   assert.equal(await wc.executeJavaScript('typeof window.require'), 'undefined');
   const doc=gmail?'document':'document.querySelector("iframe").contentDocument';
   await wc.executeJavaScript(doc+'.querySelector("#subject").textContent="After"');
   await waitFor('DOM mutation',()=>list('After')&&dirty>initial);
   assert.equal(reports.at(-1).rows[0].key,row.key);
   const opened=await controller.action('open',row.key,false);
   await waitFor('message',()=>reports.at(-1)?.state==='message');
   const {message}=reports.at(-1);
   assert.equal(message.subject,'After');assert.equal(message.text,gmail?'Gmail body':'QQ body');
   assert.deepEqual(message.attachments,['notes.txt']);
   assert.equal(window.isVisible(),false);
   if(gmail){
    const count=reports.length;
    await wc.loadURL('https://mail.google.com/mail/u/1/');
    await waitFor('Gmail account changed',()=>reports.length>count);
    assert.equal(reports[count].state,'login','clear old identity and rows before reading another account');
   }
   assert.equal(opened,true,provider+' opened expected message but returned false');
  }
  const destroyed=once(wc,'destroyed',{signal:AbortSignal.timeout(5000)});
  controller.close();
  await destroyed;
  await waitFor('close',()=>!!closed);
  assert.equal(closed,1);assert(wc.isDestroyed());assert(window.isDestroyed());
  assert.equal(ipcMain.listenerCount('webmail:dirty'),before);
  assert.equal(isolated.listenerCount('will-download'),downloads);
  assert.deepEqual(unexpected,[]);
  console.log('webmail-electron '+kind+': passed');
 }finally{
  if(window&&!window.isDestroyed())window.destroy();
  isolated.protocol.unhandle('https');
 }
}

async function run(){
 const {createWebmailWindow}=await import('../../webmail-window.mjs');
 await app.whenReady();
 const failures=[];
 for(const kind of ['qq','gmail','qq-modern','qq-paged']){
  try{await smoke(createWebmailWindow,kind);}catch(error){failures.push(error);}
 }
 if(failures.length)throw new AggregateError(failures,'webmail-electron smoke test failed');
 assert.equal(BrowserWindow.getAllWindows().length,0);
}
const watchdog=setTimeout(()=>{console.error('webmail-electron timed out');app.exit(1);},40000);
run().then(()=>{clearTimeout(watchdog);app.exit(0);},error=>{clearTimeout(watchdog);console.error(error);app.exit(1);});
