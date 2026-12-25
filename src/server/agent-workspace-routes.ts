import {townSnapshotForClient,roomSnapshotForClient} from '../shared/town-layout-compat.js';
import {WorkspaceDirectoryPager} from './workspace-directory-pager.js';
import {Router} from 'express';
import {agentMessage} from '../shared/agent-connection.js';
import {agentSettingsUpdateSchema,type WorkspaceStore} from './agent-workspace.js';
import type {AppWorkspaceService} from './app-workspace-service.js';
import type {SessionDetail} from '../shared/types.js';
import {type AppSessionInput,workspaceImportQuery,managedSessionContracts,WORKSPACE_CONTRACTS,appSearchQuery,appHistoryQuery,appDirectoryQuery,appRecordQuery} from '../shared/remote/workspace.js';
import {directSyncQuerySchema} from '../shared/direct-protocol.js';
import {CODEX_CONTRACTS} from '../shared/remote/codex.js';
import {json,type RemoteContext,type RemoteHandler,type RemoteHandlers} from './remote/types.js';
import {createRemoteDispatcher} from './remote/dispatcher.js';
import {bindRemoteHttp} from './remote/http.js';

type DesktopAuthority={publicAccess?:Pick<import('./public-access.js').PublicAccess,'accountIdentity'>};
// A public pairing alone is not an account grant. The request cannot supply identity.
function hasDesktopAccess(options:DesktopAuthority,context:RemoteContext){
  if(context.accessMode==='local')return true;
  const id=context.principal?.sessionId??context.publicSessionId;
  return context.accessMode==='public'&&!!id&&!!options.publicAccess?.accountIdentity(id);
}
export function checkZCodeMode(options:DesktopAuthority,context:RemoteContext,access?:string){
  if(access&&access!=='default'&&access!=='read-only'&&!hasDesktopAccess(options,context))
    throw Object.assign(Error('请在主机上或通过本人的账号连接后选择 ZCode 模式。'),{status:403});
}

