import {closeTestApp} from './helpers/close-app';
import {randomUUID} from 'node:crypto';
import {CodexTeamService} from '../src/server/codex-team/service';
import {request as httpRequest} from 'node:http';
import {secureDirectory} from '../src/shared/private-files.mjs';
import {it,expect,vi} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {createApp} from '../src/server/app';import {Store} from '../src/server/store';import {CodexAdapter} from '../src/server/adapters/codex';import {PublicAccess} from '../src/server/public-access';import {createPublicServer} from '../src/server/public-routes';import {isAllowedPublicRequest} from '../src/server/public-policy';import type {CodexServerService} from '../src/server/agent-workbench/service';
const request=(url:string,headers:Record<string,string>,body?:string)=>new Promise<{status:number;value:any}>((resolve,reject)=>{
 const req=httpRequest(url,{method:body===undefined?'GET':'POST',headers},res=>{let data='';res.setEncoding('utf8');res.on('data',chunk=>data+=chunk);res.on('end',()=>resolve({status:res.statusCode!,value:JSON.parse(data)}));});req.on('error',reject);req.end(body);
});
it('exposes only the registered Word assistant read and submit operations to paired mobile clients',()=>{
 const route='/api/uw/codex/sessions/'+randomUUID()+'/documents/'+randomUUID()+'/word-assistance';
 expect(isAllowedPublicRequest('GET',route)).toBe(true);expect(isAllowedPublicRequest('POST',route)).toBe(true);
 expect(isAllowedPublicRequest('DELETE',route)).toBe(false);expect(isAllowedPublicRequest('POST',route+'/admin')).toBe(false);
});
it('allows a paired phone to connect while rejecting missing CSRF, revoked pairing and unlisted Server actions',async()=>{
 const root=mkdtempSync(join(tmpdir(),'server-public-'));secureDirectory(root);const store=new Store(join(root,'state.sqlite')),access=new PublicAccess({dataDir:root,origin:'https://fixture.invalid'});
 const catalog={connected:true,account:'chatgpt',models:[{id:'fixture'}],error:''};const codexServer={connect:async()=>catalog,directory:()=>({catalog,projects:[],sessions:[]})} as unknown as CodexServerService;
 const app=createApp({store,codexServer,publicAccess:access,adapter:new CodexAdapter({codexHome:join(root,'empty')}),projectRoot:root,dataDir:root,credentialConfigured:false,token:'fixture',runtime:{send:async()=>{throw Error('unused');},stop:async()=>{},close:async()=>{}}});
 const server=createPublicServer(app);await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const base=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
 try{
  const pair=access.pair(access.createInvite().token,'test phone'),headers={Host:'fixture.invalid',Origin:'https://fixture.invalid',Cookie:`__Host-butler-public=${pair.token}`,'Content-Type':'application/json'};
  const send=(csrf?:string)=>request(base+'/api/codex-server/connect',{...headers,...csrf?{'X-Butler-Token':csrf}:{}},'{}');
  const connected=await send(pair.session.csrfToken);const response=connected.value;expect(connected.status,JSON.stringify(response)).toBe(200);expect(response).toMatchObject({connected:true,account:'chatgpt'});
  expect((await send()).status).toBe(403);
  expect((await request(base+'/api/codex-server',headers)).status).toBe(200);
  for(const path of ['/api/codex-server/exec','/api/codex-server/auth','/api/codex-server/sessions/11111111-1111-4111-8111-111111111111/delete'])expect(isAllowedPublicRequest('POST',path)).toBe(false);
  access.revoke(pair.session.id);expect((await send(pair.session.csrfToken)).status).toBe(401);
 }finally{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));await closeTestApp(app);store.close();rmSync(root,{recursive:true,force:true});}
});


