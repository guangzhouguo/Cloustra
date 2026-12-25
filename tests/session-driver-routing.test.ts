import {expect,it,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {managedDrivers,sessionDriver} from '../src/client/session-drivers';
import {WorkspaceStore} from '../src/server/agent-workspace';
import {AppWorkspaceService} from '../src/server/app-workspace-service';
import {createAgentWorkspaceHandlers} from '../src/server/agent-workspace-routes';
import {createRemoteDispatcher} from '../src/server/remote/dispatcher';
import {json} from '../src/server/remote/types';
import {matchRemoteCall} from '../src/shared/remote/registry';

const api=vi.hoisted(()=>({apiGet:vi.fn(),apiPost:vi.fn()}));
vi.mock('../src/client/api',()=>api);

it('routes the shared client through workspace contracts without handing a workspace ID to Codex',async()=>{
 const root=mkdtempSync(join(tmpdir(),'session-driver-'));
 const store=new WorkspaceStore(join(root,'workspace.sqlite'));
 try{
  const read=vi.fn(async()=>{throw Error('native read')});
  const service=new AppWorkspaceService({store,read});
  const project=await service.createProject({requestId:randomUUID(),name:'Room',path:root,createDirectory:false});
  const source='sess_'+randomUUID();
  const {id}=store.createSessionDraft(randomUUID(),project.id,'Chat',project.roots[0],undefined,undefined,{sessionId:source});
  store.publishSession(id);
  const sendMessage=vi.fn(),stop=vi.fn(),connection=vi.fn(async()=>({state:'ready' as const,models:[]}));
  const linkOptions=vi.fn(()=>({available:true,sessions:[{id:source,title:'Chat'}]}));
  service.registerManaged('zcode',{read:vi.fn(),history:vi.fn(),sendMessage,stop,connection,linkOptions});
  const requestId=randomUUID(),attachmentIds=[randomUUID()];
  const receipt={id:randomUUID(),requestId,threadId:id,text:'test',attachmentIds,status:'accepted',turnId:null,error:null,
   createdAt:'2026-01-01T00:00:00Z',updatedAt:'2026-01-01T00:00:00Z'};
  const execute=createRemoteDispatcher({
   ...createAgentWorkspaceHandlers({service,workspace:store,read}),
   'codex.send':async({params,body})=>{
    expect(params.id).toBe(id);
    expect(body).toEqual({requestId,text:'test',attachmentIds,agent:'zcode',model:'a'});
    return json(receipt,202);
   }
  });
  const context={accessMode:'local' as const,csrfToken:'fixture',signal:new AbortController().signal,assertAuthorized(){}};
  const operations:string[]=[];
  const submit=async(method:string,path:string,body?:unknown)=>{
   const call=matchRemoteCall(method,path,body)!;
   operations.push(call.operation);
   const result=await execute(call,context);
   if(result.kind!=='json'||result.status>=300)throw Error('unexpected outcome for '+path);
   return result.body;
  };
  api.apiGet.mockImplementation(path=>submit('GET',path));
  api.apiPost.mockImplementation((path,body)=>submit('POST',path,body));
  const driver=sessionDriver(store.displaySession(id));
  if(driver.transport!=='workspace')throw Error('Wrong driver');
  expect(managedDrivers).toContain(driver);
  expect((await driver.options(project.id,context.signal)).available).toBe(true);
  expect(linkOptions).toHaveBeenCalledWith(project.id);
  expect(driver.binding(source)).toEqual({zcodeSessionId:source});
  await driver.status(false);await driver.status(true);
  expect(connection.mock.calls).toEqual([[false],[true]]);
  const post=vi.fn(),route={appOwned:true,owner:'cloud',manualDirect:false,cloudEnabled:true,knownThread:true,hasAttachments:true};
  const input={threadId:id,requestId,text:'test',attachmentIds,revision:0};
  await expect(driver.send(input,{model:'a',post,route})).resolves.toEqual(receipt);
  expect(sendMessage).not.toHaveBeenCalled();
  api.apiPost.mockResolvedValueOnce({...receipt,threadId:randomUUID()});
  await expect(driver.send(input,{model:'a',post,route})).rejects.toThrow();
  await driver.stop!(id);
  expect(stop).toHaveBeenCalledWith(id);
  expect(operations).toEqual(['workspace.zcodeOptions','workspace.zcodeNativeStatus','workspace.zcodeNativeConnect','codex.send','workspace.zcodeStop']);
  expect(read).not.toHaveBeenCalled();expect(post).not.toHaveBeenCalled();
 }finally{store.close();rmSync(root,{recursive:true,force:true});}
});
