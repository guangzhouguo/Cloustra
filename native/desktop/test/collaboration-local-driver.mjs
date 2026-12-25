// Isolated integration: real desktop IPC + loopback server; no user profile or credentials.
import {app,safeStorage} from 'electron';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {AccountClient} from '../accounts.mjs';
import {createDesktopApp} from '../app.mjs';
app.commandLine.appendSwitch('use-mock-keychain');app.on('window-all-closed',()=>{});
async function main(){
const profile=process.argv[2];app.setPath('userData',profile);
const local='11111111-1111-4111-8111-111111111111',remote='22222222-2222-4222-8222-222222222222',origin='https://cloud.example.test';
let browser,rejectCloud,cloudRequests=0;const request=AccountClient.prototype.request;
// Hold the account transport boundary; local desktop operations must not wait
// for it regardless of whether account traffic uses Node fetch or scoped HTTPS.
AccountClient.prototype.request=function(path){
 if(this.origin!==origin)throw Error('Unexpected external account origin');
 if(path==='logout')return Promise.resolve({value:{}});
 cloudRequests++;return new Promise((_,reject)=>{rejectCloud=reject;});
};
const server=createServer((req,res)=>{
 if(req.url.startsWith('/api/')){res.setHeader('Content-Type','application/json');
  if(req.url==='/api/computers/setup')return res.end(JSON.stringify({configured:true,hostId:local,name:'Local fixture',platform:'darwin',origin,url:origin+'/computers/'+local+'/'}));
  if(req.url==='/api/codex-server')return res.end(JSON.stringify({capabilities:{collaboration:1,collaborationFrame:1,history:true}}));
  if(req.url==='/api/bootstrap')return res.end(JSON.stringify({csrfToken:'fixture'}));
  res.statusCode=404;return res.end('{}');
 }
 res.setHeader('Content-Type','text/html');res.end('<title>Local fixture</title><h1>Saved local room</h1><input value="saved draft">');
});
const bounded=async work=>{let timer;try{return await Promise.race([work,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Local work waited for the cloud')),4000);})]);}finally{clearTimeout(timer);}};
try{
 await app.whenReady();server.listen(0,'127.0.0.1');await once(server,'listening');const home='http://127.0.0.1:'+server.address().port+'/';
 const account=new AccountClient({profile,safeStorage,origin});account.token='a'.repeat(43);account.data={account:{id:'33333333-3333-4333-8333-333333333333',username:'fixture',brainId:remote},session:{id:'44444444-4444-4444-8444-444444444444',expiresAt:Date.now()+60000},csrfToken:'fixture',hosts:[{id:local,name:'Local fixture',url:origin+'/computers/'+local+'/',online:false},{id:remote,name:'Remote fixture',url:origin+'/computers/'+remote+'/',online:true}]};account.selectedId=origin+'/computers/'+remote+'/';account.connectionDeviceId=account.selectedId;await account.persist();
 browser=await bounded(createDesktopApp({profile,host:{homeURL:home,start:async()=>{},stop:async()=>{}},restore:false,visible:false,exposeControl:false}));
 const wc=browser.tabs.current().view.webContents;wc.setBackgroundThrottling(false);
 const deadline=Date.now()+4000;
 while((!wc.getURL().startsWith(home)||wc.isLoadingMainFrame())&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,20));
 assert.ok(wc.getURL().startsWith(home)&&!wc.isLoadingMainFrame(),'Local workbench did not load: '+wc.getURL());
 assert.equal(await bounded(wc.executeJavaScript('document.querySelector("h1")?.textContent')),'Saved local room');
 const directory=await bounded(wc.executeJavaScript('window.cloustraCollaboration.devices()'));
 assert.equal(directory.localHostId,local);assert.equal(directory.devices[0].online,true);assert.equal(directory.devices[1].online,false);
 const lease='55555555-5555-4555-8555-555555555555';
 const openedAt=performance.now();const dest=await bounded(wc.executeJavaScript(`window.cloustraCollaboration.open('${local}','${lease}')`));assert.equal(dest.kind,'native');console.log('local-open-ms:'+Math.round(performance.now()-openedAt));
 const view=browser.window.contentView.children.find(v=>v.webContents?.getURL().includes('collaborationFrame=1'));
 assert(view,'local document actually mounted');assert(view.webContents.getURL().startsWith(home));
 assert.equal(await view.webContents.executeJavaScript('document.querySelector("input").value'),'saved draft');
 assert.equal(await browser.homeSession.resolveProxy(home),'DIRECT');assert.equal(cloudRequests,1,'local operations do not add cloud authorization requests');
 rejectCloud(Error('Network disconnected'));await new Promise(r=>setTimeout(r,30));
 const offline=await bounded(wc.executeJavaScript('window.cloustraCollaboration.devices()'));assert.equal(offline.devices[0].online,true);
 rejectCloud(Error('Network disconnected'));await new Promise(r=>setTimeout(r,30));
 await wc.executeJavaScript(`window.cloustraCollaboration.close('${lease}')`);
 await browser.window.webContents.executeJavaScript("window.butlerBrowser.action({type:'account-logout'})");
 const signedOut=await bounded(wc.executeJavaScript('window.cloustraCollaboration.devices()'));assert.equal(signedOut.devices.length,1);assert.equal(signedOut.devices[0].id,local);
 await bounded(wc.executeJavaScript(`window.cloustraCollaboration.open('${local}','${lease}')`));
 console.log('collaboration-local:passed');
}catch(error){console.error(error.stack);process.exitCode=1;}finally{
 rejectCloud?.(Error('Fixture closed'));AccountClient.prototype.request=request;await browser?.close();server.closeAllConnections();await new Promise(r=>server.close(r));app.exit(process.exitCode??0);
}

}
void main();
