import {it,expect} from 'vitest';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {createServer} from 'node:http';
import {createApp} from '../src/server/app';
import {Store} from '../src/server/store';
import {CodexAdapter} from '../src/server/adapters/codex';
import {secureDirectory} from '../src/shared/private-files.mjs';
import {closeTestApp} from './helpers/close-app';

it.skipIf(process.platform!=='win32')('checks live receipts through the local update API while quarantine continues to block business requests',async()=>{
 const root=await mkdtemp(join(tmpdir(),'windows-update-http-'));secureDirectory(root);
 const dataDir=join(root,'data');secureDirectory(dataDir);
 const store=new Store(join(dataDir,'state.sqlite'));
 const receipts=new DatabaseSync(join(dataDir,'codex-deliveries.sqlite'));
 receipts.exec("CREATE TABLE codex_deliveries(requestId TEXT,status TEXT);INSERT INTO codex_deliveries VALUES ('old','running')");
 let checks=0;
 const app=createApp({store,dataDir,projectRoot:root,adapter:new CodexAdapter({codexHome:join(root,'empty')}),token:'fixture-token',credentialConfigured:false,
  runtime:{send:async()=>{throw Error('No model task');},stop:async()=>{},close:async()=>{}},
  codexSync:{status:async()=>({state:'ready',canSend:true,reason:'fixture'}),list:()=>[],send:async()=>{throw Error('No native message');},idleReceiptsForUpdate:async()=>{checks++;return new Set(['old']);}},
 });
 const server=createServer(app);await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));
 const origin='http://127.0.0.1:'+(server.address()as{port:number}).port;
 const drain=()=>fetch(origin+'/api/desktop-updates/drain',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json','X-Butler-Token':'fixture-token'},body:'{}'}).then(response=>response.json());
 try{
  expect(await drain()).toMatchObject({busy:false,liveReceiptsChecked:true});expect(checks).toBe(1);
  expect(receipts.prepare('SELECT status FROM codex_deliveries').get()?.status).toBe('running');
  receipts.exec("INSERT INTO codex_deliveries VALUES ('new','queued')");expect(await drain()).toMatchObject({busy:true});
  const updates=join(root,'data Updates');secureDirectory(updates);
  await writeFile(join(updates,'active.json'),JSON.stringify({format:1,dataDir,phase:'installing'}));
  expect((await fetch(origin+'/api/messages')).status).toBe(503);
  expect((await fetch(origin+'/api/health')).status).toBe(200);
  expect(await drain()).toMatchObject({busy:true});
 }finally{
  await app.locals.directManager.close();await closeTestApp(app);await app.locals.officeDocuments?.close();
  server.closeAllConnections();await new Promise<void>(done=>server.close(()=>done()));receipts.close();store.close();await rm(root,{recursive:true,force:true,maxRetries:5});
 }
},30000);
