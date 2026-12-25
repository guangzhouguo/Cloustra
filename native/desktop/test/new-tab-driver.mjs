import {app,Menu} from 'electron';
import {createServer} from 'node:http';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createDesktopApp} from '../app.mjs';
import {startBrowserWithHost} from '../host.mjs';
app.on('window-all-closed',()=>{});
async function main(){
 const profile=process.argv[2];if(!profile)throw Error('Fixture profile required');app.setPath('userData',profile);app.setName('Cloustra Homepage Verification');
 let offline=false;
 const server=createServer((_req,res)=>{if(_req.url==='/no-document'){res.writeHead(204);res.end();return;}if(offline){res.writeHead(503,{'Content-Type':'text/html'});res.end('offline');return;}res.setHeader('Content-Type','text/html');res.end(`<title>Workspace fixture</title><script>if(window.cloustraHostBrowser){window.commands=[];window.cloustraHostBrowser.onCommand(value=>{window.commands.push(value);if(value.url)window.cloustraHostBrowser.report({url:value.url,title:'Host website fixture',selected:true,loading:false,route:'local'});});window.cloustraHostBrowser.ready();}</script>`);});server.listen(0,'127.0.0.1');await once(server,'listening');const origin='http://127.0.0.1:'+server.address().port+'/';
 const host={homeURL:origin,start:async()=>{},stop:async()=>{}};
 const launch=restore=>startBrowserWithHost(host,()=>createDesktopApp({profile,host,visible:false,restore,exposeControl:false}));
 let browser;const timer=setTimeout(()=>app.exit(2),35000);
 async function until(check){const end=Date.now()+10000;while(Date.now()<end){if(await check())return;await new Promise(r=>setTimeout(r,40));}throw Error('Homepage did not become ready');}
 try{
  await app.whenReady();browser=await launch(false);let requests=0;
  if(process.platform!=='darwin'){
   assert.equal(browser.window.isMenuBarVisible(),false);
   assert.equal(browser.window.isMenuBarAutoHide(),false);
  }
  await browser.websiteSession.protocol.handle('https',request=>{requests++;return new Response('<title>Destination fixture</title><h1>'+new URL(request.url).hostname+'</h1>',{headers:{'Content-Type':'text/html'}});});
  const shell=browser.window.webContents,workbench=browser.tabs.current().view.webContents;
  const progress=()=>shell.executeJavaScript("document.getElementById('console-download-progress').textContent");
  await until(()=>workbench.getTitle()==='Workspace fixture');
  const top=()=>browser.tabs.current().view.getBounds().y;
  assert.equal(top(),104);
  assert.equal(await workbench.executeJavaScript('cloustraWorkspaceBar.setInline(true)'),true);
  assert.equal(top(),0);
  const visibleBars=()=>shell.executeJavaScript("['body>header','#navigation'].filter(selector=>document.querySelector(selector).getClientRects().length)");
  // A 204 navigates the main frame without replacing the workbench document.
  // Its mounted toolbar is still the only owner, even without another IPC.
  await workbench.executeJavaScript("window.originalWorkspace=true;history.replaceState({},'', '/?app=codex&workspaceSession=aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee')");
  const stopped=once(workbench,'did-stop-loading');
  await workbench.loadURL(origin+'no-document').catch(()=>{});
  await stopped;
  assert.equal(await workbench.executeJavaScript('window.originalWorkspace'),true);
  assert.equal(top(),0,'a cancelled main-frame navigation must not expose a second toolbar');
  assert.deepEqual(await visibleBars(),[]);
  const activeWorkspace=browser.tabs.current();
  activeWorkspace.readinessFailed=true;browser.tabs.layout();
  assert.equal(top(),0,'a failed connection check does not replace a live document');
  activeWorkspace.readinessFailed=false;browser.tabs.layout();
  const initialTabCount=browser.tabs.items.length;
  await workbench.executeJavaScript("void window.open(location.href,'_blank')");
  // The native open handler has run by the time the renderer can answer again.
  assert.equal(await workbench.executeJavaScript('window.originalWorkspace'),true);
  assert.equal(browser.tabs.items.length,initialTabCount,'a workbench popup must not create a nested workbench');
  assert.equal(browser.tabs.current(),activeWorkspace);
  assert.deepEqual(await visibleBars(),[]);
  await workbench.executeJavaScript("cloustraWorkspaceBar.show('tools')");
  assert.equal(top(),56);
  assert.deepEqual(await visibleBars(),['#navigation']);
  await until(()=>shell.executeJavaScript("!document.getElementById('collapse-tools').hidden"));
  await shell.executeJavaScript("document.getElementById('collapse-tools').click()");
  await until(()=>top()===0);
  await workbench.executeJavaScript('cloustraWorkspaceBar.setInline(false)');
  assert.equal(top(),104);
  await workbench.executeJavaScript(`(async()=>{
   const frame=document.createElement('iframe');
   const loaded=new Promise(resolve=>frame.onload=resolve);
   frame.src='/office.html';document.body.append(frame);await loaded;
   window.reportOffice=(name,percent)=>frame.contentWindow.top.cloustraConsoleDownloads.report('11111111-1111-4111-8111-111111111111',name?[{name,percent}]:[]);
   await window.reportOffice('archive.zip',98);
  })()`);
  await until(async()=>await progress()==='下载 98%');
  assert.equal(await workbench.executeJavaScript('cloustraConsoleDownloads.uploads'),true);
  await workbench.executeJavaScript("cloustraConsoleDownloads.report('22222222-2222-4222-8222-222222222222',[{name:'notes.md',percent:32,kind:'upload'}])");
  await until(async()=>await progress()==='上传 32% · 下载 98%');
  await workbench.executeJavaScript("window.reportOffice()");
  await until(async()=>await progress()==='上传 32%');
  await browser.window.webContents.executeJavaScript("window.butlerBrowser.action({type:'new'})");const wc=browser.tabs.current().view.webContents;
  await until(()=>wc.getURL()==='cloustra://newtab/'&&wc.getTitle()==='新标签页');await until(()=>wc.executeJavaScript('document.querySelector(".logo")?.naturalWidth===544'));
  await until(async()=>await progress()==='');
  assert.equal(await wc.executeJavaScript('typeof cloustraConsoleDownloads'),'undefined');
  assert.equal(requests,0,'A new tab must not contact Google');assert.deepEqual(await wc.executeJavaScript('[typeof require,typeof process,typeof butlerBrowser]'),['undefined','undefined','undefined']);
  assert.equal(await wc.executeJavaScript('document.querySelectorAll(".shortcut a").length'),3);console.log('PASS local new-tab homepage loads logo and search without any external request or privileged bridge');
  await wc.executeJavaScript("document.querySelector('.add').click();document.getElementById('shortcut-name').value='Example';document.getElementById('shortcut-url').value='example.com';document.getElementById('shortcut-form').requestSubmit();true",true);
  assert.equal(await wc.executeJavaScript('document.querySelectorAll(".shortcut a").length'),4);wc.reload();await until(()=>wc.executeJavaScript('document.querySelectorAll(".shortcut a").length===4').catch(()=>false));assert.equal(requests,0);console.log('PASS adding a shortcut persists after reload while homepage remains local');
  await wc.executeJavaScript("document.getElementById('query').value='中文 search';document.getElementById('search').requestSubmit();true",true);
  await until(()=>browser.tabs.current()?.view?.webContents.getURL().startsWith('https://www.google.com/search'));
  assert.equal(browser.tabs.current().hostBrowser,false);assert.equal(new URL(browser.tabs.current().url).searchParams.get('q'),'中文 search');assert(requests>0);console.log('PASS homepage search uses the original website in a native view');
  const native=browser.tabs.current().view.webContents;
  await browser.window.webContents.executeJavaScript("window.butlerBrowser.action({type:'navigate',value:'example.com'})");await until(()=>native.getURL()==='https://example.com/');
  assert.equal(browser.tabs.current().view.webContents,native);assert.equal(browser.tabs.current().hostBrowser,false);console.log('PASS address navigation preserves the native page');
  const before=browser.tabs.items.length;
  await browser.window.webContents.executeJavaScript("window.butlerBrowser.action({type:'pages'})");
  assert.equal(browser.tabs.items.length,before,'directory must not allocate a DOM portal');
  assert.equal(await browser.window.webContents.executeJavaScript("document.getElementById('page-panel').hidden"),false);
  await browser.window.webContents.executeJavaScript("window.butlerBrowser.action({type:'page-dismiss'})");
  await shell.executeJavaScript("window.butlerBrowser.action({type:'workspace',side:'local'})");
  const project=browser.tabs.current();
  const items=Menu.getApplicationMenu().items.find(item=>item.label==='浏览').submenu.items;
  for(const action of ['toolbar','picker','CmdOrCtrl+R','F5']){
   const address=origin+'?workspaceSession='+encodeURIComponent(action)+'#room';
   offline=true;await project.view.webContents.loadURL(address).catch(()=>{});
   await until(()=>project.loadFailed&&shell.executeJavaScript("!!document.querySelector('#workspace-retry').getClientRects().length"));
   offline=false;
   if(action==='toolbar')await shell.executeJavaScript("document.getElementById('workspace-retry').click()");
   else if(action==='picker'){
    await shell.executeJavaScript("window.butlerBrowser.action({type:'devices',open:true})");
    await until(()=>shell.executeJavaScript("!!document.querySelector('#device-retry').getClientRects().length"));
    await shell.executeJavaScript("document.getElementById('device-retry').click()");
   }else items.find(item=>item.accelerator===action).click();
   await until(()=>project.view?.webContents.getTitle()==='Workspace fixture'&&project.view.webContents.getURL()===address);
   assert.equal(browser.tabs.current(),project);assert.equal(browser.tabs.hidden,false);
  }
  const bad=await browser.websiteSession.fetch('cloustra://newtab/app.mjs');assert.equal(bad.status,404);console.log('PASS internal protocol cannot expose application files');
  await browser.window.webContents.executeJavaScript("window.butlerBrowser.action({type:'new'})");await until(()=>browser.tabs.current().url==='cloustra://newtab/');
  await browser.close();browser=await launch(true);
  assert.ok(browser.tabs.items.some(tab=>tab.url==='cloustra://newtab/'),'The local homepage must survive restart');assert.ok(browser.tabs.items.some(tab=>!tab.hostBrowser&&tab.url==='https://example.com/'),'Native tabs must not restore into DOM portals');
  console.log('PASS local homepage tabs restore without switching to a website');console.log(JSON.stringify({homepageChecksPassed:true}));
 }catch(e){console.error(e.stack);process.exitCode=1;}
 finally{clearTimeout(timer);await browser?.close();server.closeAllConnections();await new Promise(r=>server.close(r));app.exit(process.exitCode??0);}
}
void main().catch(e=>{console.error(e.stack);app.exit(1);});
