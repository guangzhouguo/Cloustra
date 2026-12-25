import {expect,it,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {CodexDrafts,dispatchCodexMessage,isCodexRetry} from '../src/client/codex-sync';
import {matchRemoteCall} from '../src/shared/remote/registry';
import {directOperationSchema} from '../src/shared/direct-protocol';
import {sessionSubmitSchema} from '../src/shared/session-message-socket';
import {createCodexHandlers} from '../src/server/remote/codex';
import {createRemoteDispatcher} from '../src/server/remote/dispatcher';
import {WorkspaceStore} from '../src/server/agent-workspace';
import {AppWorkspaceService} from '../src/server/app-workspace-service';
import type {CodexDelivery} from '../src/shared/codex-sync';

const zcodeSettings={access:'read-only' as const,model:'provider/model',reasoningLevel:'high'};
const target={agent:'zcode' as const,zcodeSettings};
const text='Test',threadId=randomUUID(),requestId=randomUUID();
const path='/api/apps/codex/sessions/'+threadId+'/messages';

it('accepts only scoped ZCode options on HTTP, socket and direct messages',()=>{
 const valid={requestId,text,...target};
 const submit=(request:unknown)=>sessionSubmitSchema.safeParse({type:'session.submit',id:randomUUID(),threadId,csrfToken:'fixture',request});
 const direct=(request:unknown)=>directOperationSchema.safeParse({type:'send',sessionId:threadId,request});
 expect(matchRemoteCall('POST',path,valid)?.body).toEqual(valid);
 expect(submit(valid).data?.request).toEqual(valid);
 expect(direct(valid).data).toMatchObject({request:valid});
 for(const access of ['plan','ask','autonomous','full']){
  const selection={...valid,zcodeSettings:{...zcodeSettings,access}};
  expect(matchRemoteCall('POST',path,selection)?.body).toEqual(selection);
  expect(submit(selection).data?.request).toEqual(selection);
  expect(direct(selection).data).toMatchObject({request:selection});
 }
 for(const patch of [{agent:undefined},{agent:'antigravity'},{model:'old'},
   ...[{reasoningLevel:'high'},{access:'full-access'},{access:'yolo'},{permissionMode:'workspace'},
     {model:'x\nbad'},{model:'x'.repeat(513)},{model:'ok',reasoningLevel:'invalid value'}].map(zcodeSettings=>({zcodeSettings}))]){
  const body={...valid,...patch};
  expect(matchRemoteCall('POST',path,body)).toBeNull();
  expect(submit(body).success).toBe(false);
  expect(direct(body).success).toBe(false);
 }
 const legacy=(agent:string)=>matchRemoteCall('POST','/api/workspace/sessions/'+threadId+'/'+agent+'/messages',{requestId,text,zcodeSettings});
 expect(legacy('zcode')?.body).toMatchObject({zcodeSettings});
 expect(legacy('antigravity')).toBeNull();
});

it('retains the original settings until the host explicitly rejects a draft',async()=>{
 const drafts=new CodexDrafts();
 drafts.edit(threadId,text);
 const options={...zcodeSettings};
 const send=(id:string,settings:typeof target.zcodeSettings)=>drafts.prepare(threadId,id,async()=>undefined,undefined,{agent:'zcode',zcodeSettings:settings});
 const first=await send(requestId,options);
 options.reasoningLevel='low';
 expect(first).toMatchObject(target);
 drafts.fail(first,'offline',true);
 const retry=await send(randomUUID(),options);
 expect(retry).toBe(first);
 drafts.fail(retry,'rejected');
 expect(isCodexRetry(drafts.get(threadId),target)).toBe(true);
 for(const patch of [{model:'other'},{reasoningLevel:'low'},{access:'default' as const}])
  expect(isCodexRetry(drafts.get(threadId),{agent:'zcode',zcodeSettings:{...zcodeSettings,...patch}})).toBe(false);
 expect(isCodexRetry(drafts.get(threadId),{agent:'zcode'})).toBe(false);
 const next=randomUUID();
 expect(await send(next,options)).toMatchObject({requestId:next,zcodeSettings:options});
});

it('delivers the exact selection through the shared host and rejects mismatched acknowledgements',async()=>{
 const root=mkdtempSync(join(tmpdir(),'zcode-settings-'));
 const workspace=new WorkspaceStore(join(root,'workspace.sqlite'));
 const service=new AppWorkspaceService({store:workspace,read:vi.fn()});
 try{
  const project=workspace.importProject('test','Test',['/test'],'test');
  const {id}=workspace.createSessionDraft(randomUUID(),project.id,'Test','/test',undefined,undefined,{sessionId:'sess_'+randomUUID(),agent:'zcode'});
  workspace.publishSession(id);
  const sendMessage=vi.fn(),native=vi.fn();
  service.registerManaged('zcode',{read:vi.fn(),history:vi.fn(),sendMessage});
  const publicAccess={accountIdentity:(id?:string)=>id==='owner'?{accountId:'user',sessionId:'session'}:null};
  const execute=createRemoteDispatcher(createCodexHandlers({workspace,publicAccess,codexSync:{send:native}} as never,{} as never,{} as never,vi.fn(),vi.fn(),service));
  const context={accessMode:'public' as const,csrfToken:'fixture',signal:new AbortController().signal,assertAuthorized(){}};
  const mode={access:'full'};
  const attempt={text,agent:'zcode',requestId:randomUUID(),zcodeSettings:mode};
  const post=matchRemoteCall('POST','/api/apps/codex/sessions/'+id+'/messages',attempt)!;
  const legacy=matchRemoteCall('POST','/api/workspace/sessions/'+id+'/zcode/messages',{text,requestId:attempt.requestId,zcodeSettings:mode})!;
  const create=matchRemoteCall('POST','/api/workspace/sessions',{projectId:project.id,requestId:randomUUID(),agent:'zcode',title:'Example',...mode})!;
  for(const call of [post,legacy,create]){
   expect((await execute(call,context)).status).toBe(403);
   expect((await execute(call,{...context,publicSessionId:'expired'})).status).toBe(403);
  }
  expect(sendMessage).not.toHaveBeenCalled();
  expect((await execute(post,{...context,publicSessionId:'owner'})).status).toBe(202);
  expect(sendMessage).toHaveBeenCalledWith(id,expect.objectContaining({zcodeSettings:mode}),expect.any(Function),undefined);
  const input={requestId,text,threadId:id,revision:0,...target};
  const receipt=await dispatchCodexMessage(input,async(url,body)=>{
   const response=await execute(matchRemoteCall('POST',url,body)!,context);
   expect(response.status).toBe(202);
   if(response.kind!=='json')throw Error('Unexpected response');
   return response.body as CodexDelivery;
  });
  expect(receipt).toMatchObject({requestId,text,zcodeSettings});
  expect(sendMessage).toHaveBeenCalledWith(id,expect.objectContaining({requestId,text,zcodeSettings}),expect.any(Function),undefined);
  expect(native).not.toHaveBeenCalled();
  await expect(dispatchCodexMessage(input,async()=>({...receipt,zcodeSettings:{...zcodeSettings,access:'default'}}))).rejects.toThrow();
 }finally{service.closeDeliveries();workspace.close();rmSync(root,{recursive:true,force:true});}
});
