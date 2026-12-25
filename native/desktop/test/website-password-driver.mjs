// Disposable foreground browser used by the password integration test.
import {app,BrowserWindow,ipcMain,session} from 'electron';
import {createCipheriv,createDecipheriv,randomBytes} from 'node:crypto';
import {join,dirname} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createWebsiteView} from '../engine.mjs';
import {createWebsitePasswords} from '../web-passwords.mjs';
const root=dirname(dirname(fileURLToPath(import.meta.url)));
const {dir,api,accountId,brainId,sessionId}=JSON.parse(process.env.CLOUSTRA_PASSWORD_TEST_FIXTURE);
delete process.env.CLOUSTRA_PASSWORD_TEST_FIXTURE;
// A disposable key, reused only for this test's two Electron processes.
// Never fall back to Electron safeStorage or the user's OS keychain.
const key=Buffer.from(process.env.CLOUSTRA_FIXTURE_SEED??'','hex');
delete process.env.CLOUSTRA_FIXTURE_SEED;
if(key.length!==32||!/^http:\/\/127\.0\.0\.1:\d+$/.test(api))throw Error('Missing isolated fixture');
const safeStorage={
 isEncryptionAvailable:()=>true,getSelectedStorageBackend:()=>'gnome_libsecret',
 encryptString(value){
  const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);
  return Buffer.concat([iv,cipher.update(value,'utf8'),cipher.final(),cipher.getAuthTag()]);
 },
 decryptString(bytes){
  const cipher=createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12));
  cipher.setAuthTag(bytes.subarray(-16));
  return Buffer.concat([cipher.update(bytes.subarray(12,-16)),cipher.final()]).toString('utf8');
 },
};
app.setPath('userData',dir);
async function launch(){
await app.whenReady();
const site='https://login.example.test',ses=session.fromPartition('fixture-site');
const form='<!doctype html><meta charset=utf-8><form action="/done" method=post><input autocomplete=username><input type=password autocomplete=current-password><button>Sign in</button></form>';
// A classic login page without autocomplete attributes, beside an unrelated search field.
const fieldset=`<!doctype html><meta charset="utf-8">
 <style>body { margin:28px } label,input { display:block } input { width:280px; height:24px; margin:4px 0 10px }</style>
 <h1>Log-in to Example</h1><form method="post" action="/done">
  <fieldset><legend>If you're already registered</legend>
   <label for="username">Username or e-mail</label><input id="username" name="username">
   <label for="password">Password</label><input id="password" name="password" type="password">
   <button>Submit</button>
  </fieldset>
 </form>
 <form action="/search"><label for="search">Search</label><input type="search" id="search"></form>`;
// Mirror a publication search header and a separate login form which posts to
// its own page. Neither route contacts an external website.
function academicPage(deferred){
 const credentials=`<form method="post">
  <fieldset><legend>If you're already registered</legend>
   <label for="username">Username or e-mail</label>
   <input id="username" name="username" type="text" autocomplete="username" required ${deferred?'':'autofocus'}>
   <label for="password">Password</label>
   <input id="password" name="password" type="password" autocomplete="current-password" required>
   <input type="submit" value="Submit">
  </fieldset>
 </form>`;
 return `<!doctype html><meta charset="utf-8">
  <style>
   body { margin:24px; min-height:1300px; font:16px sans-serif }
   fieldset { padding:18px } label,input { display:block }
   input { width:280px; height:24px; margin:4px 0 10px }
  </style>
  <form method="get" action="/search"><input type="search" name="query" value="papers"></form>
  <h1>Log-in to Example</h1>
  ${deferred?`<template>${credentials}</template>
   <script>addEventListener('pageshow',()=>setTimeout(()=>{
    document.body.append(document.querySelector('template').content.cloneNode(true));
   },350),{once:true})</script>`:credentials}`;
}
let submissions=0;
await ses.protocol.handle('https',request=>{
 const path=new URL(request.url).pathname;
 if(request.method==='POST')submissions++;
 const body=path==='/blank'?'<!doctype html><title>Welcome</title>':path==='/academic'||path==='/deferred'?academicPage(path==='/deferred'):
  path==='/fieldset'?fieldset:request.method!=='POST'||path==='/again'?form:path==='/verify'?'<input autocomplete="one-time-code">':'Signed in';
 return new Response(body,{status:path==='/denied'?401:200,headers:{'Content-type':'text/html;charset=utf-8'}});
});
const window=new BrowserWindow({show:false,webPreferences:{preload:join(root,'preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false}});
const view=createWebsiteView(ses),wc=view.webContents;window.contentView.addChildView(view);view.setBounds({x:0,y:100,width:620,height:480});
const tab={view,navigation:0},tabs={current:()=>tab};
const accounts={generation:1,status:'online',safeStorage,origin:'https://vault.example.test',data:{account:{id:accountId,brainId},hosts:[{id:brainId}],session:{id:sessionId,expiresAt:Date.now()+600000}},
 request:async(_path,{body,signal})=>{const res=await fetch(api,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal});if(!res.ok)throw Error('fixture transport rejected');return {value:await res.json()};}};
const passwords=createWebsitePasswords({BrowserWindow,ipc:ipcMain,window,tabs,accounts,root,profile:dir,assertShell:e=>{
 if(e.sender!==window.webContents||e.senderFrame!==window.webContents.mainFrame||e.senderFrame.url!==pathToFileURL(join(root,'shell.html')).href)throw Error();
},blocked:()=>false,notify:()=>{},refresh:()=>{}});
let shown=0,armed=false;
wc.on('did-start-navigation',(_e,_url,inPlace,main)=>{if(main&&!inPlace){armed=false;tab.navigation++;passwords.changed();}});
// The page may be armed before the first pointer event. Never observe submitted data.
ipcMain.on('website-password:reply',(event,_id,kind)=>{if(event.sender===wc&&kind==='armed')armed=true;});
app.on('browser-window-created',(_event,child)=>{child.on('show',()=>{shown++;});});
await window.loadFile(join(root,'shell.html'));
window.show();window.focus();wc.focus();
await wc.loadURL(site+(process.env.CLOUSTRA_FIXTURE_BLANK==='1'?'/blank':'/login'));
globalThis.passwordFixture={
 timing:()=>passwords.timing(),
 window,wc,view,shown:()=>shown,submissions:()=>submissions,armed:()=>armed,state:()=>passwords.state(),
 changeAccount:()=>{accounts.generation++;passwords.changed();},
 open:()=>window.webContents.executeJavaScript('window.butlerBrowser.openWebsitePasswords()'),
 async click(selector){
  const point=await wc.executeJavaScript('(()=>{const b=document.querySelector('+JSON.stringify(selector)+').getBoundingClientRect();return {x:Math.round(b.x+b.width/2),y:Math.round(b.y+b.height/2)}})()');
  point.x=Math.round(point.x*wc.getZoomFactor());point.y=Math.round(point.y*wc.getZoomFactor());
  wc.sendInputEvent({type:'mouseMove',...point});
  for(const type of ['mouseDown','mouseUp'])wc.sendInputEvent({type,button:'left',clickCount:1,...point});
 },
};
app.once('before-quit',()=>passwords.close());
}
void launch().catch(error=>{console.error(error.message);app.exit(1);});
