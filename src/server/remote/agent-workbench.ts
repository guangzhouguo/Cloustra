import {basename} from 'node:path';
import type {CodexTeamService} from '../codex-team/service.js';
import {teamActionSchema} from '../../shared/codex-team.js';
import {SessionImages} from '../session-images.js';
import type {ServerSession} from '../../shared/agent-workbench.js';
import {type RemoteHandlers,json} from './types.js';
import type {CodexServerService} from '../agent-workbench/service.js';
import {serverCreateSchema,serverSendSchema,serverAnswerSchema,serverSettingsSchema} from '../../shared/agent-workbench.js';
export function createCodexServerHandlers(service?:CodexServerService,images=new SessionImages(),onHumanInput?:(id:string,requestId:string)=>void,teams?:CodexTeamService):RemoteHandlers {
 const get=()=>{if(!service)throw Object.assign(Error('此主机尚未启用 Codex Server 界面。'),{status:503});return service;};
 const team=()=>{if(!teams)throw Object.assign(Error('当前主机尚未启用 Codex 分层协作。'),{status:503});return teams;};
 const project=async(session:ServerSession)=>{
  const {items}=await images.project({session:{id:session.id,provider:'codex'},items:session.messages.map(m=>({...m,kind:'message',timestamp:null}))},'codex');
  return {...session,messages:session.messages.map(({imageSources,...m},i)=>({...m,...items[i].images?{images:items[i].images}:{}}))};
 };
 return Object.fromEntries(Object.entries<RemoteHandlers[string]>({
  'codexTeam.list':async()=>json({...await team().directory(),projects:get().directory().projects}),
  'codexTeam.detail':async call=>json(team().detail(call.params.id)),
  'codexTeam.artifact':async call=>{
    const worker=team().detail(call.params.id).workers.find(w=>w.id===call.params.task);
    const path=worker?.verified?.files.find(f=>f.endsWith('.'+call.params.format));
    if(!path||!worker?.call.sessionId||worker.call.state!=='done')throw Object.assign(Error('此步骤没有已验证的产物。'),{status:404});
    return {kind:'file' as const,status:200,file:await get().collectionArtifact(worker.call.sessionId,basename(path))};
  },
  'codexTeam.create':async call=>json(team().create(call.body),201),
  'codexTeam.action':async call=>json(await team().action(call.params.id,teamActionSchema.parse(call.body))),
  'codexServer.account':async()=>json(await get().account()),
  'codexServer.directory':async()=>json(get().directory()),
  'codexServer.connect':async call=>{const id=(call.body as {sessionId?:string})?.sessionId;return json(await get().connect(id?get().sourceForSession(id):undefined));},
  'codexServer.history':async call=>json(await project(get().history(call.params.id,call.query.before as string,Number(call.query.limit??150)))),
  'codexServer.create':async call=>json(await project(get().create(serverCreateSchema.parse(call.body)))),
  'codexServer.session':async call=>json(await project(get().session(call.params.id))),
  'codexServer.capabilities':async call=>json(await get().capabilities(call.params.id)),
  'codexServer.sync':async call=>json(await project(await get().sync(call.params.id))),
  'codexServer.settings':async(call,context)=>{
   const input=serverSettingsSchema.parse(call.body),service=get();
   const catalog=await service.connect(service.sourceForSession(call.params.id));
   context.assertAuthorized();context.signal.throwIfAborted();
   if(!catalog.connected)throw Object.assign(Error(catalog.error||'模型目录暂不可用，请刷新后重试。'),{status:503});
   return json(await project(service.settings(call.params.id,input,catalog)));
  },
  'codexServer.send':async(call,context)=>{
   const input=serverSendSchema.parse(call.body);
   const service=get(),alreadyReceived=onHumanInput&&service.deliveries(call.params.id,[input.requestId]).length>0;
   const result=await service.sendRequest(call.params.id,input,async()=>{context.assertAuthorized();context.signal.throwIfAborted();});
   if(!alreadyReceived)onHumanInput?.(result.id,input.requestId);
   return json(await project(result));
  },
  'codexServer.stop':async call=>json(await project(await get().stop(call.params.id,(call.body as {expectedTurnId?:string}).expectedTurnId))),
  'codexServer.answer':async call=>json(await project(get().answer(call.params.id,serverAnswerSchema.parse(call.body)))),
 }).map(([key,handler])=>[key,async(call,context)=>{context.assertAuthorized();const result=await handler(call,context);context.assertAuthorized();return result;}]));
}
