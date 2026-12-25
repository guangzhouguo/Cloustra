import {createServer} from 'node:http';
import {mkdtempSync,realpathSync,mkdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';import {join} from 'node:path';
import {expect,it} from 'vitest';
import {createApp} from '../src/server/app';import {Store} from '../src/server/store';import {CodexAdapter} from '../src/server/adapters/codex';
import {matchRemoteCall} from '../src/shared/remote/registry';
const transactionModule='../native/desktop/updates/transaction.mjs';
it('uses the incremental updater gate to block real HTTP and direct calls until release',async()=>{
 const transaction=await import(transactionModule);expect(typeof transaction.enterQuarantine).toBe('function');
 const root=realpathSync(mkdtempSync(join(tmpdir(),'cloustra-content-gate-'))),dataDir=join(root,'state');mkdirSync(dataDir,{mode:0o700});
 const store=new Store(join(dataDir,'state.sqlite')),token='fixture-token';
 const app=createApp({store,adapter:new CodexAdapter({codexHome:join(root,'empty-codex')}),projectRoot:root,dataDir,credentialConfigured:false,token,runtime:{send:async input=>store.createTask(input).task,stop:async()=>{},close:async()=>{}}});
 const server=createServer(app);await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const url=`http://127.0.0.1:${(server.address()as{port:number}).port}`;
 const config={root,data:dataDir,transactionDir:join(root,'transaction')},journal={id:'content-update-fixture',quarantineIntent:true};
 try{
  await transaction.enterQuarantine(config,journal,{updateStatus:async()=>({owned:true,projectRoot:root,csrfToken:token}),drain:async()=>({busy:false})});
  expect((await fetch(url+'/api/messages')).status).toBe(503);
  const direct=await app.locals.executeRemote(matchRemoteCall('GET','/api/messages'),{accessMode:'local',csrfToken:token,signal:new AbortController().signal,assertAuthorized(){}});expect(direct.status).toBe(503);
  expect((await fetch(url+'/api/health')).status).toBe(200);
  await transaction.leaveQuarantine(config,journal);expect((await fetch(url+'/api/messages')).status).toBe(200);
 }finally{await app.locals.directManager.close();app.locals.closeUploadTransfers();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));store.close();rmSync(root,{recursive:true,force:true});}
});
it('quarantines both HTTP and direct business calls until the upgrade commits, preserving local status',async()=>{
 const root=mkdtempSync(join(tmpdir(),'butler-update-gate-')),dataDir=join(root,'state');mkdirSync(dataDir,{mode:0o700});
 const store=new Store(join(dataDir,'state.sqlite')),token='fixture-token';let sends=0;
 const app=createApp({store,adapter:new CodexAdapter({codexHome:join(root,'empty-codex')}),projectRoot:root,dataDir,credentialConfigured:false,token,runtime:{send:async input=>{sends++;return store.createTask(input).task;},stop:async()=>{},close:async()=>{}}});
 const server=createServer(app);await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const url=`http://127.0.0.1:${(server.address()as{port:number}).port}`;
 const directory=join(root,'state Updates');mkdirSync(directory,{mode:0o700});const file=join(directory,'active.json');
 try{
  writeFileSync(file,JSON.stringify({format:1,dataDir,phase:'installing'}),{mode:0o600});
  expect((await fetch(url+'/api/messages')).status).toBe(503);expect((await fetch(url+'/api/health')).status).toBe(200);
  expect((await fetch(url+'/api/desktop-updates/status')).status).toBe(200);
  const result=await app.locals.executeRemote(matchRemoteCall('GET','/api/messages'),{accessMode:'local',csrfToken:token,signal:new AbortController().signal,assertAuthorized(){}});expect(result.status).toBe(503);
  expect(sends).toBe(0);
  writeFileSync(file,JSON.stringify({format:1,dataDir,phase:'committed'}),{mode:0o600});expect((await fetch(url+'/api/messages')).status).toBe(200);
 }finally{await app.locals.directManager.close();app.locals.closeUploadTransfers();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));store.close();rmSync(root,{recursive:true,force:true});}
});
