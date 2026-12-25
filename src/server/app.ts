import {officePreviewRoutes} from './uw/office-on-demand.js';
import {OfficeComponents,officeComponentRoutes} from './uw/office-components.js';
import {hostScreenNative} from './host-screen/platform.js';
import {brainKeeper} from './credential-vault/brain-keeper.js';
import {hostCredentialVault} from './credential-vault/platform.js';
import {PhoneDevices,type PlanPhoneTurn} from './phone-devices.js';
import {phoneRoutes} from './phone-routes.js';
import {PersonalMonitor} from './personal/monitor.js';
import {deliverPersonalAlerts} from './personal/handlers.js';
import {personalAssistant} from './personal/assistant.js';
import {createCollectionAssistant} from './collection-assistant.js';
import {webPasswordCall} from '../shared/web-passwords.js';
import {agentAccessOperation} from '../shared/website-password-transport.js';
import {OnlyOfficeService,loadOnlyOfficeConfig} from './onlyoffice.js';
import {OnlyOfficeViews} from './onlyoffice-view.js';
import {onlyOfficeMachineRoutes} from './onlyoffice-routes.js';
import {onlyOfficeHandlers} from './remote/onlyoffice.js';
import {isLibraryWorkspace,isOfficeWorkspace} from '../shared/office-workspace.js';
import {createHostLibraryHandlers,libraryOwner} from './remote/host-library.js';
import {createFuelHandlers} from './remote/fuel.js';
import {TravelSettings,travelSourceRoutes} from './travel/source-settings.js';
import {itineraryHandlers} from './itinerary.js';
import {TripBackground} from './trip-background.js';
import {lookupTravel} from './travel/lookup.js';
import type {AstraPlan} from './travel/astra-planner.js';
import {createTripAssistant} from './trip-assistant.js';
import {WebSpaceService} from './web-spaces/service.js';
import {webSpaceGuestRoutes} from './web-spaces/routes.js';
import {createWebSpacesHandlers} from './remote/web-spaces.js';
import {sendSpaceFile} from './web-spaces/range.js';
import {createFileSearchPlanner} from './file-search-planner.js';
import {AgentFileLibrary} from './orchestration/task-files.js';
import {FileManager} from './uw/file-manager.js';
import {unifiedSearchRoutes} from './unified-search.js';
import {TaskFacade} from './orchestration/task-facade.js';
import {JevShadow,type JevShadowConfig} from './orchestration/jev/shadow.js';
import {agentTaskRoutes} from './orchestration/agent-task-routes.js';
import {chatGptMcpRoute} from './orchestration/chatgpt-mcp.js';
import {planMcpRoute} from './orchestration/gpt-plan-mcp.js';
import {gptPlanRoutes} from './orchestration/gpt-plan-routes.js';
import type {GptPlanBridge} from './orchestration/gpt-plan-bridge.js';
import type {GptPlanService} from './orchestration/gpt-plan.js';
import {createLoginHandoffHandlers} from './remote/login-handoff.js';
import {createBrowserPagesHandlers} from './remote/browser-pages.js';
import {createCodexServerHandlers} from './remote/agent-workbench.js';
import {handleAccountGrant} from './account-grants.js';
import {BrainMessages,handleBrainMessageRpc} from './brain-messages/rpc.js';
import {BrainExpertService,requestExpertHub} from './friend-experts/provider.js';
import {createHumanBrowserHandlers} from './remote/human-browser.js';
import {CredentialVaultService} from './credential-vault/service.js';
import {credentialVaultRoutes} from './credential-vault/routes.js';
import {HostScreenService} from './host-screen/service.js';
import {hostScreenRoutes} from './host-screen/routes.js';
import {createFriendHandlers} from './friends/handlers.js';
import {FriendsService} from './friends/service.js';
import {friendRoutes} from './friends/routes.js';
import {hostname} from 'node:os';
import {sponsoredAgentRoutes} from './sponsored-agent-routes.js';
import type {SessionFileStore} from './uw/session-files.js';
import {mspaceShareRoutes} from './mspace-share-routes.js';
import type {SessionFileInputs} from './uw/session-file-inputs.js';
import {createAccountClipboard} from './account-clipboard.js';
import {createClipboardHandlers,type ClipboardPort} from './clipboard.js';
import {socialAgentRoutes} from './social-agent/routes.js';
import {modelServiceRoutes} from './model-service-routes.js';
import {accountModelHost} from './account-model-host.js';
import {modelSetupRoutes} from './model-setup-routes.js';
import {RoomMatcher} from './room-coordinator/matcher.js';
import {localSentenceEncoder} from './room-coordinator/embeddings.js';
import {RoomCoordinatorService} from './room-coordinator/service.js';
import {ManagedRoomRouter,OwnerRoomRouter} from './room-coordinator/router.js';
import {NativeRoomExecutor} from './room-coordinator/native-executor.js';
import {createRoomCoordinatorHandlers} from './room-coordinator/routes.js';
import type {ModelService} from './model-service.js';
import {CLIPBOARD_JSON_LIMIT} from '../shared/remote/clipboard.js';
import {nativeSaveQuery} from '../shared/remote/documents.js';
import {agentRoutes} from './agents/routes.js';
import type {HandoffService} from './agents/handoffs.js';
import {createExtensionHandlers} from './remote/extensions.js';
import {createPaintHandlers} from './remote/paint.js';
import {createBrowserHandlers} from './remote/browser.js';
import {createChatGptBrowserHandlers} from './remote/chatgpt-browser.js';
import {createChromeBrowserHandlers} from './remote/chrome-browser.js';
import {createBrowserLabHandlers} from './remote/browser-lab.js';
import {createBrowserLabService} from './browser-lab/service.js';
import {createBrowserPluginService} from './browser-plugin/service.js';
import {createBrowserPluginRuntime} from './browser-plugin/runtime.js';
import {createBrowserPluginHandlers} from './remote/browser-plugin.js';
import {createBrowserLabRuntime} from './browser-lab/runtime.js';
import {createWordProjectionHandlers} from './remote/word-projection.js';
import {WordProjectionProbe} from './word-projection-probe.js';
import {createDocumentHandlers,createUwHandlers} from './remote/documents.js';
import {createMailHandlers} from './remote/mail.js';
import {domainRouter,executableHandlers,createDomainUploadFinalizer,createStagedUploadFinalizer} from './remote/domain.js';
import {REMOTE_CONTRACTS} from '../shared/remote/registry.js';
import {createHostCopilot} from './copilot/host.js';
import {createCopilotHandlers} from './copilot/routes.js';
import {createCoreHandlers,createCoreUploadFinalizer} from './remote/core.js';
import {createCodexHandlers} from './remote/codex.js';
import {CodexPendingCounts} from './codex-pending-counts.js';
import {createReceiptResultReader} from './remote/receipt-results.js';
import {RemoteReceipts} from './remote/receipts.js';
import {createRemoteDispatcher} from './remote/dispatcher.js';
import {desktopUpgradeBlocked,desktopUpdateRoutes,beginSetupRestart} from './desktop-updates.js';
import {bindRemoteHttp} from './remote/http.js';
import type {RemoteContext} from './remote/types.js';
import {DirectManager,type DirectPrincipal} from './direct-manager.js';
import {directRoutes} from './direct-routes.js';
import {readDirectConfigStatus} from './direct-config.js';
import {createDiagnosedDirectWorker} from './direct-diagnostics.js';
import type {DirectWorkerCallbacks,DirectWorkerTransport} from './direct-worker-port.js';
import {createRemoteSessionOperations,sessionOperationError} from './session-operations.js';
import type {BrowserHttpPort} from './browser/routes.js';
import type {CodexAccountPort} from './codex-account.js';
import type {CodexSettingsPort} from './codex-settings.js';
import {serviceIdentity} from './service-identity.js';
import type {HostCapabilities} from './host-capabilities.js';
import {codexConnectionActions} from '../shared/host-capabilities.js';
import {codeProductRoutes} from './orchestration/code-product-routes.js';
import {superagentRoutes} from './orchestration/superagent/routes.js';
import type {SuperagentService} from './orchestration/superagent/service.js';
import {AcceptanceService} from './acceptance/service.js';
import {acceptanceBackend} from './acceptance/backend.js';
import {acceptanceRoutes,acceptanceGate} from './acceptance/routes.js';
import type {CodeProductService} from './orchestration/code-product.js';
import { orchestrationRoutes } from './orchestration/routes.js';
import type { OrchestrationService } from './orchestration/service.js';
import type {GptDesktopModePort} from './gpt-desktop-mode.js';
import type {CodexActivityStatus} from './codex-activity-status.js';
import type {CodexWorkspaceService} from './codex-workspace.js';
import {AppWorkspaceService} from './app-workspace-service.js';
import {archivedSummary,type WorkspaceStore} from './agent-workspace.js';
import { ComputerAccess, computerRoutes } from './computer-access.js';
import express, { type ErrorRequestHandler } from 'express';
import {dispatchSearchAction} from './file-search-host.js';
import {safeSearchPathSyntax} from './file-search-fs-safety.js';
import { readFile, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { MobileAccess } from './mobile-access.js';
import { PublicAccess, isPublicRequest } from './public-access.js';
import { publicRoutes } from './public-routes.js';
import { isAllowedPublicRequest, isPublicPairingRoute } from './public-policy.js';
import {notificationRoutes} from './notifications/routes.js';
import { mobileRoutes, type MobileNetworkPort } from './mobile-routes.js';
import { Applications, applicationId } from './applications.js';
import {isManagedSessionAgent} from '../shared/agent-workspace.js';
import {HostZCode} from './zcode-runtime.js';
import {openDesktopApp} from './desktop-apps.js';
import {antigravityBundleConfigured,connectAntigravity,registerAntigravityBrowser,registerAntigravityGuide,requestAntigravityReadAccess} from './antigravity-registration.js';
import {HostAntigravity} from './antigravity-runtime.js';
import type {DesktopRuntime} from './desktop-runtime.js';

import {desktopError} from './zcode-desktop.js';
import { ZCodeAdapter } from './adapters/zcode.js';
import type { Store } from './store.js';
import type { CodexReadSource } from './adapters/codex-history-reader.js';
import type { ChatRequest, TaskRecord,SessionDetail } from '../shared/types.js';
import type { CodexBridgeStatus, CodexDelivery, CodexSendRequest, StopReceipt } from '../shared/codex-sync.js';
import type { CodexSidebarReader } from './adapters/codex-sidebar.js';
import type { CodexControlsPort } from './codex-control-routes.js';
import { presentSessionItems, presentSessionDetail, readBoundedSessionPresentation } from './session-presentation.js';
import { SessionImages } from './session-images.js';
import { SessionSync, shareSessionReads } from './session-sync.js';
import { CodexImages, MAX_CODEX_IMAGE_BYTES } from './codex-images.js';
import type {UwHttpPort,UwPdfPort} from './uw/routes.js';
import type {UwChatServicePort} from './uw-chatgpt/routes.js';
import type {ChatGptProvider} from './chatgpt/provider.js';
import { UwDocuments } from './uw/documents.js';
import { UploadDiagnostics, uploadDiagnosticSchema } from './upload-diagnostics.js';
import { UploadTransfers, uploadTransferRoutes } from './upload-transfers.js';
import {DirectTransfers} from './direct-transfers.js';
import {downloadTransferRoutes} from './download-transfer-routes.js';
import { ConnectionDiagnostics } from './connection-diagnostics.js';
import { createResponseCompression, setClientCacheHeaders } from './response-delivery.js';
import {officeAssetHeaders} from './office-assets.js';
import {pairedRoomMiddleware,pairedRoomAuthority,activePairedRoomReceiptOwner} from './paired-room-middleware.js';
import {handlePairedRoomGrant} from './paired-room-grants.js';
import {paintAssetHeaders} from './paint-assets.js';
import {DeveloperVersions,readReleaseInfo} from './developer-versions.js';
import {developerRoutes,previewFiles,createDeveloperStatusReader} from './developer-routes.js';

import type {CodexCatalogActivity} from './codex-catalog-activity.js';
export interface CodexSyncPort {
  idleReceiptsForUpdate?():Promise<Set<string>>;
  status():Promise<CodexBridgeStatus>;
  list(threadId:string,requestIds?:string[]):CodexDelivery[];
  send(threadId:string,request:CodexSendRequest):Promise<CodexDelivery>;
  receipt?(threadId:string,requestId:string):CodexDelivery|null;
  hasPendingForArchive?(threadId:string):boolean;
  continueTurn?(threadId:string,expectedTurnId:string,request:{requestId:string},authorize:()=>void):Promise<Pick<CodexDelivery,'requestId'|'status'|'error'>>;
  stopReceipt?(threadId:string,requestId:string):StopReceipt|null;
  submitStop?(threadId:string,turnId:string,requestId:string,perform:()=>Promise<unknown>):Promise<StopReceipt>;
  interrupt?(threadId:string,expectedTurnId:string,authorize:()=>void):Promise<{accepted:boolean}>;
  sendLocal?(threadId:string,request:CodexSendRequest):Promise<CodexDelivery>;
  submit?(threadId:string,request:CodexSendRequest,whenBusy?:'send-now'|'queue'):Promise<CodexDelivery>;
}

export interface RuntimePort {
  send(input: ChatRequest): Promise<TaskRecord>;
  stop(id: string): Promise<void>;
  close(): Promise<void>;
}
export interface AppOptions {
  friendsChanged?:()=>void;
  nativeInferenceStatus?:(threadId:string)=>SessionDetail['nativeInference'];
  mail?:import('./mail/service.js').MailService;
  mailOAuth?:import('./mail/oauth.js').MailOAuth;
  jevShadow?:JevShadowConfig;
  hostScreen?:HostScreenService;
  credentialVault?:CredentialVaultService;
  onFileReferenceObserved?:(detail:SessionDetail)=>void;
  notifications?:import('./notifications/service.js').NotificationService;
  clipboard?:ClipboardPort;
  agents?:HandoffService;
  hostCapabilities?: Pick<HostCapabilities,'report'|'prepare'> & Partial<Pick<HostCapabilities,'repairCodexConnection'|'manageCodex'|'recordRuntime'>>; hostFilesHome?: string;
  orchestration?: OrchestrationService;
  codeProduct?: CodeProductService;
  superagent?: SuperagentService;
  sessionDialogue?:import('./session-dialogue.js').SessionDialogueSource;
  roomInterrupt?:(threadId:string,turnId:string)=>Promise<void>;
  gptPlans?:GptPlanService;
  gptPlanBridge?:GptPlanBridge;
  store: Store; adapter: CodexReadSource; runtime: RuntimePort; projectRoot: string; dataDir: string;
  credentialConfigured: boolean; modelService?:ModelService; token: string; onSetupRestart?:()=>void; onFilePreferencesChange?:()=>void; onChange?: () => void;
  applications?: Applications;
  paintHome?: string;
  browser?: BrowserHttpPort;
  loginHandoff?:import('./browser/login-handoff.js').LoginHandoffService;
  nativePageGateway?:import('./native-browser/page-gateway.js').PageGateway;
  nativeSessionGateway?:import('./native-browser/session-gateway.js').NativeSessionGateway;
  humanBrowser?:import('./browser/human/service.js').HumanBrowserService;
  chatGptBrowser?: import('./browser/chatgpt/service.js').ChatGptBrowserService;
  chromeBrowser?: import('./browser/chrome/source.js').ChromeBrowserBackend;
  browserPluginRuntime?:import('./browser-plugin/service.js').BrowserPluginRuntime;
  browserLabRuntime?:import('./browser-lab/types.js').BrowserLabRuntime;
  wordProjection?:WordProjectionProbe;
  bindVerification?:import('./direct-business-manager.js').DirectBusinessOptions['verification'];
  bindBrowser?:import('./direct-business-manager.js').DirectBusinessOptions['browser'];
  bindNativeNetwork?:import('./direct-business-manager.js').DirectBusinessOptions['nativeNetwork'];
  activeNativeNetworkStreams?:()=>number;
  codexSync?: CodexSyncPort;
  codexControls?: CodexControlsPort;
  codexCatalogActivity?:CodexCatalogActivity;
  sessionReadRevision?:(id:string)=>number;
  sessionBodyChanged?:(id:string)=>void;
  sessionDeliveryChanged?:(id:string)=>void;
  zcode?:DesktopRuntime;
  antigravity?:DesktopRuntime;
  directoryThreadRevision?:(id:string)=>number;
  directoryChanged?:(id?:string)=>void;
  codexPendingCounts?:CodexPendingCounts;
  codexAccount?: CodexAccountPort;
  codexSettings?: CodexSettingsPort;
  gptDesktopMode?:GptDesktopModePort;
  codexWorkspace?: CodexWorkspaceService;
  workspace?: WorkspaceStore;
  roomInferenceDevice?:import('./brain-inference/device.js').OwnerInferenceDevice;
  phonePlanner?:PlanPhoneTurn;
  tripAstra?:AstraPlan;
  codexTeams?:import('./codex-team/service.js').CodexTeamService;
  codexServer?:import('./agent-workbench/service.js').CodexServerService;
  codexActivity?: Pick<CodexActivityStatus,'snapshot'>&Partial<Pick<CodexActivityStatus,'watch'>>;
  codexSidebar?: Pick<CodexSidebarReader,'read'>;
  uw?: UwHttpPort; uwPdf?: UwPdfPort; uwDocuments?: UwDocuments;sessionInputs?:SessionFileInputs;sessionFiles?:SessionFileStore;
  uwChatGpt?:UwChatServicePort;chatGptProvider?:ChatGptProvider;
  mobileAccess?: MobileAccess; mobileNetwork?:MobileNetworkPort; onMobileRevoke?:()=>void;
  publicAccess?: PublicAccess; onPublicRevoke?:()=>void;
  developerPreviewOrigin?:string;
  ownerInference?:import('./brain-inference/rpc.js').InferenceHost;
  ownerSessions?:import('./owner-sessions/host.js').OwnerSessionHost;
  directWorkerFactory?:(callbacks:DirectWorkerCallbacks)=>DirectWorkerTransport;
}
export function tokenMatches(candidate: string | undefined, expected: string): boolean {
  if (!candidate || candidate.length !== expected.length) return false;
  const actual = Buffer.from(candidate); const wanted = Buffer.from(expected);
  return actual.byteLength === wanted.byteLength && timingSafeEqual(actual, wanted);
}
export function createApp(options: AppOptions) {
  const { store, adapter, projectRoot, dataDir, token } = options;
  const identity=serviceIdentity(projectRoot);
  const applications=options.applications??new Applications({projectRoot,dataDir,sources:{codex:adapter,zcode:new ZCodeAdapter()}});
  const bridgeStatus=()=>options.codexSync?.status()??Promise.resolve<CodexBridgeStatus>({state:'restart-required',canSend:false,reason:'Codex 尚未连接到共享会话服务；当前只同步本地历史，消息不会发送。'});
  const access=options.mobileAccess??new MobileAccess({dataDir});
  const antigravity=options.antigravity??(options.workspace?new HostAntigravity():undefined);
  const sessionImages = new SessionImages({onChange:options.sessionBodyChanged,checkScope:antigravity?.connection?.bind(antigravity),managedScope:id=>{
    const record=options.workspace?.managedSession(id);
    if(record?.agent!=='antigravity'||record.archived||record.sourceArchived||!antigravity?.canCreateIn?.(record.cwd))return;
    const binding=options.workspace?.desktopBinding(id,record.agent);
    if(binding?.published&&binding.linked)return {desktopId:binding.id,cwd:record.cwd};
  }});
  const connectionDiagnostics = new ConnectionDiagnostics(dataDir);
  const measureBody=async<T>(stage:Parameters<ConnectionDiagnostics['observeBodyStage']>[0],signal:AbortSignal|undefined,work:()=>T|Promise<T>)=>{
    const started=performance.now();let outcome:'ok'|'failed'|'cancelled'='ok';
    try{return await work();}catch(error){outcome=signal?.aborted?'cancelled':'failed';throw error;}
    finally{connectionDiagnostics.observeBodyStage(stage,performance.now()-started,outcome);}
  };
  const mirror=async(write:()=>void|Promise<void>)=>options.workspace?.mirror(write);
  const readSession = shareSessionReads(async (app: Parameters<Applications['session']>[0], id: string, limit = 150, signal?:AbortSignal) => readBoundedSessionPresentation(limit, async limit => {
    signal?.throwIfAborted();
    const source = await measureBody('native-read',signal,()=>applications.session(app, id, limit, {signal}));
    signal?.throwIfAborted();
    await measureBody('mirror-enqueue',signal,()=>{options.onFileReferenceObserved?.(source);options.workspace?.mirrorLive(source,true);});
    signal?.throwIfAborted();
    const detail = await measureBody('projection',signal,async()=>presentSessionDetail(await sessionImages.project(source, app,true,signal)));
    if (app === 'codex') {
      const bridge = await measureBody('bridge',signal,bridgeStatus);signal?.throwIfAborted();
      detail.nativeInference=options.nativeInferenceStatus?.(id);
      // Native history remains readable during a workspace outage. Require
      // authoritative archive state before advertising write controls.
      let writable=bridge.canSend;
      try{if(options.workspace?.isNativeSessionArchived(id))detail.session=archivedSummary(detail.session);}
      catch{writable=false;}
      writable=writable&&!detail.session.archived;
      if(writable)options.codexActivity?.watch?.(id);
      if(options.codexActivity) detail.nativeActivity=detail.session.archived?null:options.codexActivity.snapshot(detail,writable);
      detail.session.capabilities = { ...detail.session.capabilities, send:writable, interrupt:writable&&detail.session.capabilities.interrupt, reason:bridge.reason };
    }
    return detail;
  }),options.sessionReadRevision,(duration,cancelled)=>connectionDiagnostics.observeBodyStage('queue',duration,cancelled?'cancelled':'ok'));
  const sessionSync = new SessionSync({ revision:options.sessionReadRevision, read: (id, limit,signal) => readSession('codex', id, limit,signal) });
  const codexImages = new CodexImages({ dataDir, store,sessionFiles:options.sessionFiles });
  const uploadDiagnostics = new UploadDiagnostics(dataDir);
  const app = express(); app.disable('x-powered-by');
  app.locals.connectionDiagnostics=connectionDiagnostics;
  app.locals.closeSessionImages=()=>sessionImages.close();
  let upgradeActive=0;
  const officeComponents=new OfficeComponents();
  app.use((req,res,next)=>{
    if(desktopUpgradeBlocked(dataDir)&&!['/api/health','/api/desktop-updates/status','/api/desktop-updates/drain'].includes(req.path))return res.status(503).json({error:'正在核对应用更新，暂不接受新操作。',code:'DESKTOP_UPDATING'});
    if(req.path.startsWith('/api/')&&!req.path.startsWith('/api/desktop-updates/')&&req.path!=='/api/health'){
      upgradeActive++;let finished=false;const finish=()=>{if(!finished){finished=true;upgradeActive--;}};res.once('finish',finish);res.once('close',finish);
    }
    next();
  });
  const runningRelease=readReleaseInfo(join(projectRoot,'dist/server'));
  const versions=new DeveloperVersions({projectRoot,dataDir,allowed:runningRelease?.channel==='development',refresh:'background'});
  app.locals.settlePreview=()=>versions.settled();
  app.use(async(req,_res,next)=>{
    if(versions.busy&&req.header('X-Butler-Preview')==='1')await versions.settled();
    next();
  });
  app.locals.previewEnabled=()=>versions.status().enabled;
  const computers=new ComputerAccess({dataDir,channel:runningRelease?.channel,publicReady:!!options.publicAccess,previewOrigin:options.developerPreviewOrigin});
  const pendingCounts=options.codexPendingCounts??new CodexPendingCounts(options.codexControls);
  const workspaceChanged=(id?:string)=>{options.directoryChanged?.(id);options.onChange?.();};
  const zcode=options.zcode??(options.workspace?new HostZCode():undefined);
  const appWorkspace=options.workspace?new AppWorkspaceService({zcode,antigravity,sessionImages,onDeliveryChanged:options.sessionDeliveryChanged,onSessionChanged:options.sessionBodyChanged,resolveImages:options.sessionInputs?.resolveImages.bind(options.sessionInputs),deviceSource:async()=>{const device=options.roomInferenceDevice;if(!device||!await device.isManaged())return 'personal';const policy=device.policy();if(policy&&policy.state!=='active')throw Error('额度来源正在切换。');return policy?.mode??'personal';},store:options.workspace,roomDataDir:dataDir,codexServer:options.codexServer,native:options.codexWorkspace,pendingCounts,nativeActivity:options.codexCatalogActivity,
    nativePending:id=>options.codexSync?.hasPendingForArchive?.(id)??false,
    readNativeForArchive:adapter.readNotificationState?.bind(adapter),
    sessionReadRevision:options.sessionReadRevision,read:(id,limit,signal)=>readSession('codex',id,limit,signal),readCaptured:true,
    searchNative:(id,input)=>adapter.searchHistoryPage(id,input),
    readSidebar:options.codexSidebar?()=>options.codexSidebar!.read({archived:'all'}):undefined,
    readHistory:async(id,before,limit)=>readBoundedSessionPresentation(limit,async count=>{
      const page=await adapter.readHistoryPage(id,{before,limit:count});
      if(page.threadId!==id)throw Object.assign(new Error('会话历史来源不匹配。'),{status:503});
      const projected=await sessionImages.project({session:{id,provider:'codex'},items:page.items},'codex');
      return {...page,items:presentSessionItems(projected.items)};
    }),
    present:async(detail,defer,signal)=>presentSessionDetail(await sessionImages.project(detail,'codex',defer,signal)),
    onChange:workspaceChanged,
  }):undefined;
  const roomMainsEnabled=runningRelease?.channel!=='stable';
  if(!roomMainsEnabled)options.workspace?.disableRoomMains();
  const roomCoordinator=roomMainsEnabled&&options.workspace&&options.modelService&&appWorkspace?new RoomCoordinatorService({matcher:new RoomMatcher(localSentenceEncoder()),dataDir:join(dataDir,'room-coordinator'),workspace:options.workspace,
    router:new ManagedRoomRouter(options.modelService),collaborationRouter:options.roomInferenceDevice?new OwnerRoomRouter(options.roomInferenceDevice):undefined,executor:new NativeRoomExecutor({server:options.codexServer,nativeInferenceStatus:options.nativeInferenceStatus,workspace:options.workspace,app:appWorkspace,transport:options.codexSync,controls:options.codexControls,read:(id,limit)=>readSession('codex',id,limit),readWorkerTurn:(id,turn)=>adapter.readWorkerTurn(id,turn),interrupt:options.roomInterrupt}),onChange:workspaceChanged}):undefined;
  if(roomCoordinator){appWorkspace!.registerManaged('deepseek',roomCoordinator);options.sessionDialogue?.registerManaged(roomCoordinator);}
  const unregisterRoom=roomCoordinator?options.modelService?.registerLifecycle({busy:()=>roomCoordinator.busy(),invalidate:async()=>roomCoordinator.revoke()}):undefined;
  app.locals.resumeNative=(operation:string,id:string,limit:number,cursor:string)=>operation==='workspace.sync'
    ?appWorkspace?.resumeNative(id,limit,cursor):sessionSync.resumeNative(id,limit,cursor);
  app.locals.hasNativeBaseline=(operation:string,id:string,limit:number,cursor:string)=>operation==='workspace.sync'
    ?!!appWorkspace?.hasNativeBaseline(id,limit,cursor):sessionSync.hasLiveBaseline(id,limit,cursor);
  app.locals.watchManaged=(id:string,signal:AbortSignal)=>appWorkspace?.watchManaged(id,signal);
  app.locals.invalidateLiveDirectory=(ids?:Iterable<string>)=>appWorkspace?.invalidateLiveDirectory(ids);
  app.locals.readDirectoryUpdate=(after:string)=>{
    if(!appWorkspace)throw Object.assign(Error('当前后台尚未支持 App 项目和会话。'),{status:503});
    return appWorkspace.readDirectoryUpdate(after);
  };
  app.locals.invalidateNativeDirectory=()=>appWorkspace?.invalidateNativeDirectory();
  app.locals.roomCoordinator=roomCoordinator;
  app.locals.closeRoomCoordinator=async()=>{unregisterRoom?.();await roomCoordinator?.close();appWorkspace?.closeDeliveries();};
  const developerStatus=createDeveloperStatusReader(versions,computers);
  const sessionLabels=()=>{
    const directory=options.workspace?.directory();
    const projects=new Map(directory?.projects.map(project=>[project.id,project.name]));
    const labels=new Map<string,{title:string;projectName?:string}>();
    for(const session of directory?.sessions??[]){
      if(session.archived)continue;
      const label={title:session.title,projectName:projects.get(session.projectId??'')};
      labels.set(session.id,label);
      if(session.nativeThreadId)labels.set(session.nativeThreadId,label);
    }
    for(const session of options.codexServer?.directory().sessions??[]){
      if(!labels.has(session.id))labels.set(session.id,{title:session.title,projectName:projects.get(session.projectId??'')});
    }
    return labels;
  };
  const officeDocuments=options.uwDocuments?.createOfficeStore();app.locals.officeDocuments=officeDocuments;
  const projectThreads=async(threadId:string)=>{
      const directory=options.workspace?.directory(),servers=options.codexServer?.directory().sessions??[],session=servers.find(s=>s.id===threadId)??directory?.sessions.find(s=>s.nativeThreadId===threadId||s.id===threadId&&isManagedSessionAgent(s.agent));
      if(!session?.projectId)return [threadId];
      return [...new Set([threadId,...servers.filter(s=>s.projectId===session.projectId).map(s=>s.id),...(directory?.sessions??[]).filter(s=>s.projectId===session.projectId&&!s.archived&&(s.nativeThreadId||isManagedSessionAgent(s.agent))).map(s=>s.nativeThreadId??s.id)])];
    };
  const fileCenter=createHostLibraryHandlers({dataDir,projectThreads,codexImages,officeDocuments,sessionLabels,home:options.hostFilesHome,documents:options.uwDocuments,onChange:options.onFilePreferencesChange});
  app.locals.hostLibrary=fileCenter.library;
  const libraryDocuments=options.uwDocuments?.createLibraryOfficeStore(fileCenter.library,options.onFilePreferencesChange);
  const readFileSession=async (id:string)=>options.workspace?.managedSession(id)?appWorkspace!.read(id,200):
    options.codexServer?.hasSession(id)?options.codexServer.fileDetail(id):adapter.read(id,200,{fileReferences:true});
  const documentHandlers=options.uwDocuments?createDocumentHandlers({
    documents: options.uwDocuments,officeDocuments,libraryDocuments,sessionInputs:options.sessionInputs,onPreferencesChange:options.onFilePreferencesChange,
    fileManager:{sessionLabels,settingsPath:join(options.dataDir,'file-manager.json'),registeredOnly:!!options.onFileReferenceObserved,projectThreads},
    readSession:readFileSession,
    wordAssistant:options.codexServer,
    send: async (threadId, request,assertAuthorized=()=>{}) => {
      assertAuthorized();
      const managed=options.workspace?.managedSession(threadId);
      if(managed)return appWorkspace!.sendManaged(managed.agent,threadId,request,assertAuthorized);
      if(options.codexServer?.hasSession(threadId)){
        const alreadyReceived=options.codexServer.deliveries(threadId,[request.requestId]).length>0;
        const receipt=await options.codexServer.sendDocument(threadId,request,async()=>assertAuthorized());
        if(!alreadyReceived)roomCoordinator?.humanInput(threadId,request.requestId);
        return receipt;
      }
      if (!options.codexSync) throw Object.assign(new Error('Codex 尚未连接。'), {status:409});
      const transport=options.codexSync;
      roomCoordinator?.humanInput(threadId,request.requestId);
      const receipt = await (transport.submit?.bind(transport)??transport.send.bind(transport))(threadId, request);
      options.onChange?.(); return receipt;
    },
    applicationCwd:async(app,id)=>{
      const detail=await applications.session(app,id,1);
      if(detail.session.id!==id||detail.session.archived)throw Object.assign(Error('会话暂不可用。'),{status:404});
      return detail.session.cwd;
    },
    locateImage:(app,id,token)=>sessionImages.location(id,token,app),
    locateSource:async(threadId,url)=>{
      const image=/^\/api\/session-images\/([\w-]+)$/.exec(url);
      if(image){
        const agent=options.workspace?.managedSession(threadId)?.agent;
        if(agent==='antigravity')return (await sessionImages.read(image[1],threadId))?.sourcePath;
        return sessionImages.location(threadId,image[1],agent);
      }
      const pdf=/^\/api\/uw\/pdf\/([\w-]+)\/original$/.exec(url);
      if(pdf)return options.uwPdf?.location?.(threadId,pdf[1]);
      const upload=/^\/api\/(?:codex-images|attachments)\/([0-9a-f-]{36})$/i.exec(url);
      if(upload){
        const path=await codexImages.location(threadId,upload[1]);
        if(path)return path;
        if(options.uw&&(await options.uw.get(threadId)).messages.some(message=>message.attachmentIds.includes(upload[1])))return store.getAttachment(upload[1])?.path;
      }
    },
    resolveSource: async (threadId, url) => {
      const unavailable = () => Object.assign(new Error('此文件不在当前会话中，或链接已过期，请刷新后重试。'), {status:404});
      const image = /^\/api\/session-images\/([A-Za-z0-9_-]+)$/.exec(url);
      const managed=options.workspace?.managedSession(threadId);
      const detail = managed?await appWorkspace!.read(threadId,200):options.codexServer?.hasSession(threadId)?options.codexServer.fileDetail(threadId):image?await adapter.read(threadId,1,{metadataOnly:true}):await adapter.read(threadId,200);
      if (detail.session.id !== threadId || detail.session.archived) throw unavailable();
      if(image){
        // An authorized older page can be outside the live window. Its token binds the exact source and owner.
        const file=await sessionImages.read(image[1],threadId);
        if(!file)throw unavailable();
        return {bytes:file.bytes,name:file.name,...(file.sourcePath?{sourcePath:file.sourcePath}:{})};
      }
      const upload=/^\/api\/(?:codex-images|attachments)\/([0-9a-f-]{36})$/i.exec(url);
      if(upload){
        if(managed&&!await codexImages.location(threadId,upload[1]))throw unavailable();
        const attachment=store.getAttachment(upload[1]);if(!attachment)throw unavailable();
        const info=await stat(attachment.path);if(!info.isFile()||info.size>50*1024*1024)throw unavailable();
        return {bytes:await readFile(attachment.path),name:attachment.name,sourcePath:attachment.path};
      }
      const pdf = /^\/api\/uw\/pdf\/([A-Za-z0-9_-]{43})\/(?:original|page\/[1-3])$/.exec(url);
      if (pdf && options.uwPdf) {
        const items = await options.uwPdf.project(detail);
        if (!items.some(item => item.originalUrl === url || item.pages.some(page => page.url === url))) throw unavailable();
        const file = await options.uwPdf.read(pdf[1], 'original');
        if (file) return {bytes:file.bytes, name:file.name, ...(file.sourcePath ? {sourcePath:file.sourcePath} : {})};
        throw unavailable();
      }
      throw unavailable();
    },
  }):{};
  const wordProjection=options.wordProjection??new WordProjectionProbe({directory:join(dataDir,'word-projection-probe'),projectRoot,enabled:readReleaseInfo(join(projectRoot,'dist/server'))?.channel==='development'});
  app.locals.wordProjection=wordProjection;
  const browserLab=createBrowserLabService({runtime:options.browserLabRuntime??createBrowserLabRuntime({root:join(dataDir,'browser-lab')}),channel:()=>readReleaseInfo(join(projectRoot,'dist/server'))?.channel,previewEnabled:()=>versions.status().enabled,computerId:()=>computerScope(),publicOrigin:()=>options.publicAccess?.origin??null,isSessionValid:id=>!!options.publicAccess?.isSessionValid(id)});
  app.locals.browserLab=browserLab;
  const pluginDirectory=join(dataDir,'browser-plugin');
  const browserPlugin=createBrowserPluginService({runtime:options.browserPluginRuntime??createBrowserPluginRuntime({projectRoot,directory:pluginDirectory}),channel:()=>readReleaseInfo(join(projectRoot,'dist/server'))?.channel,previewEnabled:()=>versions.status().enabled,computerId:()=>computerScope(),publicOrigin:()=>options.publicAccess?.origin??null,isSessionValid:id=>!!options.publicAccess?.isSessionValid(id)});
  app.locals.browserPlugin=browserPlugin;
  const webSpaces=new WebSpaceService({dataDir,linkBase:async()=>computers.status().mobileUrl??null,documents:options.uwDocuments,readSession:readFileSession,registeredOnly:!!options.onFileReferenceObserved,publicBase:options.publicAccess?options.publicAccess.origin+options.publicAccess.basePath:undefined});
  app.locals.closeWebSpaces=()=>webSpaces.close();
  const mailFlowAuthorization=(context:RemoteContext):(()=>void)=>{
    // OAuth continues while the browser leaves our page. Its owner is the
    // pairing session, not the temporary WebRTC peer or request abort signal.
    if(context.accessMode!=='public'||!context.principal||context.principal.sessionId.startsWith('paired-room:'))return context.assertAuthorized;
    const principal={...context.principal},csrf=context.csrfToken;
    return ()=>{
      const session=options.publicAccess?.getActiveSession(principal.sessionId);
      if(!session||!tokenMatches(session.csrfToken,csrf)||computerScope()!==principal.computerId||principal.origin!==options.publicAccess?.origin||principal.preview&&!versions.status().enabled)throw Object.assign(Error('手机授权已失效，请重新连接邮箱。'),{status:403});
    };
  };
  const copilot=createHostCopilot({dataDir,modelService:options.modelService,store,workspace:options.workspace,appWorkspace,codexServer:options.codexServer,codexSync:options.codexSync,codexControls:options.codexControls,roomCoordinator,authority:mailFlowAuthorization});
  app.locals.closeCopilot=()=>copilot.close();
  const assertDocumentPrincipal=(principal:DirectPrincipal)=>{
    // File WebSockets derive these owners on the host, exactly like HTTP
    // download snapshots. Direct/public clients cannot supply a local owner.
    if(principal.computerId==='local'&&principal.origin==='local'&&(!principal.preview||versions.status().enabled)){
      if(principal.sessionId==='local'||principal.sessionId.startsWith('remote:')&&access.isSessionValid(principal.sessionId.slice(7)))return;
    }
    if(computerScope()!==principal.computerId||principal.origin!==options.publicAccess?.origin||!(options.publicAccess?.getActiveSession(principal.sessionId)||activePairedRoomReceiptOwner(options.publicAccess,principal.sessionId))||(principal.preview&&!versions.status().enabled))throw Object.assign(Error('手机授权已失效，请刷新界面。'),{status:403});
  };
  const editorConfig=()=>loadOnlyOfficeConfig(dataDir);
  const onlyOffice=new OnlyOfficeService({
    directory:join(dataDir,'onlyoffice-sessions'),config:editorConfig,assertAccess:assertDocumentPrincipal,
    store(threadId,principal){
      if(isLibraryWorkspace(threadId)){
        if(!libraryDocuments)throw Object.assign(Error('此主机尚未启用文件库原件编辑。'),{status:503});
        return libraryDocuments.onlyOffice('onlyoffice:'+JSON.stringify([principal.computerId,principal.origin,principal.sessionId,principal.preview]),()=>assertDocumentPrincipal(principal));
      }
      const documents=isOfficeWorkspace(threadId)?officeDocuments:options.uwDocuments;
      if(!documents)throw Object.assign(Error('此主机尚未启用文档编辑。'),{status:503});
      return documents;
    },
  });
  const editorViews=new OnlyOfficeViews({launch:(owner,id)=>onlyOffice.hostLaunch(owner,id),assertAccess:assertDocumentPrincipal});
  app.locals.onlyOfficeViews=editorViews;
  const board=createAccountClipboard({dataDir,connector:()=>computers.connectorIdentity(),publicAccess:options.publicAccess});
  const domainHandlers={...board.handlers,...createMailHandlers(options.mail,options.mailOAuth,mailFlowAuthorization),...createWebSpacesHandlers(webSpaces),...onlyOfficeHandlers(onlyOffice,editorConfig,editorViews),...createLoginHandoffHandlers(options.loginHandoff),...createBrowserPagesHandlers(options.nativeSessionGateway,options.loginHandoff,options.nativePageGateway),...fileCenter.handlers,...createHumanBrowserHandlers(options.humanBrowser),...createBrowserLabHandlers(browserLab),...createBrowserPluginHandlers(browserPlugin,pluginDirectory),...createWordProjectionHandlers(wordProjection),...createPaintHandlers({dataDir,projectRoot,home:options.paintHome,documents:options.uwDocuments,onRuntime:options.hostCapabilities?.recordRuntime}),...createBrowserHandlers(options.browser),...createChatGptBrowserHandlers(options.chatGptBrowser),...createChromeBrowserHandlers(options.chromeBrowser),...createUwHandlers({uw:options.uw,pdf:options.uwPdf,adapter:{read:async(id,limit,query)=>options.codexServer?.hasSession(id)?options.codexServer.fileDetail(id):adapter.read(id,limit,query)},store,images:sessionImages}),...documentHandlers};
  const remoteReceipts=new RemoteReceipts(join(dataDir,'remote-receipts','mutations.sqlite'),{resultReader:createReceiptResultReader(options,officeDocuments),authorize:assertDocumentPrincipal});
  app.locals.remoteReceipts=remoteReceipts;
  let friendsService:FriendsService|undefined;
  const getFriends=()=>friendsService??=new FriendsService({directory:join(dataDir,'friends'),name:hostname(),projectRoot,onChange:options.friendsChanged});
  const friends=friendRoutes(getFriends);
  const accountOrigin=()=>computers.connectorIdentity()?.origin??options.publicAccess?.origin;
  const tripHostIdentity=()=>{
    const connector=computers.connectorIdentity();
    if(!connector?.basePath)return;
    const identity=options.roomInferenceDevice?.identity();
    return {registration:connector.origin+connector.basePath,
      accountId:identity&&connector.basePath==='/computers/'+identity.hostId?identity.accountId:undefined};
  };
  const keeper=brainKeeper(()=>options.roomInferenceDevice,()=>computers.connectorIdentity());
  const tripAssistant=options.modelService||options.tripAstra?createTripAssistant(options.modelService,fetch,options.tripAstra):undefined;
  const travelSettings=new TravelSettings(dataDir,undefined,keeper);
  const tripBackground=new TripBackground({
    host:()=>{
      const host=tripHostIdentity();
      // An offline archive can still be viewed, but cannot confer background consent.
      if(host&&!host.accountId)return;
      return {owner:host?'account:'+host.accountId:'local',binding:host?.registration??'local'};
    },
    plan:(owner,id)=>store.itinerary.savedPlan(owner,id),
    lookup:async(input,signal,owner,authorized)=>await travelSettings.run(cache=>{
      if(!authorized())throw Error('已停止追价。');
      return lookupTravel(input,signal,cache);
    },owner),
    records:()=>store.itinerary.personal,
    deliver:owner=>deliverPersonalAlerts(store.itinerary.personal,owner,options.notifications),
  });
  const personalMonitor=new PersonalMonitor(()=>store.itinerary.personal,()=>store.itinerary.hostArchive(tripHostIdentity()),options.chromeBrowser,owner=>deliverPersonalAlerts(store.itinerary.personal,owner,options.notifications));
  if(options.chromeBrowser||options.notifications)personalMonitor.start();
  app.locals.closePersonalMonitor=async()=>{await Promise.all([personalMonitor.close(),tripBackground.close()]);};
  const dispatchRemote=createRemoteDispatcher({
    'core.accountPortal':async(_call,context)=>{
      context.assertAuthorized();
      return {kind:'json',status:200,body:{origin:accountOrigin()??null}};
    },
    ...itineraryHandlers(()=>store.itinerary,session=>options.publicAccess?.accountIdentity(session)?.accountId,tripAssistant,tripHostIdentity,options.modelService&&createCollectionAssistant(options.modelService),{monitor:personalMonitor,assistant:options.modelService&&personalAssistant(options.modelService),notifications:options.notifications},travelSettings,()=>tripBackground.reconcile()),
    ...createCopilotHandlers(copilot),
    ...createFuelHandlers(accountOrigin,()=>computers.connectorIdentity()?.basePath?.slice('/computers/'.length)),'core.uploadDiagnostic':async(call,context)=>{context.assertAuthorized();const written=await uploadDiagnostics.write(uploadDiagnosticSchema.parse(call.body));context.assertAuthorized();return {kind:'json',status:written?204:503,body:written?undefined:{error:'上传诊断暂不可用。'}};},...createCodexServerHandlers(options.codexServer,sessionImages,(id,requestId)=>roomCoordinator?.humanInput(id,requestId),options.codexTeams),...createCoreHandlers({hostDisplayName:()=>computers.displayName(),options,applications,sessionImages,readSession,developerStatus,receipts:remoteReceipts}),...(roomMainsEnabled?createRoomCoordinatorHandlers(roomCoordinator,mailFlowAuthorization):{}),...createCodexHandlers(options,sessionImages,sessionSync,bridgeStatus,mirror,appWorkspace,pendingCounts,(id,requestId)=>roomCoordinator?.humanInput(id,requestId)),...createExtensionHandlers(options),...createClipboardHandlers(options.clipboard,true),...createFriendHandlers(getFriends),'core.health':async(_call,context)=>({kind:'json',status:200,body:{app:'mac-butler',version:'0.1.0',mode:context.accessMode,...(context.accessMode==='local'?await identity():{})}}),...executableHandlers(domainHandlers)},remoteReceipts);
  const executeRemote:ReturnType<typeof createRemoteDispatcher>=async(call,context)=>{
    if(desktopUpgradeBlocked(dataDir)&&call.operation!=='core.health')return {kind:'json',status:503,body:{error:'正在核对应用更新，暂不接受新操作。',code:'DESKTOP_UPDATING'}};
    upgradeActive++;try{return await dispatchRemote(call,context);}finally{upgradeActive--;}
  };
  app.locals.executeRemote=executeRemote;
  const operations=createRemoteSessionOperations(executeRemote);
  app.locals.sessionOperations=operations;
  const httpContext=(req:express.Request,res:express.Response):RemoteContext=>{
    const abort=new AbortController();res.on('close',()=>{if(!res.writableFinished)abort.abort();});
    // Remote pairing owns login windows only; it must not acquire public/direct receipt authority.
    const remoteSession=res.locals.accessMode==='remote'&&/^\/api\/browser\/(?:chatgpt|chrome|human|login|pages)(?:\/|$)/.test(req.path)?access.getSession(req.headers.cookie):null;
    const remoteConfig=remoteSession?access.remoteConfig():null;
    // Both halves of a spoken turn use the authenticated HTTP device. Preserve the original POST receipt key.
    const copilotPeer=req.path.startsWith('/api/copilot/') ? JSON.stringify([res.locals.accessMode,res.locals.accessMode==='public'?res.locals.publicSession?.id:res.locals.accessMode==='remote'?access.getSession(req.headers.cookie)?.id:'local',req.header('X-Butler-Preview')==='1']) : undefined;
    const editorRequest=req.path.startsWith('/api/onlyoffice/');
    const editorPrincipal=editorRequest&&res.locals.accessMode!=='public'
      ?{computerId:'local',origin:'local',sessionId:res.locals.accessMode==='remote'?'remote:'+access.getSession(req.headers.cookie)!.id:'local',preview:req.header('X-Butler-Preview')==='1'}
      :undefined;
    return {copilotPeer,publicSessionId:res.locals.accessMode==='public'?res.locals.publicSession.id:undefined,fileOwner:(res.locals.accessMode==='public'?'public:'+res.locals.publicSession.id:res.locals.accessMode==='remote'?'remote:'+access.getSession(req.headers.cookie)!.id:'local')+(req.header('X-Butler-Preview')==='1'?':preview':''),accessMode:res.locals.accessMode,...((editorRequest||req.path.startsWith('/api/clipboard/')||req.path.startsWith('/api/personal/')||req.path==='/api/collections'||req.path.startsWith('/api/collections/')||req.path==='/api/itinerary'||req.path.startsWith('/api/itinerary/')||req.method==='GET'||req.path.startsWith('/api/files')||req.header('X-Butler-Request-Id')||/^\/api\/browser-(?:lab|plugin)(?:\/|$)/.test(req.path)||/^\/api\/browser\/(?:chatgpt|chrome|human|login|pages)(?:\/|$)/.test(req.path))?{principal:editorPrincipal??directPrincipal(req,res)??undefined}:{}),...(remoteSession&&remoteConfig?{humanBrowserOwner:{kind:'paired' as const,computerId:remoteConfig.host,sessionId:remoteSession.id,origin:`https://${remoteConfig.host}`},chatGptBrowserOwner:{kind:'paired' as const,computerId:remoteConfig.host,sessionId:remoteSession.id,origin:`https://${remoteConfig.host}`}}:{}),csrfToken:res.locals.accessMode==='public'?res.locals.publicSession.csrfToken:token,signal:abort.signal,
      assertAuthorized(){
        const room=pairedRoomAuthority(res);
        if(room)room.assertAuthorized();
        else if(res.locals.accessMode==='public'&&!options.publicAccess?.getActiveSession(res.locals.publicSession?.id))throw Object.assign(Error('手机授权已失效，请刷新界面。'),{status:403});
        if(res.locals.accessMode==='remote'&&!access.getSession(req.headers.cookie))throw Object.assign(Error('手机授权已失效，请刷新界面。'),{status:403});
        if(req.header('X-Butler-Preview')==='1'&&!versions.status().enabled)throw Object.assign(Error('开发者预览已关闭。'),{status:409});
      }};
  };
  app.use('/_onlyoffice/session',onlyOfficeMachineRoutes(onlyOffice));
  app.use((req, res, next) => {
    const connection={host:req.headers.host,origin:req.headers.origin,remoteAddress:req.socket.remoteAddress,headers:req.headers,method:req.method};
    const mode=isPublicRequest(req) ? options.publicAccess?.classify(connection)??'denied' : access.classify(connection);
    if(mode==='denied')return res.status(403).json({error:'此连接未获授权，请使用主机提供的手机地址。',code:'CONNECTION_REJECTED'});
    res.locals.accessMode=mode;
    if(req.header('X-Butler-Preview')==='1'&&!versions.allowed)return res.status(403).json({error:'当前主机不提供开发入口。'});
    if(req.header('X-Butler-Preview')==='1'&&!versions.status().enabled)return res.status(409).json({error:'开发者预览已关闭。'});
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    let framePolicy='';
    if(req.method==='GET'&&(!req.path.split('/').at(-1)?.includes('.')||req.path.endsWith('/index.html'))&&!req.path.startsWith('/api/')){
      try{
        const config=editorConfig();
        if(config)framePolicy="; frame-src 'self' "+new URL(config.publicUrl).origin;
      }catch{/* Invalid optional engine settings do not prevent the workbench from loading. */}
    }
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self' blob:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'"+framePolicy);
    const paintHeaders=officeAssetHeaders(req.path)??paintAssetHeaders(req.path);if(paintHeaders)for(const [key,value] of Object.entries(paintHeaders))res.setHeader(key,value);
    if (req.path.startsWith('/api/')) res.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.use(pairedRoomMiddleware({publicAccess:options.publicAccess,scope:()=>{
    if(!options.workspace||!computerScope())return null;
    const directory=options.workspace.directory();const rooms=directory.projects.filter(project=>project.collaboration===true);
    return {roomIds:rooms.map(project=>project.id),roomNames:rooms.map(project=>project.name),sessions:directory.sessions,threadRevision:options.directoryThreadRevision};
  },assertAttachment:(id,threadId)=>codexImages.assertSession(id,threadId),sessionImageOwner:id=>sessionImages.owner(id)}));
  app.use((req,res,next)=>{if(!['/api/paired-room-grants','/api/paired-room-grants/revoke','/api/paired-room-grants/capabilities'].includes(req.path))return next();void handlePairedRoomGrant(req,res,{publicAccess:options.publicAccess,connector:()=>computers.connectorIdentity(),receiverPolicyReady:()=>!!options.workspace&&!!computerScope()}).then(handled=>{if(!handled)next();},next);});
  // Provider redirects cannot carry our pairing token. Only a live, one-use
  // OAuth state can enter this callback; it rechecks the initiating owner.
  app.use((req,res,next)=>{if(!options.mailOAuth?.handleRemoteCallback(req,res))next();});
  // Scoped MCP clients authenticate independently, after connection classification.
  app.use('/api/chatgpt-bridge/mcp',chatGptMcpRoute(options.orchestration?.smart?.chatgpt));
  app.use('/api/gpt-plan-local/mcp',planMcpRoute(options.gptPlans));
  app.use((req,res,next)=>{if(!['/api/account-grants','/api/account-grants/revoke'].includes(req.path))return next();void handleAccountGrant(req,res,{publicAccess:options.publicAccess,connector:()=>computers.connectorIdentity()}).then(handled=>{if(!handled)next();},next);});
  const expertSession=(id:string)=>{const modern=options.codexServer?.directory().sessions.find(s=>s.id===id);if(modern)return {id:modern.id,title:modern.title,cwd:modern.cwd,nativeThreadId:modern.id};return options.workspace?.getSession(id)??null;};
  const brainExperts=new BrainExpertService({dataDir,session:expertSession,sessions:()=>{const sessions=options.workspace?.directory().sessions??[],modern=options.codexServer?.directory().sessions??[];return [...sessions,...modern.map(s=>({id:s.id,title:s.title,cwd:s.cwd,nativeThreadId:s.id}))];},models:()=>options.modelService?.configured()?options.modelService.publicSettings(false).modelService?.models??[]:[],connection:model=>{if(!options.modelService)throw Object.assign(Error('请先配置主机模型。'),{status:503});return options.modelService.authorizedSnapshot(model);},artifact:async(sessionId,name,text,requestId)=>{const session=expertSession(sessionId);if(!session?.nativeThreadId||!options.uwDocuments)throw Object.assign(Error('接收 Session 或文件存储尚未就绪。'),{status:409});const document=await options.uwDocuments.createText(session.nativeThreadId,{requestId,name,text});return {id:document.id,name};},hub:(operation,input,signal)=>{const connector=computers.connectorIdentity();if(!connector)throw Object.assign(Error('主机尚未接入云端。'),{status:503});return requestExpertHub(connector,operation,input,signal);}});
  app.post('/api/account-brain/clipboard',board.receive);
  if(options.modelService)app.post('/api/account-brain/account-model',accountModelHost({
    service:options.modelService,publicAccess:options.publicAccess,connector:()=>computers.connectorIdentity(),
  }));
  const brainMessages=new BrainMessages({dataDir,ownerSessions:options.ownerSessions,inference:options.ownerInference,experts:brainExperts,gptAccount:()=>{if(options.codexAccount)return options.codexAccount.read();if(options.codexServer)return options.codexServer.account();throw Object.assign(Error('GPT 账号暂未连接。'),{status:503});}});app.locals.closeBrainMessages=()=>brainMessages.close();
  app.use((req,res,next)=>{if(req.path!=='/api/account-brain')return next();void handleBrainMessageRpc(req,res,{service:brainMessages,publicAccess:options.publicAccess,connector:()=>computers.connectorIdentity()}).then(handled=>{if(!handled)next();},next);});
  const sharedSpaces=mspaceShareRoutes({dataDir,projectRoot,documents:options.uwDocuments,publicBase:options.publicAccess?options.publicAccess.origin+options.publicAccess.basePath:undefined});
  app.locals.closeMspaceShares=sharedSpaces.close;
  app.use('/mspace',sharedSpaces.guests);
  app.use('/spaces',webSpaceGuestRoutes(webSpaces,projectRoot));
  const sponsored=sponsoredAgentRoutes({dataDir,projectRoot,publicBase:options.publicAccess?options.publicAccess.origin+options.publicAccess.basePath:undefined,linkBase:async()=>computers.status().mobileUrl??null});
  app.locals.closeSponsoredAgents=sponsored.close;
  app.use('/agent-share',sponsored.guests);
  app.locals.closeFriends=()=>friendsService?.close();
  app.use('/friend-link',friends.peer);
  app.use((req,res,next)=>{
    if(res.locals.accessMode!=='public')return next();
    if(pairedRoomAuthority(res))return next(); // Already authenticated, scoped and CSRF checked above.
    if(!isAllowedPublicRequest(req.method,req.path))return res.status(403).json({error:'此操作仅限在主机上使用。',code:'PUBLIC_ROUTE_DENIED'});
    if(!/^\/api(?:\/|$)/i.test(req.path)||isPublicPairingRoute(req.method,req.path))return next();
    const session=options.publicAccess!.getSession(req.headers.cookie);
    if(!session)return res.status(401).json({error:'请先使用主机提供的邀请链接配对。',code:'PAIRING_REQUIRED'});
    res.locals.publicSession=session;
    if(!['GET','HEAD'].includes(req.method)&&!tokenMatches(req.header('X-Butler-Token'),session.csrfToken))return res.status(403).json({error:'手机授权已失效，请刷新界面。'});
    if(req.path==='/api/bootstrap') {
      const renewed=options.publicAccess!.renewSessionCookie(req.headers.cookie);
      if(renewed)res.setHeader('Set-Cookie',renewed);
    }
    next();
  });
  app.use(connectionDiagnostics.observe);
  app.use(createResponseCompression());
  app.use('/api',publicRoutes(options.publicAccess,value=>tokenMatches(value,token),()=>{app.locals.directManager?.closeInvalid();browserLab.closeInvalid();browserPlugin.closeInvalid();roomCoordinator?.revoke();options.onPublicRevoke?.();},async()=>computers.status().mobileUrl??null));
  app.use('/api/mobile',mobileRoutes(access,options.mobileNetwork,value=>tokenMatches(value,token),()=>{roomCoordinator?.revoke();options.onMobileRevoke?.();}));
  app.use(uploadDiagnostics.observeUploads);
  app.use((req,res,next)=>{
    if(req.path.startsWith('/api/')&&res.locals.accessMode==='remote'){const session=access.getSession(req.headers.cookie);if(!session)return res.status(401).json({error:'请先与云舱配对。',code:'PAIRING_REQUIRED'});res.locals.mobileSession=session;}
    if (res.locals.accessMode !== 'public' && !['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !tokenMatches(req.header('X-Butler-Token'), token)) return res.status(403).json({ error: '本机授权已失效，请刷新界面。' });
    next();
  });
  async function brainProof(res:express.Response){
    const access=options.publicAccess,session=res.locals.publicSession;
    const identity=access?.accountIdentity(session?.id);
    if(res.locals.accessMode!=='public'||!identity||!session||pairedRoomAuthority(res))return undefined;
    const directory=await options.roomInferenceDevice?.registeredBrain();
    const connector=computers.connectorIdentity(),current=access!.accountIdentity(session.id);
    if(!directory||directory.accountId!==identity.accountId||directory.hostId!==directory.brainId||
         connector?.basePath!=='/computers/'+directory.hostId||connector.origin!==access!.origin||
         current?.accountId!==identity.accountId||current.sessionId!==identity.sessionId)return undefined;
    return {accountId:identity.accountId,brainId:directory.hostId,sessionId:identity.sessionId,csrfToken:session.csrfToken};
  }
  app.use('/api/office-preview',officePreviewRoutes(brainProof));
  if(options.modelService)app.use('/api/credentials/model-setup',modelSetupRoutes(options.modelService,async(req,res)=>{
    const context=httpContext(req,res),proof=await brainProof(res);
    if(!proof)return;
    const assertAuthorized=()=>{
      context.assertAuthorized();
      const access=options.publicAccess,identity=access?.accountIdentity(res.locals.publicSession?.id);
      const connector=computers.connectorIdentity();
      if(context.signal.aborted||pairedRoomAuthority(res)||identity?.accountId!==proof.accountId||
         identity.sessionId!==proof.sessionId||connector?.basePath!=='/computers/'+proof.brainId||connector.origin!==access?.origin)
        throw Object.assign(Error('主机授权已过期。'),{status:403});
    };
    return {proof,assertAuthorized,matchesSigner:key=>getCredentialVault().matchesModelSigner(proof,key)};
  },options.onChange));
  // An authorization may wait for an online keeper check while the local
  // password is replaced. Do not let that request outlive the replacement.
  let changingHostPassword=false,hostPasswordRevision=0;
  const checkHostPassword=(revision:number)=>{
    if(changingHostPassword||revision!==hostPasswordRevision)
      throw Object.assign(Error('主机解锁设置已变化，请刷新后重新授权。'),{status:409});
  };
  // A desktop suggestion can reuse the GET's CSRF token for a short time.
  // Its list request names the exact account session in the strict body,
  // so a proxy dropping an opt-in header cannot remove this check.
  const hostPasswordCall=z.union([
    webPasswordCall.extend({sessionId:z.string().uuid().optional()})
      .refine(call=>!call.sessionId||call.operation.action==='list'),
    webPasswordCall.extend({sessionId:z.string().uuid(),operation:agentAccessOperation}),
  ]);
  app.route('/api/credentials/website-passwords').all(async(req,res,next)=>{
    res.setHeader('Cache-Control','no-store');
    if(req.method!=='GET'&&req.method!=='POST')return res.sendStatus(405);
    try{
      const passwordRevision=hostPasswordRevision;
      const proof=await brainProof(res);
      if(!proof)return res.sendStatus(403);
      if(req.method==='GET'){
        if(req.header('X-Cloustra-Password-Read')!=='1')return res.json(proof);
        const status=await brainMessages.dispatch(proof.accountId,proof.brainId,'website-passwords',{action:'status'});
        return res.json({...proof,listSession:true,status});
      }
      res.locals.passwordBrain={accountId:proof.accountId,brainId:proof.brainId,sessionId:proof.sessionId,passwordRevision};
      next();
    }catch{return res.status(503).json({error:'主机身份暂时无法核对。'});}
  }).post(express.json({limit:'8kb',inflate:false}),async(req,res)=>{
    const call=hostPasswordCall.safeParse(req.body),brain=res.locals.passwordBrain;
    if(!call.success)return res.sendStatus(400);
    const current=options.publicAccess?.accountIdentity(res.locals.publicSession.id);
    if(call.data.binding.accountId!==brain.accountId||call.data.binding.brainId!==brain.brainId||
      current?.accountId!==brain.accountId||current?.sessionId!==brain.sessionId||
      call.data.sessionId!==undefined&&call.data.sessionId!==brain.sessionId)return res.sendStatus(403);
    if(call.data.operation.action==='agent-access'){
      // Only a live account grant can enter this branch. The vault checks
      // the keeper independently and rechecks this grant before committing.
      const context=httpContext(req,res),id=res.locals.publicSession.id;
      const assertAuthorized=()=>{
        context.assertAuthorized();
        checkHostPassword(brain.passwordRevision);
        const access=options.publicAccess,identity=access?.accountIdentity(id);
        const connector=computers.connectorIdentity();
        if(context.signal.aborted||identity?.accountId!==brain.accountId||identity?.sessionId!==brain.sessionId||
          connector?.basePath!=='/computers/'+brain.brainId||connector.origin!==access?.origin)
          throw Object.assign(Error('主机授权已过期。'),{status:403});
      };
      try{
        assertAuthorized();
        const result=await getCredentialVault().agentAccess(call.data.binding,brain.sessionId,call.data.operation.input,assertAuthorized);
        assertAuthorized();
        return res.json(result);
      }catch(error){
        const status=error instanceof z.ZodError?400:(error as {status?:number})?.status;
        return res.sendStatus(status&&[400,403,409,429].includes(status)?status:503);
      }
    }
    res.json(await brainMessages.dispatch(brain.accountId,brain.brainId,'website-passwords',call.data.operation));
  });
  app.post('/api/device-name',express.json({limit:'2kb',inflate:false}),(req,res)=>{
    if(res.locals.accessMode!=='local'&&!(res.locals.accessMode==='public'&&options.publicAccess?.accountIdentity(res.locals.publicSession?.id))){
      return res.status(403).json({error:'请在本机或已登录的设备账号中修改名称。'});
    }
    const result=computers.setDisplayName(req.body);
    options.onChange?.();res.json(result);
  });
  if(options.phonePlanner){
    const phones=new PhoneDevices(join(dataDir,'account-phones.sqlite'),options.phonePlanner);
    app.use('/api/phone-devices',phoneRoutes(phones,options.publicAccess,()=>computers.displayName()));
    app.locals.closePhoneDevices=()=>phones.close();
  }
  const hostScreen=options.hostScreen??new HostScreenService({native:hostScreenNative()});
  const hostAuthority=(req:express.Request,res:express.Response)=>({owner:res.locals.accessMode==='public'?'public:'+res.locals.publicSession.id:res.locals.accessMode==='remote'?'remote:'+access.getSession(req.headers.cookie)!.id:'local',authorize:httpContext(req,res).assertAuthorized});
  let credentialVault=options.credentialVault;
  const getCredentialVault=()=>credentialVault??=new CredentialVaultService({requireKeeper:keeper.requireKeeper,native:hostCredentialVault(dataDir),hostScreen,dataDir});
  app.use('/api/host-screen',hostScreenRoutes(hostScreen,hostAuthority,{
    async hostUnlockCheck(){
      const revision=hostPasswordRevision;
      checkHostPassword(revision);
      const check=await getCredentialVault().hostUnlockCheck();
      return ()=>{checkHostPassword(revision);check();};
    },
    async changePassword(work){
      checkHostPassword(hostPasswordRevision);
      changingHostPassword=true;
      try{
        const policy=getCredentialVault().control.access;
        policy.disableHost();
        try{return await work();}finally{policy.disableHost();}
      }finally{
        hostPasswordRevision++;
        changingHostPassword=false;
      }
    },
  }));
  const credentialAuthority=(req:express.Request,res:express.Response)=>({
    ...hostAuthority(req,res),
    matchesKeeper:(binding:string)=>{
      if(res.locals.accessMode!=='public')return true;
      const identity=options.publicAccess?.accountIdentity(res.locals.publicSession?.id);
      return !!identity&&!pairedRoomAuthority(res)&&identity.accountId===JSON.parse(binding)[0];
    }
  });
  app.use('/api/travel-sources',travelSourceRoutes(travelSettings));
  app.post('/api/itinerary/background',express.json({limit:'512b',inflate:false}),(req,res)=>{
    if(res.locals.accessMode!=='local')return res.status(403).json({error:'请在授权主机管理后台追价。'});
    return res.json(tripBackground.request(req.body));
  });
  app.use('/api/credentials',credentialVaultRoutes(()=>{const service=getCredentialVault();service.control.resolveProject=sessionId=>{const session=options.workspace?.getSession(sessionId);return session&&!session.archived?session.projectId:null;};service.control.validateScope=(projectId,sessionId)=>{const session=options.workspace?.getSession(sessionId);return !!session&&!session.archived&&session.projectId===projectId;};return service;},credentialAuthority));
  app.locals.closeCredentialVault=()=>{if(!options.credentialVault)credentialVault?.close();};
  if(options.modelService){
    app.use('/api/model-service',modelServiceRoutes(options.modelService,options.onChange));
    const social=socialAgentRoutes({dataDir,connection:()=>options.modelService!.textConnection('social'),configured:()=>options.modelService!.textAvailable('social'),modelName:()=>options.modelService!.defaultModel()});
    app.use('/api/social-agent',social.router);app.locals.closeSocialAgent=social.close;
  }
  app.get('/api/web-spaces/:spaceId/files/:fileId',async(req,res)=>{const context=httpContext(req,res);await sendSpaceFile(webSpaces,req.params.spaceId,req.params.fileId,req,res,context.assertAuthorized,req.query.preview==='1');});
  const httpContracts=REMOTE_CONTRACTS.filter(contract=>!contract.path.includes('/documents')||!!options.uwDocuments);
  bindRemoteHttp(app,executeRemote,httpContext,httpContracts.filter(contract=>contract.method==='GET'));
  app.use(domainRouter(domainHandlers,REMOTE_CONTRACTS.filter(c=>c.bodyKind==='binary'&&!c.operation.startsWith('core.')),'',httpContext,remoteReceipts));
  if(options.agents)app.use('/api',agentRoutes(options.agents,access,{model:()=>options.modelService?.defaultModel()??store.getModel(),configured:()=>options.modelService?.configured()??options.credentialConfigured,onChange:options.onChange}));
  app.use('/api/computers',computerRoutes(computers,options.onSetupRestart?()=>{
    const release=beginSetupRestart(dataDir,Math.max(0,upgradeActive-1)+Number(versions.busy)+officeComponents.busy+directTransfers.activeOperations+(options.activeNativeNetworkStreams?.()??0));
    try{options.onSetupRestart!();}catch(error){release();throw error;}
  }:undefined,()=>options.roomInferenceDevice?.accountLinked()));
  app.use('/api/office-components',officeComponentRoutes(officeComponents));
  app.use('/api/desktop-updates',desktopUpdateRoutes({projectRoot,dataDir,token,connector:()=>computers.connectorIdentity(),active:()=>upgradeActive+Number(versions.busy)+officeComponents.busy,...(process.platform==='win32'&&options.codexSync?.idleReceiptsForUpdate?{idleReceipts:()=>options.codexSync!.idleReceiptsForUpdate!()}: {})}));
  app.use('/api/developer',developerRoutes(versions,computers,()=>{app.locals.directManager?.closeInvalid();app.locals.closePreviewSockets?.();browserLab.closeInvalid();browserPlugin.closeInvalid();},false));
  const uploadTransfers = new UploadTransfers({dataDir, store, codexImages});
  const finalizeCoreUpload=createCoreUploadFinalizer(options,codexImages,uploadTransfers),finalizeDomainUpload=createDomainUploadFinalizer(domainHandlers,remoteReceipts);
  const finalizeRemoteUpload:import('./remote/types.js').FinalizeRemoteUpload=(call,bytes,context)=>call.operation.startsWith('core.')?finalizeCoreUpload(call,bytes,context):finalizeDomainUpload(call,bytes,context);
  app.locals.finalizeRemoteUpload=finalizeRemoteUpload;
  const finalizeRemoteStagedUpload=createStagedUploadFinalizer(finalizeRemoteUpload);
  app.locals.finalizeRemoteStagedUpload=finalizeRemoteStagedUpload;
  const directTransfers=new DirectTransfers({dataDir,
    assertAvailable:()=>{if(desktopUpgradeBlocked(dataDir))throw Object.assign(Error('正在启用连接或更新应用，请稍候。'),{status:503});},
    finalize:(call,source,context)=>call.operation.startsWith('core.')
      ?uploadTransfers.withDirectFinalizer(call.query.uploadId,()=>finalizeRemoteStagedUpload(call,source,context))
      :finalizeRemoteStagedUpload(call,source,context),
    assertUploadAvailable:id=>uploadTransfers.assertDirectAvailable(id),
    resolveFile:async(call,context)=>{const result=await executeRemote(call,context);if(result.kind!=='file')throw Object.assign(Error('文件暂不可用。'),{status:result.status>=400?result.status:409});return result.file;},
    lookupReceipt:async(call,context,content)=>{
      context.assertAuthorized();context.signal.throwIfAborted();if(!context.principal)throw Object.assign(Error('需要配对主体。'),{status:403});
      if(call.operation==='clipboard.boardUpload')return board.lookup(call,context,content.sha256);
      if(call.operation==='files.upload'||call.operation==='fileSync.block')return fileCenter.lookupUpload(call,context,content);
      if(call.operation==='core.uploadAttachment'||call.operation==='core.uploadCodexImage'){
        const attachment=store.getUploadReceipt(call.query.uploadId,call.operation==='core.uploadCodexImage'?'codex-images':'attachments');
        if(attachment&&call.operation==='core.uploadCodexImage')await codexImages.assertSession(attachment.id,call.query.threadId);return attachment?{status:201,body:attachment}:undefined;
      }
      if(call.operation==='documents.postCodexSessionsByThreadIdDocumentsByDocIdNative'){
        const {requestId,revision}=nativeSaveQuery.parse(call.query);
        const saved=isLibraryWorkspace(call.params.threadId)
          ?await libraryDocuments?.lookupNative(libraryOwner(context),call.params.docId,{requestId,revision},content)
          :await (isOfficeWorkspace(call.params.threadId)?officeDocuments:options.uwDocuments)?.lookupNativeSave(call.params.threadId,call.params.docId,{requestId,revision},content);
        return saved?{status:200,body:saved}:undefined;
      }
      const result=await remoteReceipts.lookupUpload(context.principal,call,content);
      if(result.kind!=='json'||result.body&&typeof result.body==='object'&&'reconcileRequired' in result.body)return undefined;
      return {status:result.status,body:result.body};
    },
  });
  uploadTransfers.setDirectClaims(id=>directTransfers.hasUploadClaim(id));
  app.locals.directTransfers=directTransfers;
  app.use('/api/download-transfers',downloadTransferRoutes(directTransfers,(req,res)=>{
    const context=httpContext(req,res),mode=context.accessMode;
    const principal=mode==='public'?directPrincipal(req,res):{computerId:'local',sessionId:mode==='remote'?'remote:'+access.getSession(req.headers.cookie)!.id:'local',origin:'local',preview:req.header('X-Butler-Preview')==='1'};
    if(!principal)throw Object.assign(Error('下载授权已失效，请刷新。'),{status:403});
    return {...context,principal};
  }));
  app.locals.closeUploadTransfers=async()=>{await app.locals.closePersonalMonitor();directTransfers.close();uploadTransfers.close();remoteReceipts.close();return fileCenter.close();};
  app.use('/api/upload-transfers', uploadTransferRoutes(uploadTransfers, (request, response) => response.locals.accessMode === 'public'
    ? response.locals.publicSession?.id ?? null : response.locals.accessMode === 'remote'
      ? access.getSession(request.headers.cookie)?.id ?? null : 'local'));
  const computerScope=():string|null=>{
    try {
      const publicAccess=options.publicAccess;if(!publicAccess?.basePath)return null;
      const id=z.string().uuid().parse(publicAccess.basePath.slice('/computers/'.length));
      const status=computers.status();
      return status.configured&&status.origin===publicAccess.origin&&status.url===`${publicAccess.origin}${publicAccess.basePath}/`?id:null;
    } catch {return null;}
  };
  app.locals.fileSocketPrincipal=(auth:{sessionId?:string;publicSessionId?:string},preview:boolean):DirectPrincipal|null=>{
    if(auth.publicSessionId){const computerId=computerScope();return computerId&&options.publicAccess?.getActiveSession(auth.publicSessionId)?{computerId,sessionId:auth.publicSessionId,origin:options.publicAccess.origin,preview}:null;}
    if(auth.sessionId&&!access.isSessionValid(auth.sessionId))return null;
    return {computerId:'local',sessionId:auth.sessionId?'remote:'+auth.sessionId:'local',origin:'local',preview};
  };
  // Match chromeBrowserOwner's HTTP authority exactly; sockets never accept an owner from the client.
  app.locals.browserSocketOwner=(auth:{sessionId?:string;publicSessionId?:string}):import('../shared/chrome-browser.js').BrowserOwner|undefined=>{
    if(auth.publicSessionId){const computerId=computerScope();if(computerId&&options.publicAccess?.isSessionValid(auth.publicSessionId))return {kind:'paired',computerId,sessionId:auth.publicSessionId,origin:options.publicAccess.origin};return;}
    if(auth.sessionId){const config=access.remoteConfig();if(config&&access.isSessionValid(auth.sessionId))return {kind:'paired',computerId:config.host,sessionId:auth.sessionId,origin:`https://${config.host}`};return;}
    return {kind:'local'};
  };
  const directStatus=readDirectConfigStatus(dataDir);
  const directManager=new DirectManager({config:directStatus.config,reason:directStatus.reason,workerFactory:callbacks=>createDiagnosedDirectWorker(dataDir,callbacks,options.directWorkerFactory),execute:operations.execute,
    business:{execute:executeRemote,transfers:directTransfers,verification:options.bindVerification,browser:options.bindBrowser,nativeNetwork:options.bindNativeNetwork,logout:principal=>{options.publicAccess!.revoke(principal.sessionId);browserLab.closeInvalid();browserPlugin.closeInvalid();roomCoordinator?.revoke();options.onPublicRevoke?.();}},
    authorize:principal=>{
      if(desktopUpgradeBlocked(dataDir))return null;
      if(computerScope()!==principal.computerId||principal.origin!==options.publicAccess?.origin||(principal.preview&&!versions.status().enabled))return null;
      return options.publicAccess.getActiveSession(principal.sessionId);
    },
  });
  app.locals.directManager=directManager;
  app.use('/api/notifications',notificationRoutes({service:options.notifications,computerId:computerScope,owner:(req,res)=>res.locals.accessMode==='public'?res.locals.publicSession?.id?'public:'+res.locals.publicSession.id:null:res.locals.accessMode==='remote'?access.getSession(req.headers.cookie)?.id?'remote:'+access.getSession(req.headers.cookie)!.id:null:res.locals.accessMode==='local'?'local':null}));
  const directPrincipal=(_req:express.Request,res:express.Response):DirectPrincipal|null=>{
    const computerId=computerScope(),session=res.locals.publicSession;
    const room=pairedRoomAuthority(res);
    if(room&&computerId&&options.publicAccess){room.assertAuthorized();return {computerId,sessionId:room.receiptOwner,origin:options.publicAccess.origin,preview:_req.header('X-Butler-Preview')==='1'};}
    if(res.locals.accessMode!=='public'||!session||!computerId||!options.publicAccess?.getActiveSession(session.id))return null;
    return {computerId,sessionId:session.id,origin:options.publicAccess.origin,preview:_req.header('X-Butler-Preview')==='1'};
  };
  app.get('/api/upload-receipts/:id', async (req, res) => {
    const id = z.string().uuid().parse(req.params.id).toLowerCase();
    const {kind,threadId} = z.object({kind:z.enum(['codex-images','attachments']),threadId:z.string().uuid().optional()}).strict().parse(req.query);
    const attachment = store.getUploadReceipt(id, kind);
    if (!attachment) return res.status(404).json({error:'尚未找到此上传的保存结果。'});
    if(kind==='codex-images')await codexImages.assertSession(attachment.id,threadId);res.json({status:'complete', attachment});
  });
  const receiveUpload=(image:boolean)=>async(req:express.Request,res:express.Response)=>{
    const uploadId=z.string().uuid().optional().parse(req.header('X-Butler-Upload-Id'))?.toLowerCase();
    if(uploadId&&store.hasUploadReceipt(uploadId))return res.status(409).json({error:'此上传编号已使用，请查询原上传结果。'});
    if(!Buffer.isBuffer(req.body)||!req.body.length)return res.status(400).json({error:image?'请选择要发送的图片。':'附件为空。'});
    let name:string;
    try{name=decodeURIComponent(req.header('X-File-Name')??(image?'图片':'attachment'));}
    catch{return res.status(400).json({error:image?'图片文件名格式不正确。':'附件文件名格式不正确。'});}
    const result=await finalizeRemoteUpload({operation:image?'core.uploadCodexImage':'core.uploadAttachment',params:{},query:{...(image&&req.query.threadId?{threadId:z.string().uuid().parse(req.query.threadId)}:{}),name,mime:(req.header('Content-Type')??'application/octet-stream').split(';')[0].slice(0,100),...(uploadId?{uploadId}:{})}},req.body,httpContext(req,res));
    res.status(result.status).json(result.body);
  };
  app.post('/api/codex-images',express.raw({type:()=>true,limit:MAX_CODEX_IMAGE_BYTES}),receiveUpload(true));
  app.post('/api/attachments',express.raw({type:()=>true,limit:100*1024*1024}),receiveUpload(false));
  const jevShadow=new JevShadow(join(dataDir,'jev-shadow'),options.jevShadow);
  app.locals.closeJevShadow=()=>jevShadow.close();
  const acceptance=new AcceptanceService(join(dataDir,'acceptance'),acceptanceBackend({orchestration:options.orchestration,code:options.codeProduct,plans:options.gptPlans,superagent:options.superagent}),jevShadow.enabled?view=>jevShadow.observeEvidence(view):undefined);
  app.locals.acceptance=acceptance;
  const agentFileManager=options.uwDocuments?new FileManager(options.uwDocuments,undefined,{settingsPath:join(dataDir,'file-manager.json'),registeredOnly:true}):undefined;
  const taskFiles=new AgentFileLibrary(agentFileManager,join(dataDir,'agent-files'),{
    onRuntime:options.hostCapabilities?.recordRuntime,
    python:process.env.UW_PDF_PYTHON??resolve(dataDir,'pdf-editor-venv/bin/python'),scripts:import.meta.url.endsWith('.ts')?join(projectRoot,'scripts'):resolve(import.meta.dirname,'../document-workers'),
  },fileCenter.library);
  app.use('/api/agent-tasks',agentTaskRoutes(new TaskFacade({orchestration:options.orchestration,code:options.codeProduct,plans:options.gptPlans,superagent:options.superagent},acceptance,()=>app.locals.syncAcceptance?.(),join(dataDir,'agent-task-archives.json'),taskFiles),jevShadow));
  app.use('/api/orchestration/acceptance',acceptanceRoutes(acceptance,()=>app.locals.syncAcceptance?.()));
  app.use('/api/orchestration',acceptanceGate(acceptance,()=>app.locals.syncAcceptance?.()));
  app.use('/api/orchestration/code',codeProductRoutes(options.codeProduct));
  app.use('/api/orchestration/superagent',superagentRoutes(options.superagent));
  app.use('/api/orchestration/plans',gptPlanRoutes(options.gptPlans,options.gptPlanBridge));
  app.use('/api/orchestration',orchestrationRoutes(options.orchestration,{code:options.codeProduct,plans:options.gptPlans,superagent:options.superagent}));
  app.use('/api/upload-diagnostics',express.json({limit:'4kb',inflate:false}));
  app.use(['/api/host/recheck','/api/host/codex-connection','/api/host/antigravity-sidecar','/api/host/antigravity-open','/api/host/antigravity-read-request','/api/host/antigravity-guide'],express.json({limit:'1kb',inflate:false}));
  app.use('/api/clipboard',express.json({limit:CLIPBOARD_JSON_LIMIT,inflate:false}));
  app.use(express.json({ limit: '512kb' }));
  const searchModels=options.modelService;
  app.use('/api/unified-search', unifiedSearchRoutes(searchModels?{
    planner:createFileSearchPlanner({dataDir,connection:()=>searchModels.textConnection('file-search')}),
    plannerAvailable:()=>searchModels.textAvailable('file-search'),
  }:{}));
  // Invitations are created only through the existing owner and CSRF gate.
  app.use('/api/mspace-shares',(req,res,next)=>res.locals.accessMode==='local'?next():res.status(403).json({error:'请在主机本地发送或管理试验版共享空间。'}),sharedSpaces.owners);
  app.use('/api/agent-shares',(req,res,next)=>res.locals.accessMode==='local'?next():res.status(403).json({error:'请在提供方主机管理 agent 邀请。'}),sponsored.owners);
  bindRemoteHttp(app,executeRemote,httpContext,httpContracts.filter(contract=>contract.method!=='GET'));
  app.use('/api/direct',directRoutes(directManager,directPrincipal));

  app.post('/api/host/files/reveal',express.json({limit:'16kb',inflate:false}),async(req,res)=>{
    if(res.locals.accessMode!=='local')return res.status(403).json({error:'仅可在文件所在的主机上定位文件。'});
    if(!options.uwDocuments)return res.status(503).json({error:'文件服务暂不可用。'});
    const {path}=z.object({path:z.string().max(8192).refine(path=>safeSearchPathSyntax(path))}).strict().parse(req.body);
    const file=await UwDocuments.locateFile(path);
    await dispatchSearchAction('reveal',file,AbortSignal.timeout(10000));
    res.json({ok:true});
  });
  app.post('/api/host/recheck',express.json({limit:'1kb',inflate:false}),async(req,res)=>{if(res.locals.accessMode!=='local')return res.status(403).json({error:'请在本机重新检测。'});if(!options.hostCapabilities)return res.status(503).json({error:'本机检测尚未就绪。'});z.object({}).strict().parse(req.body);await options.hostCapabilities.prepare(true);res.json(await options.hostCapabilities.report());});
  app.post('/api/host/antigravity-guide',(req,res)=>{
    if(res.locals.accessMode!=='local')return res.status(403).json({error:'请在本机管理 Antigravity 连接。'});
    const {request}=z.object({request:z.enum(['add-global-read-only-guide','add-global-browser-tools'])}).strict().parse(req.body);
    try{res.json(request==='add-global-browser-tools'?registerAntigravityBrowser(dataDir):registerAntigravityGuide());}
    catch{res.status(409).json({error:'无法确认产品词表设置。请检查云舱版本、目录权限和已有的 MCP 配置。'});}
  });
  app.post('/api/host/antigravity-read-request',async(req,res)=>{
    if(res.locals.accessMode!=='local')return res.status(403).json({error:'请在本机管理 Antigravity 连接。'});
    z.object({request:z.literal('read-all-files')}).strict().parse(req.body);
    try{res.json(requestAntigravityReadAccess());}
    catch{res.status(409).json({error:'无法确认连接设置。请检查云舱版本、目录权限和已有配置。'});}
  });
  app.post('/api/host/antigravity-open',async(req,res)=>{
    if(res.locals.accessMode!=='local')return res.status(403).json({error:'请在本机管理 Antigravity 连接。'});
    z.object({}).strict().parse(req.body);
    try{await openDesktopApp('Antigravity');res.json({ok:true});}
    catch{res.status(409).json({error:'请手动打开 Antigravity。'});}
  });
  app.get('/api/host/antigravity-setup',(_req,res)=>{
    if(res.locals.accessMode!=='local')return res.status(403).json({error:'请在本机管理 Antigravity 连接。'});
    res.set('Cache-Control','no-store').json({configured:antigravityBundleConfigured(dataDir)});
  });
  app.post('/api/host/antigravity-sidecar',async(req,res)=>{
    if(res.locals.accessMode!=='local')return res.status(403).json({error:'请在本机管理 Antigravity 连接。'});
    const {projectId,request}=z.object({projectId:z.string().uuid().optional(),
      request:z.enum(['connect-with-browser-review','connect-all','configure-connected']).optional()}).strict().parse(req.body);
    const bundle=request==='connect-all'||request==='configure-connected';
    if(bundle&&projectId)return res.status(400).json({error:'请在本机管理 Antigravity 连接。'});
    const room=projectId&&options.workspace?.getProject(projectId);
    if(projectId&&(!room||room.id!==projectId||room.systemGroup||room.collaboration||
      options.workspace?.displayProjectId(projectId)!==projectId))return res.status(409).json({error:'请在普通项目房间中关联会话。'});
    try{res.json(await connectAntigravity({room:room&&room.roots.length===1?room.roots[0]:undefined,
      ...(bundle?{browser:{dataDir,bundle:true},background:request==='configure-connected'}:
        request==='connect-with-browser-review'?{browser:{dataDir}}:{})}));}
    catch{res.status(409).json({error:'无法确认 Sidecar 配置。请检查本机的云舱版本、目录权限和已有配置。'});}
  });
  app.post('/api/host/codex-connection',express.json({limit:'1kb',inflate:false}),async(req,res)=>{
    if(res.locals.accessMode!=='local')return res.status(403).json({error:'请在本机管理 Codex 连接。'});
    const {action}=z.object({action:z.enum(codexConnectionActions).optional()}).strict().parse(req.body);
    const host=options.hostCapabilities;
    if(action){
      if(!host?.manageCodex)return res.status(503).json({error:'本机连接管理尚未就绪。'});
      await host.manageCodex(action);
    }else{
      if(!host?.repairCodexConnection)return res.status(503).json({error:'本机修复尚未就绪。'});
      await host.repairCodexConnection();
    }
    res.json(await host.report());
  });
  app.post('/api/apps/codex/bridge/setup',async(req,res)=>{
    z.object({}).strict().parse(req.body);
    res.json(await applications.revealCodexLauncher());
  });
  app.post('/api/apps/:app/open',async(req,res)=>{
    const {sessionId}=z.object({sessionId:z.string().min(1).max(200).optional()}).parse(req.body);
    if(req.params.app==='zcode'&&sessionId){
      if(!z.string().uuid().safeParse(sessionId).success)throw desktopError('SESSION');
      if(res.locals.accessMode!=='local')return res.status(403).json({error:'请在主机上打开 ZCode。'});
      const record=options.workspace?.managedSession(sessionId);
      if(!record||record.agent!=='zcode'||!zcode?.open)throw desktopError('SESSION');
      const binding=options.workspace!.desktopBinding(sessionId,'zcode');
      if(!binding.linked)throw desktopError('SESSION');
      await zcode.open(binding.id,record.cwd);
      return res.json({opened:true,exactSession:true});
    }
    res.json(await applications.openOriginal(applicationId.parse(req.params.app),sessionId));
  });
  app.post('/api/apps/:app/desktop',async(req,res)=>res.json(await applications.openDesktop(applicationId.parse(req.params.app))));
  app.use('/api', (_req, res) => res.status(404).json({ error: '接口不存在。' }));
  const clientPath = join(projectRoot, 'dist/client');
  // A tunnel probe must identify the running service, independent of a staged web build.
  app.get('/release-info.json',(_req,res)=>{
    res.setHeader('Cache-Control','no-store');
    if(!runningRelease)return res.sendStatus(404);
    res.json(runningRelease);
  });
  app.use('/_developer-preview',previewFiles(versions));
  app.use(express.static(clientPath, { setHeaders: setClientCacheHeaders }));
  app.get(/^\/(?!api\/).*/, (_req, res) => { const indexPath = join(clientPath, 'index.html'); if (existsSync(indexPath)) { setClientCacheHeaders(res, indexPath); res.sendFile(indexPath); } else res.status(503).send('界面尚未构建，请先运行 npm run build。'); });
  const errorHandler: ErrorRequestHandler = (error, _req, res, _next) => {
    const result=sessionOperationError(error);
    res.status(result.status).json(result.body);
  };
  app.use(uploadDiagnostics.observeErrors);
  app.use(errorHandler);
  return app;
}
