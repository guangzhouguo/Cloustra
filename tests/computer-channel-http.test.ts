import {createServer} from 'node:http';
import {mkdtempSync,mkdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {createApp} from '../src/server/app';
import {Store} from '../src/server/store';
import {CodexAdapter} from '../src/server/adapters/codex';

it.each(['stable','development',undefined] as const)('enforces the running %s channel at HTTP routes independently of owner status and later metadata changes',async channel=>{
 const root=mkdtempSync(join(tmpdir(),'butler-computer-channel-'));
 const serverDirectory=join(root,'dist/server');mkdirSync(serverDirectory,{recursive:true});
 const release={format:1,application:'mac-butler',version:'1.2.3',buildId:'fixture',builtAt:'2026-10-15T00:00:00.000Z',revision:'a'.repeat(40),apiVersion:1,channel,tag:channel==='stable'?'v1.2.3':null};
 if(channel)writeFileSync(join(serverDirectory,'release-info.json'),JSON.stringify(release));
 const config={origin:'https://example.com',secret:'s'.repeat(43)};
 writeFileSync(join(root,'cloud-inbox.json'),JSON.stringify({...config,...(channel==='development'?{basePath:'/computers/11111111-1111-4111-8111-111111111111'}:{})}),{mode:0o600});
 const store=new Store(join(root,'state.sqlite'));
 const app=createApp({store,adapter:new CodexAdapter({codexHome:join(root,'empty-codex')}),projectRoot:root,dataDir:root,credentialConfigured:true,token:'fixture-local-token',runtime:{send:async input=>store.createTask(input).task,stop:async()=>{},close:async()=>{}}});
 const server=createServer(app);await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 const url=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
 try{
  writeFileSync(join(serverDirectory,'release-info.json'),JSON.stringify({...release,channel:'development',tag:null}));
  const manifest=await fetch(url+'/release-info.json');
  if(channel)expect((await manifest.json()).channel).toBe(channel);
  else expect(manifest.status).toBe(404);
  const setup=await (await fetch(url+'/api/computers/setup')).json();
  expect(setup).toMatchObject({channel:channel??'unknown',canManage:false,configured:true});
  expect((await fetch(url+'/api/health')).status).toBe(200);
  if(channel!=='development'){
   const status=await (await fetch(url+'/api/developer/status')).json();
   expect(status).toMatchObject({enabled:false,canManage:false,previewUrl:null});
   for(const endpoint of ['latest','releases','selection','enabled']){
    const response=await fetch(url+'/api/developer/'+endpoint,{method:'POST',headers:{'Content-Type':'application/json','X-Butler-Token':'fixture-local-token'},body:'{}'});
    expect(response.status).toBe(403);
   }
   expect((await fetch(url+'/_developer-preview/')).ok).toBe(false);
  }
  expect((await fetch(url+'/api/computers')).status).toBe(200);
  expect((await fetch(url+'/api/computers/admin')).status).toBe(403);
  for(const [action,body] of [['invite',{name:'Fixture',platform:'darwin'}],['revoke',{id:'11111111-1111-4111-8111-111111111111'}]] as const){
   const response=await fetch(url+'/api/computers/admin/'+action,{method:'POST',headers:{'Content-Type':'application/json','X-Butler-Token':'fixture-local-token'},body:JSON.stringify(body)});
   expect(response.status).toBe(403);
  }
 }finally{
  await app.locals.directManager.close();app.locals.closeUploadTransfers();
  await new Promise<void>(resolve=>server.close(()=>resolve()));store.close();rmSync(root,{recursive:true,force:true});
 }
});
