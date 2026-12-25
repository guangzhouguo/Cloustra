import {publicSessionProvider} from '../public-policy.js';
import type {AppWorkspaceService} from '../app-workspace-service.js';
import type {CodexPendingCounts} from '../codex-pending-counts.js';
import {createHash} from 'node:crypto';
import {collectionPage,boundedLegacy} from './collection.js';
import {sidebarPage} from './sidebar-page.js';
import type {CodexBridgeStatus} from '../../shared/codex-sync.js';
import type {AppOptions} from '../app.js';
import type {SessionImages} from '../session-images.js';
import type {SessionSync} from '../session-sync.js';
import type {CodexControlsPort} from '../codex-control-routes.js';
import type {CodexSettingsPort} from '../codex-settings.js';
import type {CodexAccountPort} from '../codex-account.js';
import type {CodexWorkspaceService} from '../codex-workspace.js';
import {CODEX_QUESTION_IGNORE_CAPABILITY,type CodexInteractionView} from '../../shared/codex-interactions.js';
import {answerSchema,dismissSchema,voiceCallSchema,voiceOfferSchema,actionSchema,updateSchema,consumeSchema,projectSchema,sessionSchema,forkSchema,renameSchema,deleteSchema,autoApprovalSchema,directSidebarQuerySchema,directHistoryQuerySchema,directSyncQuerySchema,directDeliveriesQuerySchema,directSendSchema} from '../../shared/remote/codex.js';
import {checkZCodeMode,createAgentWorkspaceHandlers} from '../agent-workspace-routes.js';
import {readActivationStatus} from '../codex-activation-status.js';
import {presentSessionItems,readBoundedSessionPresentation} from '../session-presentation.js';
import {redactError} from '../security.js';
import {json,type RemoteHandlers} from './types.js';
function port<T>(value:T|undefined,message:string):T {if(!value)throw Object.assign(Error(message),{status:503});return value;}
/** Already-open older clients strictly reject unknown history states. Keep
 * ignored records safe and nonactionable until the reader explicitly opts in. */
