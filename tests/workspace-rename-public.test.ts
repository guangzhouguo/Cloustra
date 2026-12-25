import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {request} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {CodexAdapter} from '../src/server/adapters/codex';
import {WorkspaceStore} from '../src/server/agent-workspace';
import {createApp} from '../src/server/app';
import {createPairedRoomPolicy} from '../src/server/paired-room-policy';
import {PublicAccess} from '../src/server/public-access';
import {isAllowedPublicRequest} from '../src/server/public-policy';
import {createPublicServer} from '../src/server/public-routes';
import {Store} from '../src/server/store';
import {matchRemoteCall} from '../src/shared/remote/registry';
import {closeTestApp} from './helpers/close-app';

const renamePath=(id:string)=>'/api/workspace/sessions/'+id+'/rename';
const body={title:'New title',expectedTitle:'Original'};

it('allows only the exact workspace rename POST and keeps the paired room boundary',()=>{
  const id=randomUUID(),path=renamePath(id),projectId=randomUUID(),outside=randomUUID();
  expect(matchRemoteCall('POST',path,body)?.operation).toBe('workspace.renameSession');
  expect(isAllowedPublicRequest('POST',path)).toBe(true);
  for(const method of ['GET','HEAD','PUT','DELETE'])expect(isAllowedPublicRequest(method,path)).toBe(false);
  for(const invalid of [renamePath('a'.repeat(36)),renamePath('-'.repeat(36)),renamePath('not-a-uuid'),
    path+'/',path+'/other',path.replace('/rename','/delete')])expect(isAllowedPublicRequest('POST',invalid)).toBe(false);
  const policy=createPairedRoomPolicy({roomIds:[projectId],sessions:[
    {id,projectId,nativeThreadId:null},{id:outside,projectId:randomUUID(),nativeThreadId:null},
  ]});
  const roomPath='/api/workspace/projects/'+projectId+'/rename',input={name:'Room',expectedName:'Before'};
  expect(isAllowedPublicRequest('POST',roomPath)).toBe(true);
  expect(isAllowedPublicRequest('POST',roomPath+'/other')).toBe(false);
  expect(isAllowedPublicRequest('GET',roomPath)).toBe(false);
  expect(matchRemoteCall('POST',roomPath,input)?.operation).toBe('workspace.renameProject');
  expect(()=>policy.authorize({method:'POST',path:roomPath,body:input})).toThrow();
  expect(policy.authorize({method:'POST',path,body}).operation).toBe('workspace.renameSession');
  expect(()=>policy.authorize({method:'POST',path:renamePath(outside),body})).toThrow();
});

it('requires pairing and CSRF for workspace rename and preserves the stored session on stale or revoked writes',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'workspace-rename-public-')),origin='https://fixture.invalid';
  const store=new Store(join(dir,'state.sqlite')),workspace=new WorkspaceStore(join(dir,'workspace.sqlite'));
  const access=new PublicAccess({dataDir:dir,origin});
  const project=workspace.importProject('test','Room',[dir]);
  const row=workspace.createSessionDraft(randomUUID(),project.id,body.expectedTitle,dir);
  workspace.publishSession(row.id);
  const app=createApp({store,workspace,publicAccess:access,adapter:new CodexAdapter({codexHome:join(dir,'empty')}),
    projectRoot:dir,dataDir:dir,credentialConfigured:false,token:'fixture',
    runtime:{send:async()=>{throw Error('Unexpected send');},stop:async()=>{},close:async()=>{}}});
  const server=createPublicServer(app);
  try{
    await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
    const port=(server.address() as {port:number}).port;
    const pair=access.pair(access.createInvite().token,'Test client');
    const post=(paired:boolean,csrf:boolean,title=body.title,room=false)=>new Promise<number>((resolve,reject)=>{
      const req=request({hostname:'127.0.0.1',port,path:room?'/api/workspace/projects/'+project.id+'/rename':renamePath(row.id),method:'POST',headers:{
        Host:'fixture.invalid',Origin:origin,'Content-Type':'application/json',
        ...(paired?{Cookie:'__Host-butler-public='+pair.token}:{}),
        ...(csrf?{'X-Butler-Token':pair.session.csrfToken}:{}),
      }},res=>{res.resume();res.on('end',()=>resolve(res.statusCode!));});
      req.on('error',reject);
      req.end(JSON.stringify(room?{name:title,expectedName:project.name}:{...body,title}));
    });
    expect(await post(false,false)).toBe(401);
    expect(await post(true,false)).toBe(403);
    expect(workspace.getSession(row.id)?.title).toBe(body.expectedTitle);
    expect(await post(true,true)).toBe(200);
    expect(await post(true,true)).toBe(200);
    expect(await post(true,true,'Stale')).toBe(409);
    const rename=(name:string,csrf=true)=>post(true,csrf,name,true);
    expect(await rename('New room',false)).toBe(403);
    for(const invalid of ['  ','abc\nxyz','x'.repeat(201)])expect(await rename(invalid)).toBe(400);
    expect(await rename(' New room ')).toBe(200);
    expect(await rename('New room')).toBe(200);
    expect(await rename('Stale')).toBe(409);
    access.revoke(pair.session.id);
    expect(await rename('Revoked')).toBe(401);
    expect(workspace.getProject(project.id)).toEqual({...project,name:'New room'});
    expect(await post(true,true,'Revoked')).toBe(401);
    expect(workspace.getSession(row.id)).toMatchObject({id:row.id,title:body.title});
  }finally{
    server.closeAllConnections();
    await new Promise<void>(resolve=>server.close(()=>resolve()));
    await app.locals.closeRoomCoordinator?.();
    await closeTestApp(app);
    workspace.close();store.close();rmSync(dir,{recursive:true,force:true});
  }
});
