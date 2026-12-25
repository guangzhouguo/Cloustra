import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it,vi} from 'vitest';
import {WorkspaceStore} from '../src/server/agent-workspace';
import {AppWorkspaceService} from '../src/server/app-workspace-service';
import type {DesktopRuntime} from '../src/server/desktop-runtime';

it.each(['plan','ask','autonomous','full'] as const)('requires native support and an explicit request for ZCode %s',async access=>{
 const cwd=mkdtempSync(join(tmpdir(),'zcode-access-')),store=new WorkspaceStore(join(cwd,'workspace.sqlite'));
 const room=store.importProject('fixture','Office',[cwd]);
 const send=vi.fn<DesktopRuntime['send']>(async sessionId=>({sessionId,finished:Promise.resolve(true)}));
 let modes=false;
 const zcode:DesktopRuntime={
  available:()=>true,desktop:true,writable:()=>true,list:()=>[],send,create:async()=>{},
  connection:async()=>({state:'ready',desktop:'resume',canCreate:true,models:[],zcodeModes:modes}),
  history:()=>({items:[],totalItems:0,coverage:'visible',coverageNote:''}),
 };
 const service=new AppWorkspaceService({store,zcode,roomDataDir:cwd,read:async()=>{throw Error('Unexpected Codex fallback');}});
 try{
  const request={requestId:randomUUID(),projectId:room.id,title:'Chat',agent:'zcode',access};
  await expect(service.createSession(request)).rejects.toMatchObject({code:'SETTINGS'});
  modes=true;
  const {session}=await service.createSession(request);
  const submit=(choice?:typeof access)=>service.sendManaged('zcode',session.id,{
   requestId:randomUUID(),text:'Hello',...(choice?{zcodeSettings:{access:choice}}:{})
  });
  const elevated=access==='autonomous'||access==='full';
  expect((await service.read(session.id)).zcodeAccess).toBe(access);
  await expect(submit()).rejects.toMatchObject({status:409});
  expect(send).not.toHaveBeenCalled();
  await submit(access);
  expect((await service.read(session.id)).zcodeAccess).toBe(elevated?undefined:access);
  await submit();
  await submit(access);
  expect(send.mock.calls.map(call=>call[4]?.zcodeSettings?.access)).toEqual([access,undefined,access]);
 }finally{service.closeDeliveries();store.close();rmSync(cwd,{recursive:true,force:true});}
});
