import {expect,it} from 'vitest';
import express from 'express';
import {createServer,request} from 'node:http';
import {mkdtemp,realpath,rm} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from '../src/server/app';
import {Store} from '../src/server/store';
import {PublicAccess} from '../src/server/public-access';
import {createPublicServer} from '../src/server/public-routes';
import {FriendsService} from '../src/server/friends/service';
import {friendRoutes} from '../src/server/friends/routes';
import {matchRemoteCall} from '../src/shared/remote/registry';
import type {CodexAdapter} from '../src/server/adapters/codex';

it('lets a paired phone invite, accept, message and manage friends without a phone agent',async()=>{
 const directory=await realpath(await mkdtemp(join(tmpdir(),'friends-mobile-'))),origin='https://phone.example';
 const store=new Store(join(directory,'state.sqlite')),access=new PublicAccess({dataDir:directory,origin});
 const app=createApp({store,publicAccess:access,adapter:{} as CodexAdapter,projectRoot:process.cwd(),dataDir:directory,token:'local-owner',credentialConfigured:false,runtime:{send:async()=>{throw Error('unused');},stop:async()=>{},close:async()=>{}}});
 const other=new FriendsService({directory:join(directory,'peer'),name:'另一台电脑',projectRoot:process.cwd()});
 const otherApp=express();otherApp.use('/friend-link',friendRoutes(other).peer);
 const local=createServer(app),remote=createPublicServer(app),peer=createServer(otherApp),servers=[local,remote,peer];
 for(const server of servers)await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 const base=(server:typeof local)=>'http://127.0.0.1:'+(server.address() as {port:number}).port;
 const send=(path:string,method='GET',headers:Record<string,string>={},body?:unknown)=>new Promise<{status:number;body:any}>((resolve,reject)=>{
  const req=request(base(remote)+path,{method,headers:{Host:'phone.example',Origin:origin,'Content-Type':'application/json',...headers}},res=>{const chunks:Buffer[]=[];res.on('data',chunk=>chunks.push(chunk));res.on('end',()=>resolve({status:res.statusCode!,body:JSON.parse(Buffer.concat(chunks).toString())}));res.on('error',reject);});req.on('error',reject);req.end(body===undefined?undefined:JSON.stringify(body));
 });
 try{
  const phone=access.pair(access.createInvite().token,'手机浏览器'),headers={Cookie:'__Host-butler-public='+phone.token,'X-Butler-Token':phone.session.csrfToken};
  const invitation=await send('/api/friends/invites','POST',headers,{baseUrl:origin});
  expect(invitation.status).toBe(200);expect(invitation.body.kind).toBe('contact-card');expect(JSON.parse(invitation.body.invite)).toMatchObject({v:1,baseUrl:origin});
  expect((await send('/api/friends')).status).toBe(401);
  for(const bad of ['', 'local-owner'])expect((await send('/api/friends/invites','POST',{...headers,'X-Butler-Token':bad},{baseUrl:origin})).status).toBe(403);
  expect((await send('/api/friends/invites','POST',{...headers,Origin:'https://other.example'},{baseUrl:origin})).status).toBe(403);
  const connected=await send('/api/friends/connect','POST',headers,{invite:other.invite(base(peer)),baseUrl:base(local)});
  expect(connected.status).toBe(200);expect(connected.body.friends[0].name).toBe('另一台电脑');
  const peerId=other.self.id;
  const message={id:randomUUID(),text:'从手机发出的消息'};
  expect((await send('/api/friends/'+peerId+'/messages','POST',headers,message)).status).toBe(200);
  expect(other.view().messages[0].text).toBe(message.text);
  const granted=await send('/api/friends/'+peerId+'/grant','POST',headers,{root:directory,files:true,commands:false});
  expect(granted.status).toBe(200);expect(granted.body.friends[0].grant).toEqual({root:directory,files:true,commands:false});
  const view=await send('/api/friends','GET',headers);expect(view.status).toBe(200);expect(view.body.messages[0].text).toBe(message.text);
  expect(JSON.stringify(view.body)).not.toContain(JSON.parse(invitation.body.invite).token);
  const call=matchRemoteCall('GET','/api/friends');expect(call).not.toBeNull();
  const context={accessMode:'public' as const,csrfToken:phone.session.csrfToken,signal:new AbortController().signal,assertAuthorized(){if(!access.isSessionValid(phone.session.id))throw Object.assign(Error('revoked'),{status:403});}};
  expect(await app.locals.executeRemote(call,context)).toEqual({kind:'json',status:200,body:view.body});
  const directInvite=matchRemoteCall('POST','/api/friends/invites',{baseUrl:origin});expect(directInvite).not.toBeNull();
  const result=await app.locals.executeRemote(directInvite,context);expect(result.status).toBe(200);expect(JSON.parse(result.body.invite).baseUrl).toBe(origin);
  access.revoke(phone.session.id);
  expect((await send('/api/friends','GET',headers)).status).toBe(401);
  expect((await send('/api/friends/invites','POST',headers,{baseUrl:origin})).status).toBe(401);
  expect((await app.locals.executeRemote(call,context)).status).toBe(403);
 }finally{
  for(const server of servers){server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));}
  await other.close();await app.locals.closeFriends?.();await app.locals.closeSponsoredAgents?.();app.locals.closeMspaceShares?.();app.locals.closeUploadTransfers?.();await app.locals.directManager?.close();app.locals.remoteReceipts?.close();store.close();await rm(directory,{recursive:true,force:true,maxRetries:3,retryDelay:100});
 }
});