it('serves the tiered workflow through the public listener with pairing and write CSRF',async()=>{
 const root=mkdtempSync(join(tmpdir(),'team-public-'));secureDirectory(root);const store=new Store(join(root,'state.sqlite'));
 const access=new PublicAccess({dataDir:root,origin:'https://fixture.invalid'});
 const teams=new CodexTeamService(join(root,'teams'),{baseline:async()=>'',dshReady:async()=>false,
  execute:async()=>JSON.stringify({tasks:[{id:'t1',tier:'simple',goal:'列出要点',acceptance:'与材料一致',dependsOn:[]}]}),
  stopCodex:async()=>{}});
 const codexServer={directory:()=>({projects:[]}),collectionArtifact:async()=>({name:'verified.csv',mime:'application/octet-stream',size:2,bytes:Buffer.from('42')})} as unknown as CodexServerService;
 const app=createApp({store,codexTeams:teams,codexServer,publicAccess:access,adapter:new CodexAdapter({codexHome:join(root,'empty')}),projectRoot:root,dataDir:root,credentialConfigured:false,token:'fixture',runtime:{send:async()=>{throw Error('unused');},stop:async()=>{},close:async()=>{}}});
 const server=createPublicServer(app);await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 const base='http://127.0.0.1:'+(server.address() as {port:number}).port+'/api/codex-teams';
 try{
  const device=access.pair(access.createInvite().token,'remote computer');
  const origin={Host:'fixture.invalid',Origin:'https://fixture.invalid','Content-Type':'application/json'};
  const paired={...origin,Cookie:'__Host-butler-public='+device.token};
  const write={...paired,'X-Butler-Token':device.session.csrfToken};
  expect((await request(base,paired))).toMatchObject({status:200,value:{runs:[],projects:[],dshReady:false}});
  expect((await request(base,origin)).status).toBe(401);
  const id=randomUUID(),body=JSON.stringify({requestId:id,goal:'整理需求',projectId:null});
  expect((await request(base,paired,body)).status).toBe(403);
  expect((await request(base,write,body))).toMatchObject({status:201,value:{id}});
  expect((await request(base+'/'+id,paired))).toMatchObject({status:200,value:{id,goal:'整理需求'}});
  const stop=JSON.stringify({requestId:randomUUID(),action:'stop'});
  expect((await request(base+'/'+id+'/actions',paired,stop)).status).toBe(403);
  expect((await request(base+'/'+id+'/actions',write,stop))).toMatchObject({status:200,value:{phase:'stopped'}});
  expect((await request(base+'/'+id+'/exec',write,'{}')).status).toBe(403);
  const artifact=base+'/'+id+'/artifacts/t1/csv';
  expect((await request(artifact,origin)).status).toBe(401);
  expect((await request(artifact,paired)).status).toBe(404);
  const withFile=teams.detail(id);withFile.workers[0].call.state='done';withFile.workers[0].call.sessionId=randomUUID();
  withFile.workers[0].verified={counts:{current:1},files:['/fixture/verified-'+randomUUID()+'.csv']};
  const detail=vi.spyOn(teams,'detail').mockReturnValueOnce(withFile);
  try{expect(await request(artifact,paired)).toMatchObject({status:200,value:42});}finally{detail.mockRestore();}
  access.revoke(device.session.id);
  expect((await request(base+'/'+id,paired)).status).toBe(401);
 }finally{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));await teams.close();await closeTestApp(app);store.close();rmSync(root,{recursive:true,force:true});}
});

it('negotiates voice through the mobile HTTP listener with pairing and CSRF',async()=>{
 const root=mkdtempSync(join(tmpdir(),'voice-public-'));secureDirectory(root);const store=new Store(join(root,'state.sqlite'));
 const access=new PublicAccess({dataDir:root,origin:'https://fixture.invalid'});
 const callId=randomUUID(),id=randomUUID(),voice={start:vi.fn(async()=>({callId,sdp:'v=0 answer'})),touch:vi.fn(()=>({callId})),stop:vi.fn(async()=>({callId}))};
 const app=createApp({store,codexControls:{voice,list:vi.fn(),answer:vi.fn(),queue:vi.fn(),actOnQueue:vi.fn()},publicAccess:access,adapter:new CodexAdapter({codexHome:root}),projectRoot:root,dataDir:root,credentialConfigured:false,token:'fixture',runtime:{send:vi.fn(),stop:vi.fn(),close:vi.fn()}});
 const server=createPublicServer(app);await new Promise<void>(ok=>server.listen(0,'127.0.0.1',ok));
 try{
  const path='/api/apps/codex/sessions/'+id+'/voice/',url='http://127.0.0.1:'+(server.address() as {port:number}).port+path;
  const pair=access.pair(access.createInvite().token,'voice phone');
  const headers={Host:'fixture.invalid',Origin:'https://fixture.invalid','Content-Type':'application/json'},paired={...headers,Cookie:'__Host-butler-public='+pair.token},authorized={...paired,'X-Butler-Token':pair.session.csrfToken};
  const offer=JSON.stringify({callId,sdp:'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n'}),lease=JSON.stringify({callId});
  expect((await request(url+'start',headers,offer)).status).toBe(401);
  expect((await request(url+'start',paired,offer)).status).toBe(403);
  expect(await request(url+'start',authorized,offer)).toMatchObject({status:200,value:{callId,sdp:'v=0 answer'}});
  for(const operation of ['keepalive','stop'])expect(await request(url+operation,authorized,lease)).toMatchObject({status:200,value:{callId}});
  expect(voice.start).toHaveBeenCalledTimes(1);expect(isAllowedPublicRequest('GET',path+'start')).toBe(false);expect(isAllowedPublicRequest('POST',path+'anything')).toBe(false);
  access.revoke(pair.session.id);expect((await request(url+'start',authorized,offer)).status).toBe(401);
 }finally{server.closeAllConnections();await new Promise<void>(ok=>server.close(()=>ok()));await closeTestApp(app);store.close();rmSync(root,{recursive:true,force:true});}
});
