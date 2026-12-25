import {sessionAgents,isManagedSessionAgent,type AppWorkspaceSession,type ManagedSessionAgent} from '../shared/agent-workspace';
import {managedSessionContracts} from '../shared/remote/workspace';
import type {AgentConnection,ManagedLinkOptions} from '../shared/agent-connection';
import {dispatchCodexMessage,type CodexSubmission} from './codex-sync';
import {dispatchCloudSessionMessage} from './cloud-session';
import {useCloudInbox} from './session-delivery-policy';
import {sessionMessageSocketReady} from './session-message-socket';
import {apiGet,apiPost} from './api';

// The wire protocol, request ownership, retry and receipt checks are shared.
// App-owned sessions are always routed to their host. Only legacy native
// conversations can be claimed by the existing cloud inbox.
type SessionSendContext={
  model?:string;
  post:Parameters<typeof dispatchCloudSessionMessage>[1];
  route:Parameters<typeof useCloudInbox>[0];
};
function dispatchSessionMessage(message:CodexSubmission,context:SessionSendContext){
  return !message.agent&&useCloudInbox({...context.route,liveSubmitReady:!context.route.manualDirect&&sessionMessageSocketReady()})
    ?dispatchCloudSessionMessage(message,context.post):dispatchCodexMessage(message);
}
export const nativeCodex={provider:'codex',...sessionAgents.codex,send:dispatchSessionMessage} as const;
export type {ManagedLinkOptions} from '../shared/agent-connection';
export interface ManagedSessionDriver {
  transport:'workspace';
  provider:ManagedSessionAgent;
  options:(id:string,signal:AbortSignal)=>Promise<ManagedLinkOptions>;
  binding:(source:string)=>Partial<Record<string,string>>;
  name:string;
  status:(refresh:boolean)=>Promise<AgentConnection>;
  desktop?:{
    openSession:(sessionId:string)=>Promise<void>;
  };
  send:typeof dispatchSessionMessage;
  stop?:(id:string)=>Promise<unknown>;
}
export const managedDrivers=managedSessionContracts.map(({provider,routes}):ManagedSessionDriver=>{
 const {bindingField,openPath,...agent}=sessionAgents[provider];
 const path=(route:{path:string},id:string)=>route.path.replace(':id',encodeURIComponent(id));
 return {
  provider,...agent,
  options:(id,signal)=>apiGet(path(routes.options,id),signal),
  binding:source=>source?{[bindingField]:source}:{},
  status:refresh=>refresh?apiPost(routes.nativeConnect.path,{},30000):apiGet(routes.nativeStatus.path),
  desktop:openPath?{
    openSession:async sessionId=>{
      const result=await apiPost<{opened?:boolean;exactSession?:boolean}>(openPath,{sessionId});
      if(result?.opened!==true||result.exactSession!==true)throw Error('无法连接此文件夹对应的 ZCode 会话。');
    },
  }:undefined,
  send:(message,context)=>dispatchSessionMessage({...message,agent:provider,model:context.model},context),
  stop:id=>apiPost(path(routes.stop,id),{})
 };
});
const providers=new Map(managedDrivers.map(driver=>[driver.provider,driver]));
export function sessionDriver(session?:AppWorkspaceSession|null){
 return session&&isManagedSessionAgent(session.agent)?providers.get(session.agent)!:nativeCodex;
}
