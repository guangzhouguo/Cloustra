import {it,expect} from 'vitest';
import {createServer,request} from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from '../src/server/app';
import {Store} from '../src/server/store';
import {PublicAccess} from '../src/server/public-access';
import {createPublicServer} from '../src/server/public-routes';
import type {CodexAdapter} from '../src/server/adapters/codex';
it('keeps owner mutations behind CSRF and allows only scoped friend credentials through the public listener',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'friends-app-')),store=new Store(join(directory,'state.sqlite')),origin='https://friend.example';
 const app=createApp({store,adapter:{} as CodexAdapter,projectRoot:process.cwd(),dataDir:directory,token:'owner-token',credentialConfigured:false,publicAccess:new PublicAccess({dataDir:directory,origin}),runtime:{send:async()=>{throw Error('unused');},stop:async()=>{},close:async()=>{}}});
 const local=createServer(app),remote=createPublicServer(app);for(const server of [local,remote])await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 const base='http://127.0.0.1:'+(local.address() as {port:number}).port,publicBase='http://127.0.0.1:'+(remote.address() as {port:number}).port;
 const post=(url:string,body:unknown,headers:Record<string,string>={})=>new Promise<Response>((resolve,reject)=>{const req=request(url,{method:'POST',headers:{'Content-Type':'application/json',...headers}},res=>{const chunks:Buffer[]=[];res.on('data',chunk=>chunks.push(chunk));res.on('end',()=>resolve(new Response(Buffer.concat(chunks),{status:res.statusCode})));res.on('error',reject);});req.on('error',reject);req.end(JSON.stringify(body));});
 try{
  expect((await post(base+'/api/friends/invites',{baseUrl:origin})).status).toBe(403);
  const response=await post(base+'/api/friends/invites',{baseUrl:origin},{'X-Butler-Token':'owner-token'});expect(response.status).toBe(200);const invitation=JSON.parse((await response.json()).invite);
  const headers={Host:'friend.example',Origin:origin,'X-Butler-Friend-Key':invitation.token},body={inviteId:invitation.id,peer:{id:randomUUID(),name:'Peer',baseUrl:'https://peer.example',key:'a'.repeat(64)}};
  expect((await post(publicBase+'/friend-link/accept',body,{...headers,'X-Butler-Friend-Key':'invalid'})).status).toBe(403);
  const accepted=await post(publicBase+'/friend-link/accept',body,headers);expect(accepted.status,await accepted.clone().text()).toBe(200);const identity=await accepted.json();
  const peerHeaders={...headers,'X-Butler-Friend-Key':identity.key};expect((await post(publicBase+'/friend-link/rpc/message',{id:randomUUID(),text:'public peer message'},peerHeaders)).status).toBe(200);
  expect((await post(publicBase+'/api/friends/invites',{baseUrl:origin},peerHeaders)).status).toBe(401);
  expect((await post(base+'/api/friends/invites',{baseUrl:origin},{'X-Butler-Friend-Key':identity.key})).status).toBe(403);
  const view=await(await fetch(base+'/api/friends')).json();expect(view.messages[0].text).toBe('public peer message');expect(JSON.stringify(view)).not.toContain(identity.key);
 }finally{
  for(const server of [local,remote]){server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));}
  await app.locals.closeFriends?.();await app.locals.closeSponsoredAgents?.();app.locals.closeMspaceShares?.();app.locals.closeUploadTransfers?.();store.close();await rm(directory,{recursive:true,force:true});
 }
});
