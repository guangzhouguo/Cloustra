import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {join} from 'node:path';
import {mkdir,writeFile} from 'node:fs/promises';
import {app,BrowserWindow,session} from 'electron';
import {WebSocketServer} from 'ws';
import {BrowserTabs} from '../tabs.mjs';
import {restrictControlSession} from '../browser-context.mjs';
import {desktopWorkspaceAssets,installDesktopWorkspaceAssets} from '../workspace-assets.mjs';

const directory=process.argv[2];
app.setPath('userData',join(directory,'profile'));
const ids=['11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222'];
let entries=0,unexpected=0;
const server=createServer(async(req,res)=>{
  const [,group,id,api,operation]=req.url.split('?')[0].split('/');
  if(group==='social'){
    if(req.url==='/social/?expired'||req.url==='/social/conferences/001234567?expired'){res.writeHead(401,{'Content-Type':'text/html'});res.end('<title>Sign in</title>');return;}
    if(req.url==='/social/?data'){res.writeHead(200,{'Content-Type':'text/plain'});res.end('Gateway response');return;}
    if(req.url==='/social/?join'){res.writeHead(302,{Location:'/social/conferences/'});res.end();return;}
    res.setHeader('Content-Type','text/html');
    res.end(id==='conferences'?'<title>Conference</title>':'<title>Published message interface</title>');
    return;
  }
  if(group==='computers'&&ids.includes(id)&&!api){
    if(req.url.endsWith('butlerToolWindow=44444444-4444-4444-8444-444444444444')){
      res.writeHead(401,{'Content-Type':'text/html'});res.end('<title>Sign in</title>');return;
    }
    entries++;res.setHeader('Content-Type','text/html');
    res.end('<html><head><meta name="butler-client-base" content="/computers/'+id+'/_client/old-host"><title>Other computer interface</title></head></html>');return;
  }
  if(api==='_client'&&req.url.endsWith('/old-host/tools/download/worker.js')){res.setHeader('Content-Type','text/javascript');res.end('self.oninstall=()=>self.skipWaiting()');return;}
  if(group!=='computers'||!ids.includes(id)||api!=='api'){unexpected++;res.writeHead(404);res.end();return;}
  if(req.headers.cookie!=='workspace='+id||req.headers['x-cloustra-account']!=='1'){res.writeHead(401);res.end();return;}
  if(operation==='redirect'){res.writeHead(302,{Location:'directory'});res.end();return;}
  if(req.method==='POST'&&req.headers.origin!=='http://'+req.headers.host){res.writeHead(403);res.end('Origin mismatch');return;}
  const body=[];for await(const chunk of req)body.push(chunk);
  res.setHeader('Content-Type','application/json');
  res.end(JSON.stringify({id,method:req.method,body:Buffer.concat(body).toString(),csrf:req.headers['x-butler-token']}));
});
const sockets=new WebSocketServer({noServer:true});
server.on('upgrade',(req,socket,head)=>{
  const id=req.url.split('/')[2];
  if(!ids.includes(id)||req.url!='/computers/'+id+'/events'||req.headers.cookie!=='workspace='+id){socket.destroy();return;}
  sockets.handleUpgrade(req,socket,head,ws=>ws.send(id));
});
let phase='initializing';
const deadline=setTimeout(()=>{console.error('Timed out '+phase);app.exit(2);},24000);
async function main(){
  await app.whenReady();
  await mkdir(join(directory,'assets'));
  await writeFile(join(directory,'index.html'),'<html><head><title>Installed workspace</title></head><body><input><script src="./assets/ui.js"></script></body></html>');
  await writeFile(join(directory,'assets/ui.js'),'document.documentElement.dataset.build="installed";');
  await writeFile(join(directory,'release-files.json'),JSON.stringify({'index.html':'fixture','assets/ui.js':'fixture'}));
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const serve=desktopWorkspaceAssets(directory),windows=[];
  for(const id of ids){
    const root='http://127.0.0.1:'+server.address().port+'/computers/'+id+'/',ses=session.fromPartition('ui-'+id);
    restrictControlSession(ses,root,{account:true});
    await ses.cookies.set({url:root,name:'workspace',value:id,path:'/',httpOnly:true});
    const win=new BrowserWindow({show:false,webPreferences:{session:ses,sandbox:true,contextIsolation:true,nodeIntegration:false}});
    await installDesktopWorkspaceAssets(win.webContents,root,serve);
    windows.push(win);
    phase='loading local interface';
    await win.loadURL(root+'?town=1');
    phase='requesting workspace data';
    const result=await win.webContents.executeJavaScript(`(async()=>{
      document.querySelector('input').value='draft-'+location.pathname;
      const get=await fetch('api/redirect').then(r=>r.json());
      const post=await fetch('api/write',{method:'POST',headers:{'X-Butler-Token':'fixture'},body:'a=b'}).then(r=>r.json());
      const socket=await new Promise((resolve,reject)=>{const ws=new WebSocket(new URL('events',location.href).href.replace(/^http/,'ws'));ws.onmessage=e=>{resolve(e.data);ws.close();};ws.onerror=()=>reject(Error('WebSocket connection failed'));});
      return {page:document.title,build:document.documentElement.dataset.build,get,post,socket};
    })()`);
    phase='starting versioned download worker';
    const worker=await win.webContents.executeJavaScript(`(async()=>{const scope=new URL(document.querySelector('meta[name="butler-client-base"]').content+'/tools/download/',location.href);const reg=await navigator.serviceWorker.register(new URL('worker.js',scope),{scope:scope.href});return !!reg;})()`);
    assert.equal(worker,true);
    assert.equal(result.page,'Installed workspace');assert.equal(result.build,'installed');assert.equal(result.get.id,id);
    assert.deepEqual(result.post,{id,method:'POST',body:'a=b',csrf:'fixture'});assert.equal(result.socket,id);
    assert.equal(await win.webContents.executeJavaScript("fetch('_cloustra/desktop-ui/assets/missing.js').then(r=>r.status)"),404);
  }
  for(const [i,win] of windows.entries())assert.equal(await win.webContents.executeJavaScript('document.querySelector("input").value'),'draft-/computers/'+ids[i]+'/');
  assert.equal(entries,ids.length);assert.equal(unexpected,0);
  phase='opening a Magic Space tool on another computer with an older web build';
  const target=ids[1],root='http://127.0.0.1:'+server.address().port+'/computers/'+target+'/';
  const context={mode:'connected',target:{id:target,url:root},controlSession:windows[1].webContents.session,
   prepareWorkspace:contents=>installDesktopWorkspaceAssets(contents,root,serve)};
  const shell=new BrowserWindow({show:false});
  const tabs=new BrowserTabs({window:shell,defaultContext:context});
  const tab=tabs.add(root+'?workspaceSession=example',{gateway:true,workspace:true,context});
  const opener=tab.view.webContents;
  await once(opener,'did-finish-load');
  assert.equal(await opener.executeJavaScript('document.documentElement.dataset.build'),'installed');
  const toolId='33333333-3333-4333-8333-333333333333';
  const childCreated=once(opener,'did-create-window');
  await opener.executeJavaScript(`window.testChild=window.open('?butlerToolWindow=${toolId}','butler-tool-${toolId}','popup,width=640,height=480');!!window.testChild`,true);
  const [child]=await childCreated;
  if(child.webContents.isLoading()||!child.webContents.getURL())await once(child.webContents,'did-finish-load');
  const payload=await child.webContents.executeJavaScript(`(async()=>({
    build:document.documentElement.dataset.build,owner:window.opener.location.pathname,
    base:document.querySelector('meta[name="butler-client-base"]')?.content,
    api:(await fetch('api/directory').then(r=>r.json())).id,
    preload:typeof window.cloustraDocumentTabs
  }))()`);
  assert.deepEqual(payload,{build:'installed',owner:new URL(root).pathname,base:new URL(root).pathname+'_client/old-host',api:target,preload:'undefined'});
  assert.equal(child.webContents.session,opener.session);
  assert.equal(child.getParentWindow(),null);
  assert.equal(unexpected,0);
  phase='returning unsaved edits to the same remote session';
  await opener.executeJavaScript(`
    window.draft=document.querySelector('input');draft.id='original-draft';draft.value='draft';
    testChild.document.body.append(draft);
    window.addEventListener('butler-native-tool-window-return',e=>{
      if(e.detail.id===${JSON.stringify(toolId)}){document.body.append(draft);e.detail.safeToClose=true;}
    });
  `);
  await child.webContents.executeJavaScript("document.querySelector('#original-draft').value+=' edited'");
  const closed=once(child,'closed');child.close();await closed;
  assert.equal(await opener.executeJavaScript("document.querySelector('#original-draft').value"),'draft edited');
  phase='expired tool session must not be replaced by installed HTML';
  const expiredId='44444444-4444-4444-8444-444444444444';
  const expiredCreated=once(opener,'did-create-window');
  await opener.executeJavaScript(`!!window.open('?butlerToolWindow=${expiredId}','butler-tool-${expiredId}','popup')`,true);
  const [expired]=await expiredCreated;
  if(expired.webContents.isLoading()||!expired.webContents.getURL())await once(expired.webContents,'did-finish-load');
  assert.equal(expired.webContents.getTitle(),'Sign in');
  expired.destroy();tabs.destroy();shell.destroy();
  phase='loading the installed message interface in the account origin';
  const social='http://127.0.0.1:'+server.address().port+'/social/';
  const messages=new BrowserWindow({show:false,webPreferences:{partition:'account-social-fixture',sandbox:true,contextIsolation:true,nodeIntegration:false}});
  await installDesktopWorkspaceAssets(messages.webContents,social,serve);
  await messages.loadURL(social+'?device=fixture#fuel');
  const result=await messages.webContents.executeJavaScript('({build:document.documentElement.dataset.build,script:document.scripts[0].src,location:location.href})');
  assert.deepEqual(result,{build:'installed',script:social+'_cloustra/desktop-ui/assets/ui.js',location:social+'?device=fixture#fuel'});
  await messages.loadURL(social+'?expired');
  assert.equal(messages.webContents.getTitle(),'Sign in');
  await messages.loadURL(social+'?data');
  assert.equal(await messages.webContents.executeJavaScript('document.body.innerText'),'Gateway response');
  phase='following the gateway redirect before using the installed conference UI';
  await messages.loadURL(social+'?join');
  assert.equal(messages.webContents.getURL(),social+'conferences/');
  assert.equal(messages.webContents.getTitle(),'Installed workspace');
  const conference=social+'conferences/001234567';
  await messages.loadURL(conference+'?source=invite');
  assert.equal(messages.webContents.getURL(),conference+'?source=invite');
  assert.equal(await messages.webContents.executeJavaScript('document.documentElement.dataset.build'),'installed');
  await messages.loadURL(conference+'?expired');
  assert.equal(messages.webContents.getTitle(),'Sign in');
  await messages.loadURL(conference+'/other');
  assert.equal(messages.webContents.getTitle(),'Conference');
  messages.destroy();
  for(const win of windows)win.destroy();
  console.log('Fixed desktop UI, isolated drafts, authorized reads, writes, redirects and real-time events passed.');
}
main().then(()=>{clearTimeout(deadline);app.exit(0);},error=>{console.error(phase,error.stack??String(error));app.exit(1);});
