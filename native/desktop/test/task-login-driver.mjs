// No external requests, real sign-ins or user profiles.
import {app,BrowserWindow} from 'electron';
import {registerFixtureEditing} from './fixture-edit.mjs';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {BrowserTabs} from '../tabs.mjs';
import {createWebsiteSession} from '../engine.mjs';
import {createTaskTabAdapter} from '../task-tab-adapter.mjs';
import {PageEndpoint} from '../page-handoff/endpoint.mjs';
app.setPath('userData',process.argv[2]);
app.on('window-all-closed',()=>{});
async function run(){
 await app.whenReady();
 async function desktop(mode){
  const window=new BrowserWindow({show:false});
  const session=await createWebsiteSession('persist:ordinary-'+mode);
  registerFixtureEditing(session);
  session.protocol.handle('https',request=>{
   const content=new URL(request.url).pathname==='/done'?'New location':new URL(request.url).pathname==='/compose'?'<input type="text">':'<input type="password">';
   return new Response('<html><body>'+content+'</body></html>',{headers:{'Content-Type':'text/html'}});
  });
  const context={mode,session,target:{id:'host'}};
  const tabs=new BrowserTabs({window,defaultContext:context,onChange(){}});
  const adapter=createTaskTabAdapter({tabs,getContext:()=>context});
  return {window,tabs,adapter,context,endpoint:new PageEndpoint({tabs,context})};
 }
 async function move(from,to,homePageId,retain=false){
  const page=from.endpoint.snapshot().find(p=>p.id===from.tabs.current()?.id)??from.endpoint.snapshot()[0],transferId=randomUUID();
  const {id,revision}=page;
  assert.equal(page.profile,'daily');assert.equal(page.kind,'native');
  const document=await from.endpoint.handle({kind:'export',transferId,id,revision});
  const target=await to.endpoint.handle({kind:'prepare',transferId,document,homePageId});
  const released=await from.endpoint.handle({kind:'release',transferId,id,revision,allowRetention:true});
  assert.deepEqual(released,retain?{closed:false,retained:true}:{closed:true});
  await to.endpoint.handle({kind:'activate',transferId,id:target.id});
  assert.equal(from.tabs.items.length,retain?1:0);
  const wc=to.tabs.current().view.webContents;
  await wc.executeJavaScript('document.readyState');
  return wc;
 }
 const host=await desktop('local'),air=await desktop('connected'),taskId=randomUUID();
 await host.adapter.open(taskId,'https://account.example.test/custom/path');
 const source=host.tabs.items[0];
 assert.equal(source.view.webContents.session,host.context.session);
 assert.equal(source.taskId,undefined);
 await assert.rejects(host.adapter.execute(taskId,{kind:'read'}),/表单/);
 const wc=await move(host,air);
 assert.equal(wc.session,air.context.session);
 assert.throws(()=>host.adapter.info(taskId),/其他设备/);
 await wc.loadURL('https://console.example.test/done');
 const restored=await move(air,host,source.id);
 assert.equal(restored.session,host.context.session);
 assert.equal(restored.getURL(),'https://console.example.test/done');
 await restored.executeJavaScript('document.readyState');
 assert.match((await host.adapter.execute(taskId,{kind:'read'})).text,/New location/);
 await restored.loadURL('https://console.example.test/compose');
 await host.adapter.execute(taskId,{kind:'fill',selector:'input',text:'draft only'});
 const fresh=await move(host,air,undefined,true);
 assert.equal(await fresh.executeJavaScript("document.querySelector('input').value"),'');
 assert.equal(await restored.executeJavaScript("document.querySelector('input').value"),'draft only');
 assert.throws(()=>host.adapter.info(taskId),/其他设备/);
 await fresh.loadURL('https://console.example.test/done');
 await move(air,host,source.id);
 assert.equal(host.tabs.items.length,2);
 assert.match((await host.adapter.execute(taskId,{kind:'read'})).text,/New location/);
 await host.adapter.close(taskId);
 assert.equal(host.tabs.items[0].view.webContents,restored);
 for(const device of [host,air]){device.endpoint.close();device.tabs.destroy();device.window.destroy();}
}
run().then(()=>app.exit(0),e=>{console.error(e.stack);app.exit(1);});
