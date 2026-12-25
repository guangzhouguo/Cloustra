import {it,expect,vi} from 'vitest';
import {createRemoteDispatcher} from '../src/server/remote/dispatcher.js';
import {createCodexServerHandlers} from '../src/server/remote/agent-workbench.js';
import {matchRemoteCall,validateRemoteCall} from '../src/shared/remote/registry.js';
import type {RemoteContext} from '../src/server/remote/types.js';
import type {CodexServerService} from '../src/server/agent-workbench/service.js';
const id='11111111-1111-4111-8111-111111111111';
it('validates settings against the selected collaboration session supply before saving',async()=>{
 const session={id,title:'Air Server',inferenceSource:'group-pool',messages:[]};
 let connected=false,available=true;
 const connect=vi.fn(async(source:unknown)=>{expect(source).toBe('owner-brain');connected=true;return {connected:available,error:'Mini 暂不可用'};});
 const settings=vi.fn(()=>{expect(connected).toBe(true);return session;});
 const execute=createRemoteDispatcher(createCodexServerHandlers({session:()=>session,sourceForSession:(sessionId:string)=>sessionId===id?'owner-brain':undefined,connect,settings} as unknown as CodexServerService));
 const call=matchRemoteCall('POST',`/api/codex-server/sessions/${id}/settings`,{model:'mini-model',effort:'high',permissionMode:'full-access'})!;
 const context:RemoteContext={accessMode:'local',csrfToken:'x',signal:new AbortController().signal,assertAuthorized(){}};
 expect((await execute(call,context)).status).toBe(200);
 expect(settings).toHaveBeenCalledWith(id,{model:'mini-model',effort:'high',permissionMode:'full-access'},expect.objectContaining({connected:true}));
 available=false;settings.mockClear();expect((await execute(call,context)).status).not.toBe(200);expect(settings).not.toHaveBeenCalled();
});
it('requires owner authorization for capability inventories on both registered transports',async()=>{
 const capabilities=vi.fn(async()=>({skills:{state:'unavailable'}})),execute=createRemoteDispatcher(createCodexServerHandlers({capabilities} as unknown as CodexServerService));
 const call=matchRemoteCall('GET',`/api/codex-server/sessions/${id}/capabilities`)!;
 const context:RemoteContext={accessMode:'local',csrfToken:'x',signal:new AbortController().signal,assertAuthorized(){throw Object.assign(Error('Unauthorized'),{status:403});}};
 expect(call.operation).toBe('codexServer.capabilities');expect((await execute(call,context)).status).toBe(403);expect(capabilities).not.toHaveBeenCalled();
 context.assertAuthorized=()=>{};expect((await execute(call,context)).status).toBe(200);expect(capabilities).toHaveBeenCalledWith(id);
});
it('registers server routes for both transports and enforces authorization before dispatch',async()=>{
 const send=vi.fn(()=>({id,projectId:null,title:'Fixture',cwd:'/fixture',nativeThreadId:null,state:'idle',turnId:null,model:'test',effort:'high',messages:[],pending:[],error:'',updatedAt:'2026-10-29T00:00:00Z'})),execute=createRemoteDispatcher(createCodexServerHandlers({sendRequest:send} as unknown as CodexServerService));
 const call=matchRemoteCall('POST',`/api/codex-server/sessions/${id}/messages`,{requestId:id,text:'hi',model:'test',effort:'high'})!;
 expect(call?.operation).toBe('codexServer.send');expect(()=>validateRemoteCall({...call,body:{...call.body as object,path:'/elsewhere'}})).toThrow();
 const context:RemoteContext={accessMode:'local',csrfToken:'x',signal:new AbortController().signal,assertAuthorized(){throw Object.assign(Error('Unauthorized'),{status:403});}};
 expect((await execute(call,context)).status).toBe(403);expect(send).not.toHaveBeenCalled();
 context.assertAuthorized=()=>{};expect((await execute(call,context)).status).toBe(200);expect(send).toHaveBeenCalledOnce();
});