function legacyInteractionView(view:CodexInteractionView):CodexInteractionView {
  const project=(value:CodexInteractionView['items'][number])=>{
    const {canIgnore:_capability,...item}=value;
    return item.state==='ignored'?{...item,state:'unavailable' as const,detail:'此项已在云舱中忽略；请使用支持忽略管理的新版界面恢复待处理。'+(item.detail?'\n'+item.detail:'')}:item;
  };
  return {...view,items:view.items.map(project),...(view.retainedQuestions?{retainedQuestions:view.retainedQuestions.map(project)}:{}),...(view.questionHistory?{questionHistory:view.questionHistory.map(project)}:{})};
}
export function createCodexControlHandlers(controls?:CodexControlsPort):RemoteHandlers {
 const voice=()=>port(ready().voice,'此主机尚未支持 Codex 实时语音。');
 const ready=()=>port(controls,'Codex 交互连接尚未就绪，请刷新。');
 return {
  'codex.interactions':async({params,query})=>{const view=await ready().list(params.id,query.source as import('../../shared/codex-interactions.js').CodexInteractionSource|undefined);return json(query.capabilities===CODEX_QUESTION_IGNORE_CAPABILITY?view:legacyInteractionView(view));},
  'codex.interactionSubmission':async({params,query})=>{const service=ready();return json(service.submission?await service.submission(params.id,params.clientRequestId,query.questionId):{threadId:params.id,clientRequestId:params.clientRequestId,questionId:query.questionId,status:'unknown'});},
  'codex.answer':async({params,body})=>{
   try{return json(await ready().answer(params.id,answerSchema.parse(body)));}
   catch(error){
    // These domain errors reject an invalid/closed question or a known failed
    // delivery. Unknown native delivery is 503 and must retain its write fence.
    const status=(error as {status?:number})?.status;
    if(status===400||status===409)return json({error:redactError(error)},status);
    throw error;
   }
  },
  'codex.dismiss':async({params,body})=>{const service=ready();if(!service.dismiss)throw Object.assign(Error('此主机暂不支持忽略问题。'),{status:503});return json(await service.dismiss(params.id,dismissSchema.parse(body)));},
  'codex.autoApproval':async({params,body})=>{const service=ready();if(!service.setAutoApproval)return json({error:'此主机尚未支持自动同意。'},501);return json(await service.setAutoApproval(params.id,autoApprovalSchema.parse(body).enabled));},
  'codex.approvalActivity':async({params})=>{const service=ready();if(!service.approvalActivity)return json({error:'此主机尚未支持自动同意。'},501);return json(service.approvalActivity(params.id));},
  'codex.voiceStart':async({params,body},ctx)=>json(await voice().start(params.id,ctx.fileOwner??ctx.accessMode,voiceOfferSchema.parse(body),()=>{ctx.assertAuthorized();ctx.signal.throwIfAborted();})),
  'codex.voiceKeepAlive':async({params,body},ctx)=>json(voice().touch(params.id,ctx.fileOwner??ctx.accessMode,voiceCallSchema.parse(body).callId)),
  'codex.voiceStop':async({params,body},ctx)=>json(await voice().stop(params.id,ctx.fileOwner??ctx.accessMode,voiceCallSchema.parse(body).callId)),
  'codex.queue':async({params})=>json(await ready().queue(params.id)),
  'codex.queueAction':async({params,body})=>json(await ready().actOnQueue(params.id,actionSchema.parse(body))),
 };
}
export function createCodexSettingsHandlers(settings?:CodexSettingsPort):RemoteHandlers {
 const ready=()=>port(settings,'Codex 模型设置连接尚未就绪，请刷新。');
 return {'codex.settings':async({params})=>json(await ready().list(params.id)),'codex.updateSettings':async({params,body})=>json(await ready().update(params.id,updateSchema.parse(body)))};
}
export function createCodexAccountHandlers(service?:CodexAccountPort):RemoteHandlers {
 const ready=()=>port(service,'Codex 账户连接尚未就绪。');
 return {'codex.account':async()=>json(await ready().read()),'codex.consumeReset':async({body})=>{
  try{return json(await ready().consume(consumeSchema.parse(body)));}
  catch(error){
   const value=error as {code?:string;status?:number};if(value?.code!=='CODEX_RESET_NOT_SUBMITTED')throw error;
   return json({error:redactError(error),code:'CODEX_RESET_NOT_SUBMITTED'},typeof value.status==='number'&&value.status>=400&&value.status<600?value.status:503);
  }
 }};
}
export function createCodexWorkspaceHandlers(service?:CodexWorkspaceService):RemoteHandlers {
 const ready=()=>port(service,'创建功能尚未就绪。');
 return {
  'codex.forkSession':async({params,body})=>json(await ready().forkSession(params.id,forkSchema.parse(body))),
  'codex.renameSession':async({params,body})=>json(await ready().renameSession(params.id,renameSchema.parse(body))),
  'codex.deleteSession':async({params,body})=>json(await ready().deleteSession(params.id,deleteSchema.parse(body))),
  'codex.projects':async()=>json(await ready().projects()),'codex.createProject':async({body})=>json(await ready().createProject(projectSchema.parse(body))),'codex.createSession':async({body})=>json(await ready().createSession(sessionSchema.parse(body)))};
}
export function createCodexHandlers(options:AppOptions,sessionImages:SessionImages,sessionSync:SessionSync,bridgeStatus:()=>Promise<CodexBridgeStatus>,mirror:(write:()=>void|Promise<void>)=>void|Promise<void>,appWorkspace?:AppWorkspaceService,pendingCounts?:CodexPendingCounts,humanInput?:(id:string,requestId:string)=>void):RemoteHandlers {
 return {
  ...createAgentWorkspaceHandlers({publicAccess:options.publicAccess,service:appWorkspace,workspace:options.workspace,read:id=>options.adapter.read(id,1),onChange:()=>{options.directoryChanged?.();options.onChange?.();}}),
  ...createCodexControlHandlers(options.codexControls),...createCodexSettingsHandlers(options.codexSettings),...createCodexAccountHandlers(options.codexAccount),...createCodexWorkspaceHandlers(options.codexWorkspace),
  'codex.bridge':async()=>json(await bridgeStatus()),'codex.activation':async()=>json(await readActivationStatus(options.dataDir)),
  'codex.sidebar':async({query:raw})=>{
   const query=directSidebarQuerySchema.parse(raw);
   if(!options.codexSidebar)return json({error:'Codex 项目目录尚未连接。'},409);
   const original=await options.codexSidebar.read({search:query.search,archived:query.archived==='all'?'all':query.archived==='true'});
   const sidebar=pendingCounts?.sidebar(original)??original;
   mirror(()=>options.workspace?.refreshSidebar(original));
   if(query.pages!=='true'&&query.cursor)throw Object.assign(Error('会话分页需要 pages=true。'),{status:400});
   return json(query.pages==='true'?sidebarPage(sidebar,'sidebar:'+JSON.stringify([query.search??'',query.archived]),query.cursor):boundedLegacy(sidebar));
  },
  'codex.deliveries':async({params,query:raw},context)=>{
   const query=directDeliveriesQuerySchema.parse(raw);
   const provider=appWorkspace?.boundProvider(params.id);
   if(provider&&context.accessMode!=='local'&&!publicSessionProvider(provider))return json({error:'会话与所选 Agent 不匹配。'},403);
   const items=provider?appWorkspace!.managedDeliveries(params.id,query.requestIds):options.codexServer?.hasSession(params.id)?options.codexServer.deliveries(params.id,query.requestIds):options.codexSync?.list(params.id,query.requestIds)??[];
   if(query.pages==='true')return json(collectionPage('deliveries:'+params.id+':'+createHash('sha256').update(JSON.stringify(query.requestIds??[])).digest('hex'),items,query.cursor));
   if(query.cursor)throw Object.assign(Error('回执分页需要 pages=true。'),{status:400});
   if(Buffer.byteLength(JSON.stringify(items))>8*1024*1024-1024)throw Object.assign(Error('回执较多，请更新界面以分批核对；消息未重新发送。'),{status:413});return json(items);},
  'codex.sync':async({params,query:raw},context)=>{const query=directSyncQuerySchema.parse(raw);return json(await sessionSync.read(params.id,query.limit,query.cursor,context.textAppends,context.signal));},
  'codex.history':async({params,query})=>{
   const parsed=directHistoryQuerySchema.parse(query);
   // Reissue only a previously projected image, with the same visibility and fork boundaries as paging.
   if('imageId' in parsed){
    const {turnId,itemId,imageId}=parsed,threadId=params.id;
    const page=await options.adapter.readHistoryPage(threadId,{turnId,itemId,limit:1});
    const item=page.threadId===threadId?page.items.find(i=>i.id===itemId&&i.turnId===turnId):undefined;
    const source=item?.imageSources?.slice(0,16).find(i=>i.id===imageId);
    if(item&&source){
     const projected=await sessionImages.project({session:{id:threadId,provider:'codex'},items:[{...item,imageSources:[source]}]},'codex');
     const image=projected.items[0].images?.[0];
     if(image?.url)return json({threadId,image});
    }
    return json({error:'原图暂不可用。'},404);
   }
   return json(await readBoundedSessionPresentation(parsed.limit??100,async limit=>{
   const page=await options.adapter.readHistoryPage(params.id,{...parsed,limit});
   if(page.threadId!==params.id)throw Object.assign(Error('会话历史来源不匹配。'),{status:503});
   await mirror(async()=>{if(options.workspace?.hasNativeSession(page.threadId))await options.workspace.capturePageAsync(page);});
   const projected=await sessionImages.project({session:{id:params.id,provider:'codex'},items:page.items},'codex');
   return {...page,items:presentSessionItems(projected.items)};
   }));
  },
  'codex.stopReceipt':async({params})=>{
   const receipt=options.codexSync?.stopReceipt?.(params.id,params.requestId);
   return receipt?json(receipt):json({error:'此会话尚无这条停止记录。'},404);
  },
  'codex.stopTurn':async({params,body},context)=>{
   const transport=options.codexSync;
   if(!transport?.submitStop||!transport.interrupt)throw Object.assign(Error('原会话暂不能停止。'),{status:503});
   const {expectedTurnId,requestId}=body as {expectedTurnId:string;requestId:string};
   const authorize=()=>{context.assertAuthorized();context.signal.throwIfAborted();};
   authorize();
   const receipt=await transport.submitStop(params.id,expectedTurnId,requestId,async()=>{
    if(options.codexServer?.hasSession(params.id))return options.codexServer.stop(params.id,expectedTurnId);
    return transport.interrupt!(params.id,expectedTurnId,authorize);
   });
   return json(receipt);
  },
  'codex.continueTurn':async({params:{id},body},context)=>{
   const {expectedTurnId}=body as {expectedTurnId:string};
   const authorize=()=>{context.assertAuthorized();context.signal.throwIfAborted();};
   authorize();
   // All devices use one delivery receipt per interrupted turn, including after a lost response.
   const hash=createHash('sha256').update(JSON.stringify(['codex.continueTurn',id,expectedTurnId])).digest('hex');
   const requestId=`${hash.slice(0,8)}-${hash.slice(8,12)}-4${hash.slice(13,16)}-8${hash.slice(17,20)}-${hash.slice(20,32)}`;
   const server=options.codexServer?.hasSession(id)?options.codexServer:undefined;
   const transport=options.codexSync;
   if(!server&&!transport?.continueTurn)throw Object.assign(Error('此主机暂不支持继续任务。'),{status:503});
   const previous=server?server.continuationReceipt(id,requestId):transport?.receipt?.(id,requestId);
   const receipt=server
     ?await server.continueTurn(id,expectedTurnId,{requestId},authorize)
     :await transport!.continueTurn!(id,expectedTurnId,{requestId},authorize);
   if(!previous&&receipt.status!=='failed')humanInput?.(id,requestId);
   return json({threadId:id,expectedTurnId,requestId,status:receipt.status,error:receipt.error},202);
  },
  'codex.send':async({params,body},context)=>{
   const input=directSendSchema.parse(body);
   // The host's binding is authoritative. A stale, omitted or forged provider
   // must not turn a workspace message into a native Codex submission.
   const provider=appWorkspace?.boundProvider(params.id);
   if(input.agent||provider){
     if(!provider||provider!==input.agent)return json({error:'会话与所选 Agent 不匹配。'},409);
     if(context.accessMode!=='local'&&!publicSessionProvider(provider))return json({error:'会话与所选 Agent 不匹配。'},403);
     const check=()=>{
       context.assertAuthorized();context.signal.throwIfAborted();
       checkZCodeMode(options,context,input.zcodeSettings?.access);
     };
     check();
     const receipt=await appWorkspace!.sendManaged(provider,params.id,input,check);
     return json(receipt,202);
   }
   const transport=options.codexSync;if(!transport)return json({error:(await bridgeStatus()).reason},409);
   humanInput?.(params.id,input.requestId);
   if(context.accessMode==='local'&&transport.sendLocal)return json(await transport.sendLocal(params.id,input),202);
   // Persist the exact input before acknowledging it; native delivery continues
   // under the same serialized operation and request ID after this response.
   return json(await (transport.submit??transport.send).call(transport,params.id,input),202);
  },
 };
}