type Options=DesktopAuthority&{service?:AppWorkspaceService;workspace?:WorkspaceStore;read:(id:string)=>Promise<SessionDetail>;onChange?:()=>void};
/** The same exact-session business checks serve authenticated HTTP and direct. */
export function createAgentWorkspaceHandlers(options:Options):RemoteHandlers {
  const directoryPages=new WorkspaceDirectoryPager();
  const service=()=>{if(!options.service)throw Object.assign(new Error('当前后台尚未支持 App 项目和会话。'),{status:503});return options.service;};
  const prepare=async(id:string,assertAuthorized:()=>void)=>{
    const workspace=options.workspace;
    if(!workspace)throw Object.assign(new Error('当前后台尚未支持 Agent 会话设置。'),{status:503});
    if(!workspace.hasNativeSession(id))throw Object.assign(new Error('此 Agent 会话尚未导入 App，请先在项目栏选择导入。'),{status:404});
    const detail=await options.read(id);
    assertAuthorized();
    if(detail.session.id!==id||detail.session.provider!=='codex')throw Object.assign(new Error('原会话身份不匹配。'),{status:409});
    // Settings refreshes must preserve the same lifecycle as conversation reads;
    // native adapters carry the current turn on the detail, outside session.
    const latestTurn=detail.latestTurn===undefined?detail.session.latestTurn:detail.latestTurn;
    workspace.importSession({...detail.session,latestTurn});
    return {workspace,archived:detail.session.archived};
  };
  const managed:RemoteHandlers={};
  for(const {provider,routes} of managedSessionContracts){
    const connection=(refresh:boolean):RemoteHandler=>async(_,context)=>{
      context.assertAuthorized();context.signal.throwIfAborted();
      const result=await service().connection(provider,refresh);
      context.assertAuthorized();
      if(provider==='zcode'&&result.zcodeModes&&!hasDesktopAccess(options,context))
        return json({...result,zcodeModes:false});
      return json(result);
    };
    managed[routes.options.operation]=async({params},context)=>{
      context.assertAuthorized();context.signal.throwIfAborted();
      // A cached ready status can outlive a host restart or a change of approved folder.
      if(provider==='antigravity'){
        await service().connection(provider);
        context.assertAuthorized();context.signal.throwIfAborted();
      }
      const allFolders=provider==='antigravity'?hasDesktopAccess(options,context):context.accessMode==='local';
      return json(service().linkOptions(provider,params.id,allFolders));
    };
    managed[routes.nativeStatus.operation]=connection(false);
    managed[routes.nativeConnect.operation]=connection(true);
    // Older clients on an updated host may only see the native driver.
    managed[routes.status.operation]=connection(false);
    managed[routes.connect.operation]=connection(true);
    managed[routes.stop.operation]=async({params},context)=>{
      context.assertAuthorized();context.signal.throwIfAborted();
      await service().stopManaged(provider,params.id);return json({accepted:true});
    };
    managed[routes.send.operation]=async({params,body},context)=>{
      const message=agentMessage.parse(body);
      const check=()=>{
        context.assertAuthorized();context.signal.throwIfAborted();
        checkZCodeMode(options,context,message.zcodeSettings?.access);
      };
      check();
      const receipt=await service().sendManaged(provider,params.id,message,check);
      if(receipt.status==='delivery_unknown')throw Object.assign(Error('未确认发送结果，请刷新会话后核对。'),{status:502});
      return json({accepted:true});
    };
  }
  return {
    ...managed,
    'workspace.sessionReads':async(_call,context)=>{context.assertAuthorized();if(!options.workspace)throw Object.assign(Error('此主机尚未支持已读同步。'),{status:503});return json(options.workspace.sessionReads());},
    'workspace.updateSessionReads':async({body},context)=>{context.assertAuthorized();context.signal.throwIfAborted();if(!options.workspace)throw Object.assign(Error('此主机尚未支持已读同步。'),{status:503});return json(options.workspace.mergeSessionReads(body));},
    'workspace.townRoomLayout':async({query},context)=>{context.assertAuthorized();if(!options.workspace)throw Object.assign(Error('此主机尚未支持房间布局同步。'),{status:503});const value=options.workspace.townRoomLayout();return json(roomSnapshotForClient(value,query.buildings==='true',query.anchors==='true',query.postOffice==='true',options.workspace.townLayout().layout?.buildings));},
    'workspace.updateTownRoomLayout':async({body,query},context)=>{context.assertAuthorized();context.signal.throwIfAborted();if(!options.workspace)throw Object.assign(Error('此主机尚未支持房间布局同步。'),{status:503});const value=options.workspace.updateTownRoomLayout(body,query.buildings!=='true',query.buildings==='true'&&query.postOffice==='true');return json(roomSnapshotForClient(value,query.buildings==='true',query.anchors==='true',query.postOffice==='true',options.workspace.townLayout().layout?.buildings));},
    'workspace.townLayout':async({query},context)=>{context.assertAuthorized();if(!options.workspace)throw Object.assign(Error('此主机尚未支持办公室布局同步。'),{status:503});const value=options.workspace.townLayout();return json(townSnapshotForClient(value,query.buildings==='true',query.postOffice==='true',query.marketPosition==='true',query.hiddenBuildings==='true'));},
    'workspace.updateTownLayout':async({body,query},context)=>{context.assertAuthorized();context.signal.throwIfAborted();if(!options.workspace)throw Object.assign(Error('此主机尚未支持办公室布局同步。'),{status:503});const value=options.workspace.updateTownLayout(body,query.buildings!=='true',query.buildings==='true'&&query.postOffice==='true',query.buildings==='true'&&query.marketPosition==='true',query.hiddenBuildings==='true');return json(townSnapshotForClient(value,query.buildings==='true',query.postOffice==='true',query.marketPosition==='true',query.hiddenBuildings==='true'));},
    'workspace.directory':async({query},context)=>{context.assertAuthorized();context.signal.throwIfAborted();const value=await directoryPages.read(appDirectoryQuery.parse(query),context.accessMode+':'+context.csrfToken,()=>service().list(query.pages==='true'?'live':undefined));context.assertAuthorized();context.signal.throwIfAborted();return json(value);},
    'workspace.importCatalog':async({query},context)=>{context.assertAuthorized();const value=await service().importCatalog(query.cursor,workspaceImportQuery.parse(query).agent);context.assertAuthorized();return json(value);},
    'workspace.importSelection':async({body},context)=>json(await service().importSelection(body,()=>{context.assertAuthorized();context.signal.throwIfAborted();})),
    'workspace.folders':async({query},context)=>{
      context.assertAuthorized();const value=await service().folders(query.path,Number(query.offset??0));context.assertAuthorized();return json(value);
    },
    'workspace.createProject':async({body},context)=>{const value=await service().createProject(body,()=>{context.assertAuthorized();context.signal.throwIfAborted();});context.assertAuthorized();return json(value);},
    'workspace.renameProject':async({params,body},context)=>json(service().renameProject(params.id,body,()=>{context.assertAuthorized();context.signal.throwIfAborted();})),
    'workspace.removeProject':async({params},context)=>{context.assertAuthorized();context.signal.throwIfAborted();return json(service().removeProject(params.id,()=>context.assertAuthorized()));},
    'workspace.reorderProjects':async({body},context)=>{context.assertAuthorized();context.signal.throwIfAborted();return json(service().reorderProjects(body as import('../shared/agent-workspace.js').WorkspaceProjectOrder,()=>context.assertAuthorized()));},
    'workspace.restoreProject':async({params},context)=>{context.assertAuthorized();context.signal.throwIfAborted();return json(service().restoreProject(params.id,()=>context.assertAuthorized()));},
    'workspace.zcodeModels':async({params},context)=>{
      context.assertAuthorized();context.signal.throwIfAborted();
      const models=await service().zcodeModels(params.id);
      context.assertAuthorized();context.signal.throwIfAborted();return json({models});
    },
    'workspace.codexOptions':async({params},context)=>{
      context.assertAuthorized();context.signal.throwIfAborted();
      const options=await service().codexLinkOptions(params.id);
      context.assertAuthorized();context.signal.throwIfAborted();return json(options);
    },
    'workspace.sessionOptions':async({params,query},context)=>{context.assertAuthorized();const value=await service().sessionOptions(params.id,query.mode==='native'||query.mode==='server'?query.mode:undefined);context.assertAuthorized();return json(value);},
    'workspace.createSession':async({body},context)=>{
      const input=body as AppSessionInput;
      const allFolders=input.agent==='antigravity'?hasDesktopAccess(options,context):context.accessMode==='local';
      const check=()=>{
        context.assertAuthorized();context.signal.throwIfAborted();
        checkZCodeMode(options,context,input.access);
        if(allFolders&&input.agent==='antigravity'&&!hasDesktopAccess(options,context))
          throw Object.assign(Error('连接已失效，请重新连接。'),{status:403});
      };
      check();
      const value=await service().createSession(body,check,allFolders);
      check();return json(value);
    },
    'workspace.renameSession':async({params,body},context)=>{
      context.assertAuthorized();context.signal.throwIfAborted();
      return json(await service().renameSession(params.id,body,()=>{
        context.assertAuthorized();context.signal.throwIfAborted();
        if(!hasDesktopAccess(options,context))throw Object.assign(Error('请在主机上或通过本人的账号连接后更改 ZCode 原会话名称。'),{status:403});
      }));
    },
    'workspace.archiveSession':async({params,body},context)=>json(await service().archiveSession(params.id,body,()=>{context.assertAuthorized();context.signal.throwIfAborted();})),
    'workspace.connect':async({params},context)=>{const value=await service().connect(params.id,()=>{context.assertAuthorized();context.signal.throwIfAborted();});context.assertAuthorized();return json(value);},
    'workspace.projectRecord':async({params,query},context)=>{const source=service().catalogRecord('project',params.id,query.revision);context.assertAuthorized();const bytes=Buffer.from(JSON.stringify(source));return {kind:'file',status:200,file:{bytes,size:bytes.length,mime:'application/json',name:'project-record.json',disposition:'attachment'}};},
    'workspace.record':async({params,query},context)=>{const input=appRecordQuery.parse(query),source=input.source==='catalog'?service().catalogRecord('session',params.id,input.revision):await service().savedRecord(params.id,input.source,input.revision);context.assertAuthorized();const bytes=Buffer.from(JSON.stringify(source));return {kind:'file',status:200,file:{bytes,size:bytes.length,mime:'application/json',name:'saved-conversation.json',disposition:'attachment'}};},
    'workspace.session':async({params},context)=>{const value=await service().read(params.id);context.assertAuthorized();return json(value);},
    'workspace.sync':async({params,query},context)=>{const input=directSyncQuerySchema.parse(query),value=await service().sync(params.id,input.limit,input.cursor,context.textAppends,context.signal);context.assertAuthorized();return json(value);},
    'workspace.search':async({params,query},context)=>{context.assertAuthorized();context.signal.throwIfAborted();const value=await service().search(params.id,appSearchQuery.parse(query));context.assertAuthorized();context.signal.throwIfAborted();return json(value);},
    'workspace.history':async({params,query},context)=>{const input=appHistoryQuery.parse(query),value=await service().history(params.id,input.before,input.limit);context.assertAuthorized();return json(value);},
    'codex.agentSettings':async({params},{assertAuthorized})=>{
      const {workspace}=await prepare(params.id,assertAuthorized);assertAuthorized();return json(workspace.settings(params.id));
    },
    'codex.updateAgentSettings':async({params,body},context)=>{
      const input=agentSettingsUpdateSchema.parse(body),{workspace,archived}=await prepare(params.id,()=>context.assertAuthorized());
      context.assertAuthorized();context.signal.throwIfAborted();
      if(archived)throw Object.assign(new Error('已归档会话不能修改设置。'),{status:409});
      const result=workspace.updateSettings(params.id,input);options.onChange?.();return json(result);
    },
  };
}
/** Compatibility mount; the assembled app binds these handlers after auth/CSRF. */
export function agentWorkspaceRoutes(options:Options){
  const router=Router(),handlers=createAgentWorkspaceHandlers(options);
  bindRemoteHttp(router,createRemoteDispatcher(handlers),(_req,res)=>({accessMode:res.locals.accessMode??'remote',csrfToken:'',signal:new AbortController().signal,assertAuthorized(){}}),[...CODEX_CONTRACTS,...WORKSPACE_CONTRACTS].filter(contract=>Object.hasOwn(handlers,contract.operation)),'/api/workspace');
  return router;
}
