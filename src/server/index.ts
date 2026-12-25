import {AccountModelClient} from './account-model-client.js';
import {hostScreenNative} from './host-screen/platform.js';
import {officialModelBase} from '../shared/model-service.js';
import {brainKeeper} from './credential-vault/brain-keeper.js';
import {hostCredentialVault} from './credential-vault/platform.js';
import {createAstraPlanner,type AstraPlan} from './travel/astra-planner.js';
import {phoneCodexPlanner} from './phone-codex.js';
import {personalCodexServerExecutable} from './agent-workbench/runtime.js';
import {CodexVoiceCalls} from './codex-voice.js';
import {CodexTeamService} from './codex-team/service.js';
import {createTeamPorts} from './codex-team/adapters.js';
import {isOfficeWorkspace} from '../shared/office-workspace.js';
import {connectOnlyOffice} from './onlyoffice-tunnel.js';
import {readCodexSessionDefaults,codexCatalogModels} from './codex-session-defaults.js';
import {recordNativeReturnPolicy} from './brain-inference/native-route-registry.js';
import {PersonalModelGate} from './brain-inference/personal-model-gate.js';
import {loadedNativeWork} from './codex-stale-delivery.js';
import {accountInferenceInventory} from './brain-inference/inventory.js';
import {OwnerSessionClient} from './owner-sessions/client.js';
import {OwnerSessionHost} from './owner-sessions/host.js';
import {isOwnerSessionTool} from './owner-sessions/tools.js';
import {closeInferenceBodies} from './brain-inference/shutdown.js';
import {installedOwnerInference} from './brain-inference/installed.js';
import {OwnedCodexInference} from './brain-inference/owned-codex.js';
import {NativeDesktopInference} from './brain-inference/native-desktop.js';
import {ComputerAccess} from './computer-access.js';
import {MailService} from './mail/service.js';
import {startWebInboxSync} from './mail/web-inbox-sync.js';
import {MailOAuth} from './mail/oauth.js';
import {GoogleDesktopRegistration} from './mail/google-desktop.js';
import {hostMailVault} from './mail/secrets.js';
import {isMailTool,callMailTool} from './mail/tools.js';
import {startAutomaticAcceptance} from './acceptance/automatic.js';
import {jevShadowConfig} from './orchestration/jev/shadow.js';
import {readAgentTaskOverview} from './orchestration/task-center.js';
import {agentTaskObservations} from './notifications/agent-tasks.js';
import {CodeProductService,readCodeProfiles} from './orchestration/code-product.js';
import {GptPlanService} from './orchestration/gpt-plan.js';
import {gptPlanBackend} from './orchestration/gpt-plan-backend.js';
import {GptPlanBridge} from './orchestration/gpt-plan-bridge.js';
import {LoginHandoffService} from './browser/login-handoff.js';
import {isLoginHandoffTool,callLoginHandoffTool} from './browser/login-tools.js';
import {createServerUwPorts} from './agent-workbench/uw-ports.js';
import {FileLibrary} from './uw/file-library.js';
import {CodexServerConnection} from './agent-workbench/connection.js';
import {CodexServerStore} from './agent-workbench/store.js';
import {CodexServerService} from './agent-workbench/service.js';
import {bindSessionFileSocket} from './session-file-socket.js';
import {bindConnectionHealth,usesConnectionHealth} from './connection-health.js';
import {SESSION_FILE_PROTOCOL,SESSION_FILE_RANGE_PROTOCOL,SESSION_FILE_BINARY_PROTOCOL,FILE_REQUEST_BYTES} from '../shared/session-file-socket.js';
import {NativeBodyFeed} from './native-body-feed.js';
import {bindWorkspaceLive,type WorkspaceSignal} from './workspace-live-socket.js';
import {workspaceChannel} from '../shared/workspace-live.js';
import {bindSessionSyncSocket} from './session-sync-socket.js';
import {HumanBrowserService} from './browser/human/service.js';
import {isHumanBrowserTool,callHumanBrowserTool} from './browser/human/tools.js';
import {HostScreenService} from './host-screen/service.js';
import {CredentialVaultService} from './credential-vault/service.js';
import {DeviceSsh} from './credential-vault/device-ssh.js';
import {isCredentialTool} from './credential-vault/tools.js';
import {SessionFileInputs} from './uw/session-file-inputs.js';
import {FileReferenceRegistry} from './uw/file-reference-registry.js';
import {SessionFileStore} from './uw/session-files.js';
import {bindVerificationSession} from './browser/verification-session.js';
import {desktopUpgradeBlocked,desktopUpgradeStartupAllowed} from './desktop-updates.js';
import {readReleaseInfo} from './developer-versions.js';
import type {DirectManager} from './direct-manager.js';
import {withCodexControlSubmissions} from './codex-control-submissions.js';
import {codexControlView,CodexControlSources,nativeItemChangesControls} from './codex-control-view.js';
import {CodexAutoApprovals} from './codex-auto-approvals.js';
import {CodexSharing} from './codex-sharing.js';
import {linuxSharing} from './linux-codex-sharing.js';
import {documentWorker} from './document-runtime.js';
import {HostCapabilities,prepareHostSetup} from './host-capabilities.js';
import {Applications,localDesktopLink} from './applications.js';
import {ZCodeAdapter} from './adapters/zcode.js';
import {NotificationService} from './notifications/service.js';
import {NotificationSources,notificationInputs} from './notifications/sources.js';
import { AgentStore } from './agents/store.js';
import { HarnessSupervisor } from './agents/supervisor.js';
import { HandoffService } from './agents/handoffs.js';
import {bindVerificationSocket} from './browser/verification-socket.js';
import {bindBrowserSocket} from './browser/stream/socket.js';
import {bindBrowserStream} from './browser/stream/session.js';
import {chromeBrowserOwner} from './remote/chrome-browser.js';
import {LocalBrowserBackend} from './browser/local-only.js';
import {HostInteractionBackend} from './browser/host-interaction.js';
import {StandaloneBrowserService} from './browser/standalone/service.js';
import {prepareNativeBrowserBridge,prepareNativeSessionGateway,prepareNativePageGateway} from './native-browser/runtime.js';
import {PAGE_PROTOCOL,PAGE_BYTES} from './native-browser/page-gateway.js';
import {NATIVE_SESSION_PROTOCOL,NATIVE_SESSION_BYTES} from './native-browser/session-gateway.js';
import {DailyChromeBrowserService} from './browser/daily-chrome/service.js';
import {DailyChromeHost} from './browser/daily-chrome/host.js';
import {startBrowserControl} from './browser/standalone/runtime.js';
import type {ChromeBrowserBackend} from './browser/chrome/source.js';
import {BrowserEngine} from './browser/engine.js';
import {BrowserNetworkPolicy} from './browser/network.js';
import {desktopNetworkSettings} from './desktop-network.js';
import {NativeNetworkGateway,NATIVE_NETWORK_PROTOCOL} from './native-browser/network-gateway.js';
import {BrowserStore} from './browser/store.js';
import {BrowserService} from './browser/service.js';
import {ChatGptBrowserStore} from './browser/chatgpt/store.js';
import {ChatGptBrowserHost} from './browser/chatgpt/host.js';
import {HumanChromeHost} from './browser/chrome/host.js';
import {prepareDailyChromeBridge} from './browser/daily-chrome/runtime.js';
import {DAILY_CHROME_LIMITS} from '../shared/daily-chrome.js';
import {createBrowserLabRuntime} from './browser-lab/runtime.js';
import type {BrowserLabService} from './browser-lab/service.js';
import {ChatGptBrowserService} from './browser/chatgpt/service.js';
import {ChatGptWebCreator} from './browser/chatgpt/creator.js';
import {ChatGptQualificationService} from './browser/chatgpt/qualification.js';
import {createBrowserDriver} from './browser/driver.js';
import {CodexActivityStatus} from './codex-activity-status.js';
import {CodexAccountService} from './codex-account.js';
import {GptDesktopModeService} from './gpt-desktop-mode.js';
import {readNewSessionPermissionMode} from './codex-permissions.js';
import {assertSettingsThread,CodexSessionSettingsService} from './codex-settings.js';
import {bundledGuideEntry} from './guide-runtime.js';
import {CodexWorkspaceService} from './codex-workspace.js';
import {WorkspaceStore} from './agent-workspace.js';
import {SessionDialogueSource} from './session-dialogue.js';
import {ChatGptProvider} from './chatgpt/provider.js';
import {UwChatGptStore} from './uw-chatgpt/store.js';
import {UwNativeChatService} from './uw-chatgpt/native-service.js';
import {NativeChatGateway} from './uw-chatgpt/native-gateway.js';
import {UwOrdinaryChatCreationService} from './uw-chatgpt/ordinary-creation.js';
import {SessionMcpService} from './session-mcp/service.js';
import {SessionMemoryHost} from './session-memory-host.js';
import {startSessionBridge} from './session-mcp/transport.js';
import { spawn } from 'node:child_process';
import { startComputerTunnel,recoverComputerEnrollment } from './computer-access.js';
import { createServer } from 'node:http';
import { OrchestrationService } from './orchestration/service.js';
import {SuperagentService} from './orchestration/superagent/service.js';
import {superBackend} from './orchestration/superagent/backend.js';
import { randomBytes } from 'node:crypto';
import { resolve,join } from 'node:path';
import { homedir,hostname } from 'node:os';
import { cpSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync, unlinkSync, existsSync, readFileSync } from 'node:fs';
import { WebSocketServer, WebSocket } from 'ws';
import { createApp } from './app.js';
import { MobileAccess } from './mobile-access.js';
import { PublicAccess } from './public-access.js';
import {hasPairedRoomCookie} from './paired-room-middleware.js';
import { startCloudInboxConnector } from './cloud-inbox-connector.js';
import { createPublicServer } from './public-routes.js';
import { readPublicListenerConfig } from './public-config.js';
import { MobileNetwork } from './mobile-network.js';
import { eventRejection, authorizeEvents, mobileSocketRegistry, previewSocketRegistry } from './events.js';
import {bindSessionMessageSocket} from './session-message-socket.js';
import { Store } from './store.js';
import { CodexSidebarReader } from './adapters/codex-sidebar.js';
import {CodexHistoryReader} from './adapters/codex-history-reader.js';
import { ButlerRuntime } from './runtime.js';
import { ModelService } from './model-service.js';
import {checkedDocuments,createDocumentStartup,planDesktopDocuments} from './desktop-document-setup.js';
import { acquireInstanceLock } from './instance.js';
import { CodexDeliveryService, CodexDeliveryStore } from './codex-delivery.js';
import {CodexPendingCounts} from './codex-pending-counts.js';
import {CodexCatalogActivity} from './codex-catalog-activity.js';
import { createCodexBridge } from './codex-platform.js';
import { CodexInteractions } from './codex-interactions.js';
import { CodexQuestionDismissals } from './codex-question-dismissals.js';
import { CodexAsyncQuestions } from './codex-async-questions.js';
import { CodexImages } from './codex-images.js';
import { UwStore } from './uw/store.js';
import { UwService } from './uw/service.js';
import { createUwDriver } from './uw/driver.js';
import { UwPdfPreviews } from './uw/pdf-previews.js';
import { UwDocuments } from './uw/documents.js';
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { watchNativeChanges } from './change-watcher.js';
import { watchDocumentSources } from './uw/document-sync.js';
import type { ServerEvent } from '../shared/session-sync.js';

import {primePrivatePaths} from '../shared/private-files.mjs';
import {MacCodexDesktop} from './mac-codex-desktop.js';
import {inspectMacCodexPeers} from './mac-codex-peers.js';
import {migrateLegacyCodexLauncher} from './mac-codex-migration.js';

const projectRoot = resolve(process.env.MAC_BUTLER_ROOT ?? process.cwd());
const dataDir = resolve(process.env.MAC_BUTLER_DATA_DIR ?? resolve(projectRoot, '.local'));
mkdirSync(dataDir, { recursive: true, mode: 0o700 });
const port = Number(process.env.MAC_BUTLER_PORT ?? '4317');
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('MAC_BUTLER_PORT 无效');
const hostRelease=readReleaseInfo(resolve(projectRoot,'dist/server'));
if(!desktopUpgradeStartupAllowed(dataDir,hostRelease?.version))throw Error('升级准备或恢复尚未完成，未打开或迁移用户数据库。请通过原应用入口继续恢复。');
if(process.platform==='win32'){
 const files=['public-entry.json','public-access.json','mobile-access.json','computer-enrollment.json','computer-enrollment-pending.json',
  'cloud-inbox.json','computer-tunnel.json','computer-tunnel-network.json','computer-tunnel-vpn.json','computer-tunnel-wss.json','credential-control.sqlite','native-browser.json','codex-teams'];
 primePrivatePaths([dataDir,...files.map(name=>resolve(dataDir,name))]);
}
recoverComputerEnrollment(dataDir);
const publicConfig=readPublicListenerConfig({dataDir,localPort:port});
const token = randomBytes(32).toString('hex');
const releaseLock = acquireInstanceLock(dataDir);
process.on('exit', releaseLock);
const documentPlan=planDesktopDocuments(projectRoot,dataDir);
const documentSetupAbort=new AbortController();
process.env.UW_PDF_PYTHON=documentPlan.python;
const documentSetup=createDocumentStartup(()=>checkedDocuments(documentPlan,documentSetupAbort.signal));
const startupDocuments=documentSetup.start(desktopUpgradeBlocked(dataDir));
// Older installed shells may still export the retired relay selection.
if(process.platform==='darwin')process.env.MAC_BUTLER_CODEX_TRANSPORT='daemon';
const legacyMac=process.platform==='darwin'&&['development','stable'].includes(process.env.BUTLER_NATIVE_CHANNEL??'')
 ? await migrateLegacyCodexLauncher({dataDir}).catch(()=>'manual' as const) : 'absent';
if(legacyMac==='manual')console.warn('未自动变更未能确认归属的 Codex 启动项，请在功能状态中检查。');
const hostSetup = await prepareHostSetup(projectRoot,dataDir).catch(()=>({observedAt:new Date().toISOString(),archived:0,dependencies:{deferred:true,documents:false,layeredImages:false},installation:{executable:null,desktop:null,bundle:null},automatic:{state:'needs-attention',message:'本机检测未完成，请检查数据目录权限后重新检测。'}}));
const publicAccess=publicConfig?new PublicAccess({dataDir,origin:publicConfig.origin,basePath:publicConfig.basePath}):undefined;
const store = new Store(resolve(dataDir, 'state.sqlite'));
const newSessionPermissionMode=readNewSessionPermissionMode(dataDir);
const codexHome=resolve(process.env.CODEX_HOME??resolve(homedir(),'.codex'));
const adapter = new CodexHistoryReader({codexHome});
await adapter.refreshAvailability().catch(()=>false);
const sockets = new WebSocketServer({ noServer: true, maxPayload: 16384 });
const livePeers=new WeakMap<WebSocket,ReturnType<typeof bindWorkspaceLive>>();
const fileSockets=new WebSocketServer({noServer:true,maxPayload:FILE_REQUEST_BYTES,perMessageDeflate:false});
const fileAuthorities=new WeakMap<WebSocket,()=>unknown>();
function closeInvalidFileSockets(){for(const socket of fileSockets.clients)if(!fileAuthorities.get(socket)?.())socket.close(1008,'File authorization expired');}
const mobileAccess=new MobileAccess({dataDir});
const mobileNetwork=new MobileNetwork({access:mobileAccess,port});
const mobileSockets=mobileSocketRegistry(sockets,mobileAccess);
const publicSockets=publicAccess?mobileSocketRegistry(sockets,publicAccess):undefined;
let directManager:DirectManager|undefined;
let notifications:NotificationService|undefined,notificationSources:NotificationSources|undefined;
let browserLab:BrowserLabService|undefined;
let browserPlugin:import('./browser-plugin/service.js').BrowserPluginService|undefined;
let nativeNetwork:NativeNetworkGateway|undefined;
let fileReferences:FileReferenceRegistry|undefined;
// File tail events can arrive without a directory mutation. Never let the next
// reader join work that started before the event, even across native/App routes.
const bodyRevisions=new Map<string,number>();
let bodySequence=0,allBodies=0;
function bodyChanged(id?:string){
  if(!id||bodyRevisions.size>=10000){bodyRevisions.clear();allBodies=++bodySequence;}
  else bodyRevisions.set(id,++bodySequence);
}
function broadcast(event: ServerEvent, indexNativeFiles=true) {
  if(event.type==='session.changed'||event.type==='session.deleted')bodyChanged(event.threadId);
  if(indexNativeFiles&&event.type==='session.changed'&&event.app==='codex')fileReferences?.notify(event.threadId);
  if(event.type==='state.changed'||event.type==='session.changed'){if(event.type==='session.changed'&&event.threadId)notificationSources?.invalidate(event.threadId);notifications?.schedule();}
  directManager?.broadcast(event);
  mobileSockets.closeInvalid();publicSockets?.closeInvalid();closeInvalidFileSockets();browserLab?.closeInvalid();browserPlugin?.closeInvalid();nativeNetwork?.closeInvalid();
  const payload = JSON.stringify(event);
  for(const socket of sockets.clients){
    if(socket.readyState!==WebSocket.OPEN||event.type==='heartbeat'&&usesConnectionHealth(socket))continue;
    if(workspaceChannel(socket.protocol)==='state')socket.send(payload);
    if(event.type==='directory.changed'||event.type==='session.changed'||event.type==='session.deleted')livePeers.get(socket)?.(event);
  }
}
function notifyLive(event:WorkspaceSignal){
  for(const peer of sockets.clients)if(peer.readyState===WebSocket.OPEN)livePeers.get(peer)?.(event);
}
function onChange() { broadcast({ type: 'state.changed' }); }
let observeAgentDeliveries=()=>{};
let invalidateLiveDirectory:((ids:string[])=>void)|undefined;
let invalidateNativeSidebar:(()=>void)|undefined;
// Scoped room clients borrow their existing bootstrap channel. Only revisions of
// authorized threads are included in its digest.
const directoryRevisions=new Map<string,number>();
let directorySequence=0;
function notifyDirectoryChanges(ids:Iterable<string>){
  const changedIds=[...ids];
  invalidateLiveDirectory?.(changedIds);
  for(const id of changedIds){
    directoryRevisions.delete(id);directoryRevisions.set(id,++directorySequence);
    if(directoryRevisions.size>10000)directoryRevisions.delete(directoryRevisions.keys().next().value!);
  }
  broadcast({type:'directory.changed'});
}
function notifyDirectory(id?:string){notifyDirectoryChanges(id?[id]:[]);}
function nativeDirectoryChanged(id?:string){invalidateNativeSidebar?.();catalogActivity.invalidate();notifyDirectory(id);}
function notifyCodexSession(threadId?:string) { broadcast({type:'session.changed',app:'codex',threadId}); }
function onCodexChange(threadId?:string) { if(!desktopUpgradeBlocked(dataDir))observeAgentDeliveries(); onChange(); notifyCodexSession(threadId); }
const keeper=brainKeeper(()=>ownerInference.device,()=>inferenceComputer.connectorIdentity());
const modelService=await ModelService.open({...keeper,dataDir,legacyModel:store.getModel()});
const runtime = new ButlerRuntime({ store, projectRoot, dataDir, onChange,modelService });
const browserStore=new BrowserStore(resolve(dataDir,'browser.sqlite'));
const chatGptBrowserStore=new ChatGptBrowserStore(resolve(dataDir,'browser/chatgpt/state.sqlite'));
// A native Chrome window can render and accept remote input while macOS is locked.
// Keep its isolated profile and network policy; other hosts retain headless mode.
const humanChromeHost=new HumanChromeHost({dataDir,headless:process.platform!=='darwin'});
// Keep the unpacked directory already registered in Chrome after a full desktop update.
const extensionDirectory=resolve(projectRoot,'dist/chrome-extension');
const bundledExtension=resolve(projectRoot,'dist/server/chrome-extension');
if(!existsSync(extensionDirectory)&&existsSync(resolve(bundledExtension,'manifest.json'))){
 const temporary=mkdtempSync(resolve(projectRoot,'dist/.chrome-extension-'));
 try{
  cpSync(bundledExtension,temporary,{recursive:true});
  renameSync(temporary,extensionDirectory);
 }catch(error){
  if(!existsSync(join(extensionDirectory,'manifest.json')))throw error;
 }finally{rmSync(temporary,{recursive:true,force:true});}
}
const dailyChromeBridge=await prepareDailyChromeBridge({dataDir,port,manifestPath:resolve(projectRoot,existsSync(resolve(projectRoot,'dist/chrome-extension/manifest.json'))?'dist/chrome-extension/manifest.json':'extensions/daily-chrome/manifest.json')});
// Isolated CLI/task runtime. Ordinary host pages are supplied by the native app.
const standaloneBrowser=new StandaloneBrowserService({profileDir:resolve(dataDir,'browser/standalone/profile'),executablePath:process.env.MAC_BUTLER_CHROMIUM_EXECUTABLE,headless:true});
const browserControl=standaloneBrowser?await startBrowserControl(dataDir,standaloneBrowser.source):undefined;
const nativeBrowserBridge=await prepareNativeBrowserBridge({dataDir,port});
const nativeSessionGateway=await prepareNativeSessionGateway(dataDir);
const nativePageGateway=await prepareNativePageGateway(dataDir);
const nativeBrowserService=new DailyChromeBrowserService(new DailyChromeHost(nativeBrowserBridge,{registryPath:resolve(dataDir,'browser/native-ownership.json')}),{source:'native-browser'});
const chromeBrowser:ChromeBrowserBackend=new HostInteractionBackend(new LocalBrowserBackend(nativeBrowserService),(owner,input,guard)=>nativeBrowserService.transferControl(owner,input,guard),()=>nativeBrowserService.interactionOwners());
const chatGptBrowserHost=new ChatGptBrowserHost({dataDir,headless:process.platform!=='darwin',host:humanChromeHost});
const browser=new BrowserService({store:browserStore,engine:new BrowserEngine({dataDir}),driverFactory:createBrowserDriver,projectRoot,dataDir,modelService,isConfigured:()=>modelService.configured(),onChange});
const nativeBridgeDirectory=process.platform==='darwin'?resolve(homedir(),'Library/Application Support/Mac Butler/codex-bridge'):dataDir;
const codexBridge = createCodexBridge({
  dataDir,
  expectedCodexHome:codexHome,
  installation:()=>hostCapabilities.installation(),
});
const codexDeliveryStore = new CodexDeliveryStore(resolve(dataDir,'codex-deliveries.sqlite'));
const nativeFeed=new NativeBodyFeed();
codexBridge.onEvent(event=>nativeFeed.observe(event));
const gptDesktopMode=new GptDesktopModeService({bridge:codexBridge,onChange:onCodexChange});
const macDesktop=process.platform==='darwin'&&codexBridge.controlSocket
 ?new MacCodexDesktop({manual:legacyMac==='manual',inspect:async()=>{
   const desktop=hostCapabilities.installation().desktop;
   return desktop&&codexBridge.controlSocket?inspectMacCodexPeers(desktop,codexBridge.controlSocket):'unknown';
 }}):undefined;
const hostApplications=new Applications({projectRoot,dataDir,macDesktop,desktopLink:localDesktopLink(),sources:{codex:adapter,zcode:new ZCodeAdapter()},
 codexDesktopBundle:()=>hostCapabilities.installation().bundle,
 codexDesktopArguments:codexBridge.desktopLaunchArguments?.bind(codexBridge),
});
const sharing=new CodexSharing({
 mac:macDesktop,
 status:()=>codexBridge.status(),ensure:codexBridge.startMissingDaemon?.bind(codexBridge),
 blocked:()=>desktopUpgradeBlocked(dataDir),
 recovered:()=>{codexActivity.restoreActive();notifyCodexSession();},
 linux:process.platform==='linux'?linuxSharing(projectRoot):undefined,
});
const hostCapabilities=new HostCapabilities({projectRoot,dataDir,sharing,checkDocuments:documentSetup.recheck,initial:hostSetup,bridge:()=>codexBridge.status(),applications:()=>hostApplications.list(),credentialConfigured:()=>modelService.configured(),cloudUrl:()=>publicConfig?publicConfig.origin+(publicConfig.basePath??''):''});
function reportDocuments({documents,layeredImages}:{documents:boolean;layeredImages:boolean}){
 if(documentSetupAbort.signal.aborted)return;
 hostCapabilities.recordRuntime('documents',documents);
 hostCapabilities.recordRuntime('layeredImages',layeredImages);
 if(!documents||!layeredImages)console.warn('部分文档组件未就绪，请在功能状态中重新检测。Some document tools are unavailable. Recheck in Feature Status.');
}
const preparingDocuments=startupDocuments?.then(reportDocuments);
const hostTimer=setInterval(()=>{if(!desktopUpgradeBlocked(dataDir))void hostCapabilities.prepare().catch(()=>{});},60000);hostTimer.unref();
const codexAccount = new CodexAccountService({dataDir,bridge:codexBridge,onChange:onCodexChange});
const codexSettings = new CodexSessionSettingsService({codexHome,bridge:codexBridge,inferenceCatalog:id=>nativeDesktopInference?.settingsCatalog(id)??Promise.resolve(null),assertThread:async id=>{
  await assertSettingsThread(adapter,id);
  if(workspace.isNativeSessionArchived(id))throw Object.assign(Error('已归档会话不能修改设置。'),{status:409});
},onChange:threadId=>broadcast({type:'session.changed',app:'codex',threadId})});
const sessionFiles=new SessionFileStore({dataDir,assertThread:async threadId=>{
  if(workspace.isNativeSessionArchived(threadId)||workspace.getSession(threadId)?.archived)throw Object.assign(Error('当前会话不可编辑文件。'),{status:409});
  if(codexServer.hasSession(threadId)||workspace.managedSession(threadId))return;
  const detail=await adapter.read(threadId,1,{metadataOnly:true});if(detail.session.id!==threadId||detail.session.archived)throw Object.assign(new Error('当前会话不可编辑文件。'),{status:409});
},readContext:async threadId=>{
  if(codexServer.hasSession(threadId))return codexServer.fileContext(threadId);
  const directory=workspace.directory(),session=directory.sessions.find(s=>s.nativeThreadId===threadId||s.id===threadId),project=session?directory.projects.find(p=>p.id===session.projectId):undefined;
  return {sessionId:session?.id,cwd:session?.cwd??(await adapter.read(threadId,1,{metadataOnly:true})).session.cwd,projectRoots:project?.roots??[]};
}});
const codexImages = new CodexImages({dataDir,store,sessionFiles});
const codexSync = new CodexDeliveryService({store:codexDeliveryStore,bridge:codexBridge,adapter,
 isArchived:id=>workspace.isNativeSessionArchived(id),
 guideForThread:id=>{
  if(!bundledGuideEntry||workspace.nativeSessionAffiliation(id)!=='ordinary')return;
  return nativeDesktopInference?{ordinaryWorkspaceSession:true}:bundledGuideEntry;
 },
 onChange:id=>{
  onCodexChange(id);notifyLive({type:'deliveries.changed',threadId:id});notifyLive({type:'queue.changed',threadId:id});
},resolveImages:(ids,threadId,requestId)=>sessionInputs.resolveImages(threadId,requestId,ids)});
const agentStore=new AgentStore(resolve(dataDir,'agents.sqlite'));
const agentAuthorized=(actor:import('../shared/agents.js').AgentActor)=>agentStore.enabled()&&agentStore.canWrite(actor)&&(actor==='local'||mobileAccess.isSessionValid(actor.slice(7)));
const harnessSupervisor=new HarnessSupervisor(agentStore,{projectRoot,dataDir,modelService,model:()=>modelService.defaultModel(),configured:()=>modelService.configured(),authorized:agentAuthorized});
const agents=new HandoffService(agentStore,harnessSupervisor,{
 status:()=>codexSync.status(),
 assertTarget:async id=>{const d=await adapter.read(id,1);if(d.session.id!==id||d.session.archived)throw Object.assign(new Error('目标 Codex 会话不存在或已归档。'),{status:409});},
 submit:(id,request)=>codexSync.submit(id,request,'queue'),receipt:(id,requestId)=>codexSync.receipt(id,requestId),
 readTurn:async(threadId,turnId)=>({threadId,turnId,...await adapter.readTurn(threadId,turnId)}),
 interrupt:async(threadId,turnId)=>{await codexBridge.request('turn/interrupt',{threadId,turnId});},
},agentAuthorized);
observeAgentDeliveries=()=>agents.observeActive();
const catalogActivity=new CodexCatalogActivity(codexBridge,Date.now,notifyDirectoryChanges);
const controlSources=new CodexControlSources();
let pendingCounts:CodexPendingCounts|undefined;
function interactionChanged(id?:string){
  controlSources.invalidate(id);
  notifyLive({type:'controls.changed',threadId:id});
  notifyCodexSession(id);
  if(id)void pendingCounts?.refreshChanged(id);else notifyDirectory();
}
const codexInteractions=new CodexInteractions({bridge:codexBridge,onChange:interactionChanged});
const codexAutoApprovals=new CodexAutoApprovals({interactions:codexInteractions,bridge:codexBridge,onChange:id=>{
  notifyLive({type:'controls.changed',threadId:id});notifyCodexSession(id);
}});
const codexQuestionDismissals=new CodexQuestionDismissals(resolve(dataDir,'codex-question-dismissals.sqlite'));
const codexAsyncQuestions=new CodexAsyncQuestions({adapter,receipts:codexDeliveryStore,delivery:codexSync,dismissals:codexQuestionDismissals});
const codexActivity=new CodexActivityStatus({bridge:codexBridge,onActivity:(id,turn,phase)=>nativeFeed.activity(id,turn,phase),onChange:notifyCodexSession,onRunChange:nativeDirectoryChanged});
const workspace=new WorkspaceStore(resolve(dataDir,'workspace.sqlite'),{captureInWorker:true});
workspace.onReadsChange=()=>notifyLive({type:'workspace.resource',resource:'reads'});
workspace.onLayoutChange=(name,snapshot)=>notifyLive({type:'layout.changed',name,snapshot});
const inferenceComputer=new ComputerAccess({dataDir});
const personalModelGate:PersonalModelGate=new PersonalModelGate(async()=>{
 await ownerInference.device.isManaged();
 ownerInference.device.assertPersonal();
});
let activeVoiceCalls=()=>0;
function deviceInferenceInventory(pendingDeliveries:number):ReturnType<typeof accountInferenceInventory>{
  const owned=codexServer.inferenceInventory(),harness=modelService.inferenceInventory(),native=nativeDesktopInference?.inventory()??{sessions:[],inFlight:0};
  const rooms=workspace.collaborationRoutingSessions(),ownerBodyInstalled=!!ownerInference.bodyExecutable();
  const coordinatedNative=!!nativeDesktopInference&&!!codexBridge.registerNativeRoute&&!!codexBridge.nativeRouteProof
   &&codexBridge.coordinatedRouting?.()===true;
  return accountInferenceInventory({rooms,owned,harness,native,
   scopedOwned:ownerBodyInstalled?owned.sessions.filter(s=>{const original=codexServer.session(s.id);return ownedCodexInference.ready(s.id,original.nativeThreadId);}):[],
   nativeGuardInstalled:!!codexBridge.configureInferenceGuard,ownerBodyInstalled,coordinatedNative,
   nativeNeedsRestore:coordinatedNative&&native.sessions.some(s=>nativeDesktopInference?.bindingStatus(s.id)?.binding==='needs-restore'),
   serverNeedsRestore:!owned.ready,
   pendingNative:personalModelGate.inFlight+pendingDeliveries+activeVoiceCalls(),
   legacyBusy:runtime.modelBusy()||uw.modelBusy()||browser.modelBusy()||harnessSupervisor.modelBusy()});
}
const ownerInference=installedOwnerInference({directory:dataDir,localCodex:hostSetup.installation.executable,connector:()=>inferenceComputer.connectorIdentity(),readAccount:()=>codexBridge.request('account/read',{refreshToken:false}),
 inventory:()=>deviceInferenceInventory(codexDeliveryStore.pendingInferenceWork()),
 transitionInventory:async()=>{
  const pending=await codexSync.pendingWorkForTransition();
  const original=codexBridge.coordinatedRouting?.()&&codexBridge.withVerifiedQueueReads
   ?await codexBridge.withVerifiedQueueReads(loadedNativeWork).catch(()=>1):0;
  return deviceInferenceInventory(pending+original);
 },
 publishDeviceSource:async policy=>{await nativeDesktopInference?.publishDeviceSource(policy);},
 restoreLocal:async()=>{await nativeDesktopInference?.restoreLocalSources();},
 prepare:async policy=>{await codexServer.prepareInferenceSource(undefined,policy.pending?.mode==='group-pool'&&!!(policy.pending.brainId||policy.deviceId)||policy.pending?.mode==='owner-brain'&&!!policy.deviceId);}});
codexBridge.onEvent(event=>{if(event.method==='account/updated')ownerInference.invalidateSupply();});
const ownedCodexInference=new OwnedCodexInference({directory:resolve(dataDir,'brain-inference/owned-codex'),home:resolve(dataDir,'agent-workbench/codex-home'),executable:ownerInference.bodyExecutable,device:ownerInference.device});
const nativeDesktopInference=codexBridge.configureInferenceRouter&&codexBridge.runtimeIdentity?new NativeDesktopInference({
 guideEntry:bundledGuideEntry,
 recordReturnPolicy:process.platform==='darwin'&&hostRelease?(id,base,policy)=>recordNativeReturnPolicy(nativeBridgeDirectory,resolve(homedir(),'Library/Application Support',hostRelease.channel==='stable'?'Cloustra':'Butler Browser Dev','native-desktop-presence.json'),id,base,policy):undefined,
 sessionAffiliation:id=>workspace.nativeSessionAffiliation(id),ordinaryWorkspaceThread:id=>workspace.createdNativeSession(id)&&workspace.nativeSessionAffiliation(id)==='ordinary',directory:resolve(dataDir,'brain-inference/native-desktop'),device:ownerInference.device,rpc:{request:(method,params,options)=>codexBridge.request(method,params,options),runtimeIdentity:()=>codexBridge.runtimeIdentity!(),coordinated:()=>codexBridge.coordinatedRouting?.()??false,registerRoute:(id,base)=>codexBridge.registerNativeRoute?.(id,base)??Promise.resolve(),restorePersonalRoute:(id,base)=>codexBridge.restorePersonalRoute?.(id,base)??Promise.resolve(false),routeProof:(id,base)=>codexBridge.nativeRouteProof?.(id,base)??Promise.resolve(false)}}):null;
if(nativeDesktopInference){
 codexBridge.configureInferenceRouter!((method,params,options,send)=>nativeDesktopInference.route(method,params,options,send));
 codexBridge.onEvent(event=>{void nativeDesktopInference.onEvent(event).catch(()=>console.warn('Native inference receipt reconciliation is pending.'));});
 await nativeDesktopInference.start().catch(()=>console.warn('Original native inference endpoint is unavailable; no source fallback.'));
}
modelService.configureAccountModels(new AccountModelClient({
 connector:()=>inferenceComputer.connectorIdentity(),
 identity:()=>{
  try{ownerInference.device.assertPersonal();return ownerInference.device.identity();}catch{return null;}
 },
 onChange,
}));
modelService.configurePersonalGate(personalModelGate);
modelService.configureSourceGuard(()=>ownerInference.device.assertPersonal());
modelService.configureManagedInference({
 ensureIdentity:()=>ownerInference.device.ensureModelIdentity(),
 view:()=>ownerInference.device.managedView(),check:()=>ownerInference.device.checkManaged(),begin:async input=>await ownerInference.device.isManaged()?ownerInference.device.begin(input):{finish:async()=>{}}});
codexBridge.configureInferenceGuard?.(async()=>{await ownerInference.device.isManaged();ownerInference.device.assertPersonal();});
const {codexEnv,browserUpstream}=await desktopNetworkSettings();
const codexServer=new CodexServerService({guideEntry:bundledGuideEntry,newSessionPermissionMode,
 isArchived:id=>!!workspace.getSession(id)?.archived,
 archivedSessionIds:()=>workspace.archivedServerSessionIds(),
 personalWorkspace:id=>{
  const session=workspace.getSession(id);
  if(session?.executionDriver!=='codex-server'||session.agent!=='codex')return false;
  const project=workspace.getProject(session.projectId);
  return !!project&&!project.collaboration;
 },
 sessionDefaults:()=>readCodexSessionDefaults(dataDir),collaborationSession:(id,projectId)=>!!workspace.getProject(workspace.getSession(id)?.projectId??projectId??'')?.collaboration,followsDeviceSource:id=>ownerInference.device.followsDeviceSelection()&&workspace.getSession(id)?.executionDriver==='codex-server',explicitLocal:()=>ownerInference.device.explicitLocal(),inference:ownedCodexInference,inferenceEnabled:source=>ownerInference.device.isManaged(source==='owner-brain'?source:undefined),inferenceCatalog:async source=>await ownerInference.device.isManaged(source==='owner-brain'?source:undefined)?ownerInference.device.catalog(source):null,rpc:new CodexServerConnection({executable:()=>personalCodexServerExecutable(hostSetup.installation.executable),env:codexEnv,home:resolve(dataDir,'agent-workbench/codex-home')}),store:new CodexServerStore(resolve(dataDir,'agent-workbench/codex-server.sqlite')),directory:resolve(dataDir,'agent-workbench'),onChange:threadId=>broadcast({type:'session.changed',app:'codex',threadId},false),onDirectoryChange:notifyDirectory,onDeliveryChange:threadId=>notifyLive({type:'deliveries.changed',threadId}),projects:()=>workspace.directory().projects,documentInputs:async(id,request)=>{
  const source=request.documentSource,documents:UwDocuments=source&&isOfficeWorkspace(source.threadId)?app.locals.officeDocuments:uwDocuments;
  const writableRoots=!source?await uwDocuments.dispatchDirectories(id,request.requestId,false):
    source.kind==='file'?await documents.fileAssistanceDirectory(source.threadId,source.documentId,request.requestId,id):
    await documents.wordAssistanceDirectory(source.threadId,source.documentId,request.requestId,id);
  return {images:await sessionInputs.resolveImages(id,request.requestId,request.attachmentIds??[]),writableRoots};
},onTurnComplete:id=>{void (async()=>{await new FileLibrary(uwDocuments,undefined,join(dataDir,'file-manager.json.sources')).observe(codexServer.fileDetail(id));await uwDocuments.refresh(id,true);broadcast({type:'documents.changed',threadId:id});})().catch(()=>console.warn('Codex Server document refresh will retry when opened.'));}});
const chatGptProvider=new ChatGptProvider({personalGate:personalModelGate,directory:resolve(dataDir,'chatgpt')});
const uwChatGptStore=new UwChatGptStore(resolve(dataDir,'uw-chatgpt.sqlite'));
const nativeChatGateway=new NativeChatGateway(codexBridge,personalModelGate);
const chatGptContextThread=(id:string)=>{const session=workspace.getSession(id);return session?.agent==='codex'?session.nativeThreadId:null;};
const chatGptWebCreator=new ChatGptWebCreator({personalGate:personalModelGate,host:chatGptBrowserHost,getGeneration:()=>chatGptBrowserStore.connection().generation,canNavigate:()=>!chatGptBrowser.hasWindow});
const chatGptQualification=new ChatGptQualificationService({store:chatGptBrowserStore,creator:chatGptWebCreator,native:nativeChatGateway,contextThread:chatGptContextThread});
const chatGptBrowser=new ChatGptBrowserService({host:chatGptBrowserHost,store:chatGptBrowserStore,qualification:chatGptQualification});
const uwOrdinaryCreation=new UwOrdinaryChatCreationService({store:uwChatGptStore,creator:chatGptWebCreator,qualification:chatGptQualification,native:nativeChatGateway,contextThread:chatGptContextThread});
const sessionDialogue=new SessionDialogueSource({workspace,directory:resolve(dataDir,'workspace'),
  read:(id,limit)=>adapter.read(id,limit),readHistory:(id,before,limit)=>adapter.readHistoryPage(id,{before,limit})});
const sessionMemory=new SessionMemoryHost({workspace,source:sessionDialogue,store:uwChatGptStore.sourcedMemory});
const uwChatGpt=new UwNativeChatService({store:uwChatGptStore,source:sessionDialogue,memory:sessionMemory,native:nativeChatGateway,ordinaryCreation:uwOrdinaryCreation,
  session:id=>workspace.getSession(id),contextThread:id=>{const session=workspace.getSession(id);return session?.agent==='codex'?session.nativeThreadId:null;},onChange:id=>{
    onChange();const threadId=workspace.getSession(id)?.nativeThreadId;if(threadId)broadcast({type:'session.changed',app:'codex',threadId});
  }});
const loginHandoff=new LoginHandoffService({directory:resolve(dataDir,'browser/login-handoff'),callHost:command=>{if(!nativeSessionGateway)throw Error('Host browser unavailable');return nativeSessionGateway.callHost(command);}});await loginHandoff.init();
const humanBrowser=new HumanBrowserService({pages:nativePageGateway.registry,directory:resolve(dataDir,'browser/human'),
 activeSession:id=>{const session=workspace.getSession(id);return !!session&&!session.archived;},
 onHostJob:()=>notifyLive({type:'workspace.resource',resource:'task-ready'}),onChange:()=>notifyLive({type:'workspace.resource',resource:'human'})});
nativePageGateway.onDirectoryChange=()=>humanBrowser.directoryChanged();
const ownerSessionClient=new OwnerSessionClient({connector:()=>inferenceComputer.connectorIdentity()});
const ownerSessionHost=new OwnerSessionHost({authorize:e=>ownerSessionClient.request('authorize',e),port:{prepare:(id,requested)=>codexServer.connect(codexServer.sourceForSession(id,requested)),sourceForSession:id=>codexServer.sourceForSession(id),catalog:id=>codexServer.connect(codexServer.sourceForSession(id)),settings:(id,input,catalog)=>codexServer.settings(id,input,catalog),directory:()=>codexServer.directory(),session:id=>codexServer.session(id),send:(id,input,guard)=>codexServer.sendRequest(id,input,guard),stop:id=>codexServer.stop(id)}});
const sessionTools=new SessionMcpService({workspace,source:sessionDialogue,store:uwChatGptStore,onChange,roomReferences:id=>app.locals.roomCoordinator?.references(id)??[]});
const hostScreen=new HostScreenService({native:hostScreenNative()});
const credentialVault=new CredentialVaultService({requireKeeper:keeper.requireKeeper,native:hostCredentialVault(dataDir),hostScreen,dataDir,
 deviceSsh:new DeviceSsh({secondary:keeper.secondary,verifiedSecondary:keeper.verifiedSecondary,check:command=>nativeSessionGateway.callHost(command)}),
 macRequestHost:process.platform==='darwin'?command=>nativeSessionGateway.callHost(command):undefined,
 resolveProject:sessionId=>{const session=workspace.getSession(sessionId);return session?.id===sessionId&&!session.archived?session.projectId:null;}});
const mailVault=hostMailVault(dataDir);
const mail=new MailService({dataDir,vault:mailVault,
 resolveAttachment:async id=>{const attachment=store.getAttachment(id);if(!attachment)throw new Error('Attachment unavailable');const {open}=await import('node:fs/promises');const {constants}=await import('node:fs');const handle=await open(attachment.path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);try{const before=await handle.stat();if(!before.isFile()||before.size>20*1024*1024)throw new Error('Attachment unavailable');const bytes=Buffer.alloc(before.size+1);let offset=0;while(offset<bytes.length){const result=await handle.read(bytes,offset,bytes.length-offset,offset);if(!result.bytesRead)break;offset+=result.bytesRead;}const after=await handle.stat();if(offset!==before.size||before.size!==after.size||before.mtimeMs!==after.mtimeMs||before.ctimeMs!==after.ctimeMs)throw new Error('Attachment changed');return {name:attachment.name,mimeType:attachment.mimeType,bytes:bytes.subarray(0,offset)};}finally{await handle.close();}},
 importAttachment:async(threadId,attachment,requestId)=>{const {resolveMailImportTarget}=await import('./mail/import-target.js');return uwDocuments.openBytes(resolveMailImportTarget(workspace,threadId),attachment.bytes,attachment.name,{requestId,convertToPages:false});},
});
const googleDesktop=['darwin','linux','win32'].includes(process.platform)&&process.env.BUTLER_NATIVE_CHANNEL==='development'
 ? new GoogleDesktopRegistration(join(dataDir,'mail'),mailVault) : undefined;
const mailOAuth=new MailOAuth({vault:mailVault,googleDesktop,onConnected:(provider,address,secret,authorize,expectedAddress)=>mail.connectOAuth(provider,address,secret,authorize,expectedAddress)});mail.setOAuth(mailOAuth);
const webInboxSync=startWebInboxSync(mail,nativeBrowserService,()=>desktopUpgradeBlocked(dataDir));
nativePageGateway.registry.isPostOfficeSource=webInboxSync.isSource;
mail.startInboxSync(()=>{notifyLive({type:'workspace.resource',resource:'mail'});webInboxSync.changed();});
const sessionBridge=await startSessionBridge(dataDir,(name,args)=>{if(desktopUpgradeBlocked(dataDir))throw Object.assign(Error('正在核对应用更新，暂不接受新操作。'),{status:503});return isOwnerSessionTool(name)?ownerSessionClient.call(name,args):isMailTool(name)?callMailTool(mail,name,args):isLoginHandoffTool(name)?callLoginHandoffTool(loginHandoff,name,args,id=>{const session=workspace.getSession(id);if(!session||session.archived)throw new Error('Session unavailable');}):isHumanBrowserTool(name)?callHumanBrowserTool(humanBrowser,name,args,id=>{const session=workspace.getSession(id);if(!session||session.archived)throw new Error('Session unavailable');}):isCredentialTool(name)?credentialVault.call(name,args):sessionTools.call(name,args);}).catch(()=>{
  console.warn('本地 Session MCP 连接未启用；其他主机服务继续运行。');return null;
});
codexBridge.onEvent(event=>{
  codexSync.observeLocalEvent(event);
  const params=event.params as {threadId?:string;thread?:{id?:string};turn?:{items?:unknown[]};item?:{type?:string;name?:string;tool?:string}}|undefined;
  const id=params?.threadId??params?.thread?.id;
  const itemEvent=event.method==='item/completed'||event.method==='item/started';
  if(id&&(event.method.startsWith('thread/queue/')||itemEvent&&params?.item?.type==='userMessage'||['turn/started','turn/completed','thread/status/changed'].includes(event.method)))notifyLive({type:'queue.changed',threadId:id});
  if(['thread/name/updated','thread/archived','thread/unarchived','thread/started','thread/deleted'].includes(event.method))nativeDirectoryChanged(id);
  if(id&&(itemEvent&&nativeItemChangesControls(params?.item)
    ||event.method==='turn/completed'&&params?.turn?.items?.some(nativeItemChangesControls)))interactionChanged(id);
  if(event.method==='thread/deleted'&&typeof id==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)){try{workspace.deleteNativeSession(id);}catch{console.warn('App workspace deletion mirror unavailable.');}broadcast({type:'session.deleted',app:'codex',threadId:id});onCodexChange();}
});
const codexWorkspace=new CodexWorkspaceService({guideEntry:nativeDesktopInference?undefined:bundledGuideEntry,newSessionPermissionMode,dataDir,bridge:codexBridge,onChange:()=>{nativeDirectoryChanged();onCodexChange();},workspace,onDelete:threadId=>broadcast({type:'session.deleted',app:'codex',threadId}),
 creationModels:async requiredSource=>{
  const source=await ownerInference.device.catalog(requiredSource);
  if(source)return source.connected?codexCatalogModels(source.models):[];
  ownerInference.device.assertPersonal();
  return (await codexSettings.modelCatalog()).models;
 }});

const readControls=(threadId:string,source?:import('../shared/codex-interactions.js').CodexInteractionSource,priority?:import('./adapters/codex-history-reader.js').CodexHistoryPriority)=>
  codexControlView(threadId,()=>controlSources.readLive(threadId,codexInteractions,priority),()=>controlSources.read(threadId,'history',()=>codexAsyncQuestions.list(threadId,priority),priority),source);
const teamDirectory=resolve(dataDir,'codex-teams');
// These adapters send to one fixed provider. Never route a custom endpoint's
// key to DeepSeek, or read an old file when the registered brain is unavailable.
const workerCredential=async()=>{
  await modelService.ensureKeeper();
  const connection=await modelService.authorizedSnapshot();
  return officialModelBase(connection.baseUrl)?connection.apiKey:null;
};
const codexTeams=new CodexTeamService(teamDirectory,createTeamPorts(codexServer,teamDirectory,()=>hostSetup.installation.executable,personalModelGate,workerCredential));
const codexVoice=new CodexVoiceCalls(async id=>{
  await ownerInference.device.isManaged();ownerInference.device.assertPersonal();
  if(codexServer.hasSession(id))return codexServer.voiceBinding(id);
  const {session}=await adapter.read(id,1,{metadataOnly:true});
  if(session.id!==id||session.archived)throw Object.assign(new Error('此会话不能开始语音聊天。'),{status:409});
  await codexBridge.subscribeThread(id);
  return {threadId:id,rpc:codexBridge};
});
activeVoiceCalls=()=>codexVoice.inFlight;
const codexControls=withCodexControlSubmissions({
  voice:codexVoice,
  dismiss:async(threadId:string,body:import('../shared/codex-interactions.js').CodexInteractionDismiss)=>{const result=await codexAsyncQuestions.dismiss(threadId,body);interactionChanged(threadId);return result;},
  setAutoApproval:(threadId:string,enabled:boolean)=>codexAutoApprovals.set(threadId,enabled),
  approvalActivity:(threadId:string)=>codexAutoApprovals.activity(threadId),
  list:async(threadId:string,source?:import('../shared/codex-interactions.js').CodexInteractionSource,priority?:import('./adapters/codex-history-reader.js').CodexHistoryPriority)=>{
    const view=await readControls(threadId,source,priority);
    pendingCounts?.observe(view);
    return {...view,autoApproval:codexAutoApprovals.view(threadId)};
  },
  answer:async(threadId:string,body:import('../shared/codex-interactions.js').CodexInteractionAnswer)=>{
    const result=await (body.requestId.startsWith('async:')?codexAsyncQuestions.answer(threadId,body):codexInteractions.answer(threadId,body));
    interactionChanged(threadId);return result;
  },
  queue:(threadId:string)=>codexSync.queue(threadId),
  actOnQueue:(threadId:string,body:import('../shared/codex-interactions.js').CodexQueueAction)=>codexSync.submitQueueAction(threadId,body),
},codexQuestionDismissals.submissions,(threadId,questionId)=>codexAsyncQuestions.submission(threadId,questionId));
pendingCounts=new CodexPendingCounts({list:readControls},Date.now,notifyDirectory);
const uwStore = new UwStore(resolve(dataDir,'uw.sqlite'));
const uwDocuments = new UwDocuments({
  onRuntime:hostCapabilities.recordRuntime,
  sessionFiles,
  directory:resolve(dataDir,'uw-documents'),
  python:process.env.UW_PDF_PYTHON??resolve(dataDir,'pdf-editor-venv/bin/python'),
  worker:documentWorker(projectRoot,'uw-document-worker.py'),
  assertThread:async threadId=>{
    if(codexServer.hasSession(threadId)||workspace.managedSession(threadId))return;
    const detail=await adapter.read(threadId,1,{metadataOnly:true});
    if(detail.session.id!==threadId||detail.session.archived)throw Object.assign(new Error('当前会话不可编辑文件。'),{status:409});
  },
  resolveCwd:async threadId=>codexServer.hasSession(threadId)?codexServer.fileContext(threadId).cwd:workspace.managedSession(threadId)?.cwd??(await adapter.read(threadId,1,{metadataOnly:true})).session.cwd,
  prepareImages:async paths=>{
    const ids:string[]=[];
    for(const path of paths)ids.push((await codexImages.save(await readFile(path),basename(path))).id);
    return ids;
  },
});
const previewCacheTimer=setInterval(()=>{void uwDocuments.collectPreviewCache().catch(()=>{});},60000);previewCacheTimer.unref();
const sessionInputs=new SessionFileInputs({dataDir,files:sessionFiles,images:codexImages,documents:uwDocuments});
fileReferences=new FileReferenceRegistry({directory:join(dataDir,'file-manager.json.sources'),documents:uwDocuments,source:adapter,enabled:()=>!desktopUpgradeBlocked(dataDir),onChange:threadId=>broadcast({type:'documents.changed',threadId})});
codexBridge.onEvent(event=>{if(['item/completed','turn/completed'].includes(event.method)){const id=(event.params as {threadId?:unknown}|undefined)?.threadId;if(typeof id==='string')fileReferences?.notify(id);}});
// Resolve the original thread on the host. Clients never select a project or
// credential by including identifiers in a UW task request.
modelService.configureWorkspace({
 targets:()=>{
  const directory=workspace.directory();
  const projects=directory.projects.filter(p=>!p.collaboration&&!p.systemGroup).map(({id,name})=>({id,name}));
  const available=new Set(projects.map(p=>p.id));
  const sessions=directory.sessions.filter(s=>!s.archived&&s.agent==='codex'&&!!(s.nativeThreadId||s.executionDriver==='codex-server')&&available.has(s.projectId))
   .map(({id,title,projectId})=>({id,name:title,projectId}));
  // Standalone Server sessions can predate a workspace entry. Never bypass
  // an archived/moved workspace entry with the Server's older project ID.
  const linked=new Set(directory.sessions.map(s=>s.id));
  for(const s of codexServer.directory().sessions){
   if(!linked.has(s.id)&&s.projectId&&available.has(s.projectId)&&!s.inferenceSource){
    sessions.push({id:s.id,name:s.title,projectId:s.projectId});
   }
  }
  return {projects,sessions};
 },
 session:threadId=>{
  let id:string;
  if(codexServer.hasSession(threadId))id=threadId;
  else {
   try{id=workspace.settings(threadId).sessionId;}
   catch(error){if((error as {status?:number}).status===404)return null;throw error;}
  }
  const session=workspace.displaySession(id);
  if(!session&&codexServer.hasSession(id)){
   const server=codexServer.session(id);
   if(!server.projectId||server.inferenceSource)return null;
   const project=workspace.getProject(workspace.displayProjectId(server.projectId));
   return project&&!project.collaboration&&!project.systemGroup?{id,projectId:project.id}:null;
  }
  if(!session||session.archived||session.agent!=='codex')return null;
  const project=workspace.getProject(session.projectId);
  return project&&!project.collaboration&&!project.systemGroup?{id:session.id,projectId:session.projectId}:null;
 },
});
const uwPorts=createServerUwPorts(codexServer,adapter,codexSync);
const uw = new UwService({store:uwStore,...uwPorts,driverFactory:createUwDriver,projectRoot,dataDir,onChange,modelService,
  model:()=>modelService.defaultModel(),isConfigured:threadId=>modelService.configured(threadId),resolveAttachments:ids=>codexImages.resolve(ids),
  openDocument:(threadId,path)=>uwDocuments.open(threadId,path,undefined,{convertToPages:false})});
modelService.configureLifecycle({busy:()=>runtime.modelBusy()||uw.modelBusy()||browser.modelBusy()||harnessSupervisor.modelBusy(),invalidate:()=>runtime.resetConnection()});
const uwPdf = new UwPdfPreviews({dataDir,onRuntime:hostCapabilities.recordRuntime});
let setupRestarting=false;
const onSetupRestart=()=>{
  const refuse=()=>Object.assign(Error('请使用云舱的启动入口运行服务后，再启用连接。'),{status:409});
  if(setupRestarting)throw Object.assign(Error('正在重新启动，请稍候。'),{status:409});
  if(!existsSync(resolve(dataDir,'computer-enrollment.json')))throw refuse();
  let identity;try{identity=JSON.parse(readFileSync(resolve(dataDir,'server-process.json'),'utf8'));}catch{throw refuse();}
  if(identity.pid!==process.pid||identity.root!==projectRoot||!existsSync(resolve(projectRoot,'scripts/restart-after-setup.mjs')))throw refuse();
  setupRestarting=true;
  const restart=spawn(process.execPath,[resolve(projectRoot,'scripts/restart-after-setup.mjs')],{cwd:projectRoot,env:{...process.env,MAC_BUTLER_DATA_DIR:dataDir,MAC_BUTLER_ROOT:projectRoot},detached:true,stdio:'ignore'});
  restart.once('error',()=>{setupRestarting=false;});restart.unref();
};
// Explicit rollout switch; historical rounds retain their saved transport.
const dshDecisionTransport=process.env.MAC_BUTLER_DSH_DECISION_TRANSPORT??'json-v1';
if(dshDecisionTransport!=='json-v1'&&dshDecisionTransport!=='plugin-v1')throw Error('Invalid MAC_BUTLER_DSH_DECISION_TRANSPORT');
const orchestration = process.env.MAC_BUTLER_ORCHESTRATION_ENABLED === '1'
  ? new OrchestrationService({ dataDir: resolve(dataDir, 'orchestration'), codexBin: process.env.MAC_BUTLER_ORCHESTRATION_CODEX,
    smart:{leader:{decisionTransport:dshDecisionTransport},model:process.env.MAC_BUTLER_CODE_WORKER_MODEL||'deepseek-flash',credential:workerCredential} })
  : undefined;
// Opt-in separately from the text console. No implicit repository enrollment.
const codeProduct = process.env.MAC_BUTLER_CODE_TASKS_ENABLED === '1'
  ? new CodeProductService({credential:workerCredential,dataDir:resolve(dataDir,'code-tasks'),leader:{decisionTransport:dshDecisionTransport,model:process.env.MAC_BUTLER_CODE_WORKER_MODEL||'deepseek-flash',credential:workerCredential},codexBin:process.env.MAC_BUTLER_ORCHESTRATION_CODEX??'',model:process.env.MAC_BUTLER_CODE_MODEL??'',profiles:process.env.MAC_BUTLER_CODE_PROFILES?readCodeProfiles(process.env.MAC_BUTLER_CODE_PROFILES):[],...(process.env.MAC_BUTLER_CODE_CREDENTIAL_FILE&&process.env.MAC_BUTLER_CODE_WORKER_MODEL?{gateway:{workerModel:process.env.MAC_BUTLER_CODE_WORKER_MODEL,credentialSource:{kind:'butler' as const}}}:{})})
  : undefined;
const planDataDir=resolve(dataDir,'gpt-plans');
// Reuse the existing opt-in and identities; never start historical work through this additive controller.
const superagent=orchestration?.smart?.leader?new SuperagentService(resolve(dataDir,'superagent'),superBackend(orchestration.smart,codeProduct),{memoryProvider:{
  list:()=>workspace.directory().sessions.filter(s=>!s.archived&&s.nativeThreadId).map(s=>({id:s.id,title:s.title,binding:JSON.stringify([s.projectId,s.agent,s.nativeThreadId])})),
  load:async(id,binding)=>{
    const valid=()=>{const s=workspace.displaySession(id);return s&&!s.archived&&JSON.stringify([s.projectId,s.agent,s.nativeThreadId])===binding;};
    if(!valid())throw Object.assign(Error('SUPER_MEMORY_SOURCE_CHANGED'),{code:'SUPER_MEMORY_SOURCE_CHANGED'});
    const snapshot=await sessionDialogue.sync(id);
    if(!valid())throw Object.assign(Error('SUPER_MEMORY_SOURCE_CHANGED'),{code:'SUPER_MEMORY_SOURCE_CHANGED'});
    return snapshot;
  },
}}):undefined;
const gptPlans=orchestration?.smart?.leader?new GptPlanService(planDataDir,gptPlanBackend(orchestration.smart,codeProduct)):undefined;
const gptPlanBridge=gptPlans?new GptPlanBridge(planDataDir,`http://127.0.0.1:${port}/`,gptPlans):undefined;
await gptPlanBridge?.listen();
notifications=new NotificationService({dataDir,computerName:hostname(),isOwnerActive:owner=>owner==='local'||owner.startsWith('public:')&&!!publicAccess?.isSessionValid(owner.slice(7))||owner.startsWith('remote:')&&mobileAccess.isSessionValid(owner.slice(7))});
notificationSources=new NotificationSources({orchestration:()=>{const overview=readAgentTaskOverview({orchestration,code:codeProduct,plans:gptPlans,superagent});if(overview.warnings.length)throw Error('协作状态尚未完整同步');return agentTaskObservations(overview.tasks);},codex:adapter,zcode:{available:()=>true,list:options=>hostApplications.sessions('zcode',options),read:(id,limit)=>hostApplications.session('zcode',id,limit)},tasks:()=>store.notificationStates(),uw:()=>uwStore.notificationStates(),discussions:()=>uwChatGptStore.notificationStates(),title:id=>workspace.getSession(id)?.title??workspace.directory().sessions.find(s=>s.nativeThreadId===id)?.title??'会话',inputs:async id=>{const view=await codexControls.list(id,undefined,'background');return notificationInputs(view);}});
notifications.start(()=>notificationSources!.read(),event=>notificationSources!.inputCurrent(event));
const phonePlanner=phoneCodexPlanner(resolve(dataDir,'account-phones'),()=>hostSetup.installation.executable,async()=>{
  await ownerInference.device.isManaged();ownerInference.device.assertPersonal();
});
const astraPlanner=createAstraPlanner(resolve(dataDir,'trip-astra-low'),()=>hostSetup.installation.executable);
const tripAstra:AstraPlan=(instructions,text,signal,guard)=>personalModelGate.run(()=>
  astraPlanner(instructions,text,signal,()=>{guard();ownerInference.device.assertPersonal();}));
function notifyWorkspaceSession(id:string){
  notifyCodexSession(id);
  notifications?.workspaceChanged(()=>workspace.getSession(id),()=>workspace.desktopBinding(id,'zcode').id);
}
const app = createApp({applications:hostApplications,tripAstra,jevShadow:jevShadowConfig(process.env),phonePlanner,codexTeams,sessionBodyChanged:notifyWorkspaceSession,sessionDeliveryChanged:threadId=>notifyLive({type:'deliveries.changed',threadId}),sessionReadRevision:id=>bodyRevisions.get(id)??allBodies,friendsChanged:()=>notifyLive({type:'workspace.resource',resource:'friends'}),directoryThreadRevision:id=>directoryRevisions.get(id)??0,directoryChanged:notifyDirectory,codexPendingCounts:pendingCounts,codexCatalogActivity:catalogActivity,roomInferenceDevice:ownerInference.device,nativeInferenceStatus:id=>nativeDesktopInference?.bindingStatus(id),ownerSessions:ownerSessionHost,ownerInference:ownerInference.host,sessionDialogue,roomInterrupt:async(threadId,turnId)=>{await codexBridge.request('turn/interrupt',{threadId,turnId});},mail,mailOAuth,loginHandoff,nativeSessionGateway,nativePageGateway,superagent,gptPlans,gptPlanBridge,codeProduct,orchestration,activeNativeNetworkStreams:()=>nativeNetwork?.activeStreams??0,codexServer,humanBrowser,hostScreen,credentialVault,onFileReferenceObserved:detail=>{void fileReferences?.observe(detail).catch(()=>console.warn('Session file registration observation unavailable.'));},bindNativeNetwork:(wire,context)=>{context.assertAuthorized();nativeNetwork!.attach(wire,(context.principal!.preview?'preview:':'')+'public:'+context.principal!.sessionId);},browserLabRuntime:createBrowserLabRuntime({root:resolve(dataDir,'browser-lab')}),onFilePreferencesChange:()=>broadcast({type:'documents.changed'}),notifications,agents,bindVerification:(wire,authorized)=>bindVerificationSession(wire,browser,authorized),bindBrowser:(wire,context)=>{const owner=chromeBrowserOwner(context);return bindBrowserStream(wire,{open:(scope,guard)=>{if(!chromeBrowser.stream)throw Object.assign(Error('Browser stream unavailable'),{status:503});return chromeBrowser.stream(owner,scope,guard);}},()=>{try{context.assertAuthorized();return true;}catch{return false;}});},hostCapabilities,developerPreviewOrigin:process.env.MAC_BUTLER_DEVELOPMENT_PREVIEW_ORIGIN,browser,chatGptBrowser,chromeBrowser,onSetupRestart, store, adapter, runtime, projectRoot, dataDir, modelService, get credentialConfigured(){return modelService.configured();}, token, onChange, codexSync, codexControls, codexAccount, codexSettings, gptDesktopMode, codexWorkspace,workspace,codexActivity, uw, uwPdf, uwDocuments,sessionInputs,sessionFiles,uwChatGpt,chatGptProvider, codexSidebar:new CodexSidebarReader({codexHome}), mobileAccess,mobileNetwork,onMobileRevoke:()=>{closeInvalidFileSockets();mobileSockets.closeInvalid();nativeNetwork?.closeInvalid();},publicAccess,onPublicRevoke:()=>{closeInvalidFileSockets();nativeNetwork?.closeInvalid();publicSockets?.closeInvalid();browserLab?.closeInvalid();browserPlugin?.closeInvalid();} });
invalidateNativeSidebar=app.locals.invalidateNativeDirectory;
invalidateLiveDirectory=ids=>app.locals.invalidateLiveDirectory(ids);
ownerInference.start();
void modelService.ensureKeeper().then(()=>onChange(),()=>modelService.refreshAccountModel()).catch(()=>{});
const automaticAcceptance=(orchestration||codeProduct)?startAutomaticAcceptance(app.locals.acceptance,()=>readAgentTaskOverview({orchestration,code:codeProduct,plans:gptPlans,superagent},{refreshNative:false})):undefined;
app.locals.syncAcceptance=automaticAcceptance?.scan;
directManager=app.locals.directManager;browserLab=app.locals.browserLab;browserPlugin=app.locals.browserPlugin;
const stopConnectionMonitor=app.locals.connectionDiagnostics.startHostMonitor();
const server = createServer((request,response)=>{
 if(process.platform==='win32'&&request.url==='/api/host/shutdown'){
  const launchId=process.env.MAC_BUTLER_LAUNCH_ID;
  if(request.method!=='POST'||request.headers.origin!==undefined||!launchId||request.headers['x-butler-launch-id']!==launchId){response.writeHead(403);response.end();return;}
  response.writeHead(202);response.once('finish',()=>void shutdown());response.end();return;
 }
 app(request,response);
});
const publicServer=publicAccess?createPublicServer(app):undefined;
const previewSockets=previewSocketRegistry(sockets,app.locals.previewEnabled);
app.locals.closePreviewSockets=()=>{closeInvalidFileSockets();previewSockets.closeInvalid();nativeNetwork?.closeInvalid();};
// One inventory and one set of parent watchers for M Space and standalone Office.
const stopDocumentSync = watchDocumentSources({
  documents:{syncSources:async()=> (await Promise.all([uwDocuments.syncSources(),(app.locals.officeDocuments as UwDocuments).syncSources()])).flat()},
  enabled: () => sockets.clients.size > 0||!!directManager?.hasPeers(),
  onChange: threadId => broadcast({ type: 'documents.changed', threadId }) });
const nativeChanges = watchNativeChanges({
  codexHome, documentsDirectory: resolve(dataDir, 'uw-documents'),
  changedThreads:source=>adapter.changedThreads(source),
  onCatalogChange:nativeDirectoryChanged,
  onInventoryChange:stopDocumentSync.refresh,
  onQueueChange:()=>notifyLive({type:'queue.changed'}),
  onResultFile: (threadId,path) => uwDocuments.receiveResultFile(threadId,path),
  onEvent: event=>{if(event.type==='documents.changed')fileReferences?.notifyDocuments(event.threadId);broadcast(event);}
});
const nativeChromeSockets=new WebSocketServer({noServer:true,maxPayload:DAILY_CHROME_LIMITS.nativeMessageBytes,perMessageDeflate:false});
const nativeNetworkPolicy=new BrowserNetworkPolicy([],{upstreamProxy:browserUpstream,syntheticDns:true});
nativeNetwork=new NativeNetworkGateway({policy:nativeNetworkPolicy,connectOnlyOffice:signal=>connectOnlyOffice(dataDir,signal),authorized:owner=>{
 if(desktopUpgradeBlocked(dataDir))return false;
 if(owner.startsWith('preview:')){if(!app.locals.previewEnabled())return false;owner=owner.slice(8);}
 if(owner.startsWith('public:'))return !!publicAccess?.isSessionValid(owner.slice(7));
 if(owner.startsWith('mobile:'))return mobileAccess.isSessionValid(owner.slice(7));
 return owner==='local';
}});
// A multiplexed website frame adds a 5-byte stream header. Legacy stream frames remain capped at 16 KiB by the gateway.
const nativeNetworkSockets=new WebSocketServer({noServer:true,maxPayload:16384+5,perMessageDeflate:false});
const nativePageSockets=new WebSocketServer({noServer:true,maxPayload:PAGE_BYTES,perMessageDeflate:false});
const nativeSessionSockets=new WebSocketServer({noServer:true,maxPayload:NATIVE_SESSION_BYTES,perMessageDeflate:false});
for(const listener of [server,...(publicServer?[publicServer]:[])])listener.on('upgrade', (request, socket, head) => {
  if(hasPairedRoomCookie(request.headers.cookie)){socket.destroy();return;}
  if(request.url==='/api/native/desktop-pages'){
    if(listener!==server||!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(request.socket.remoteAddress??'')||request.headers.origin!==undefined){socket.destroy();return;}
    nativePageSockets.handleUpgrade(request,socket,head,ws=>nativePageGateway.attachHost(ws,{authorization:request.headers.authorization,origin:request.headers.origin,receiverHeader:request.headers['x-cloustra-page-receiver']}));return;
  }
  if(request.url==='/api/native/desktop-session'){
    if(listener!==server||!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(request.socket.remoteAddress??'')||request.headers.origin!==undefined){socket.destroy();return;}
    nativeSessionSockets.handleUpgrade(request,socket,head,ws=>nativeSessionGateway.attachHost(ws,{authorization:request.headers.authorization,origin:request.headers.origin}));return;
  }
  if(request.url==='/api/native/daily-chrome'||request.url==='/api/native/desktop-browser'){
    if(listener!==server||!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(request.socket.remoteAddress??'')||request.headers.origin!==undefined){socket.destroy();return;}
    nativeChromeSockets.handleUpgrade(request,socket,head,ws=>(request.url==='/api/native/desktop-browser'?nativeBrowserBridge:dailyChromeBridge).attach(ws,{authorization:request.headers.authorization,origin:request.headers.origin}));return;
  }
  const auth=authorizeEvents(request,mobileAccess,token,publicAccess,app.locals.previewEnabled);
  if(!auth.allowed){socket.end(eventRejection(auth));return;}
  if(request.headers['sec-websocket-protocol']===PAGE_PROTOCOL){
    const owner=(request.headers['x-butler-preview']==='1'?'preview:':'')+(auth.publicSessionId?`public:${auth.publicSessionId}`:auth.sessionId?`mobile:${auth.sessionId}`:'local');
    const authorized=()=>!desktopUpgradeBlocked(dataDir)&&(request.headers['x-butler-preview']!=='1'||app.locals.previewEnabled())&&(auth.publicSessionId?!!publicAccess?.isSessionValid(auth.publicSessionId):auth.sessionId?mobileAccess.isSessionValid(auth.sessionId):true);
    nativePageSockets.handleUpgrade(request,socket,head,ws=>nativePageGateway.attach(ws,{owner,host:false,nativeHeader:request.headers['x-cloustra-pages'],authorized}));return;
  }
  if(request.headers['sec-websocket-protocol']===NATIVE_SESSION_PROTOCOL){
    const authorized=()=>!desktopUpgradeBlocked(dataDir)&&(request.headers['x-butler-preview']!=='1'||app.locals.previewEnabled())&&(auth.publicSessionId?!!publicAccess?.isSessionValid(auth.publicSessionId):auth.sessionId?mobileAccess.isSessionValid(auth.sessionId):true);
    nativeSessionSockets.handleUpgrade(request,socket,head,ws=>nativeSessionGateway.attachClient(ws,{nativeHeader:request.headers['x-cloustra-native-session'],authorized}));return;
  }
  if(request.headers['sec-websocket-protocol']===NATIVE_NETWORK_PROTOCOL){
    const owner=(request.headers['x-butler-preview']==='1'?'preview:':'')+(auth.publicSessionId?`public:${auth.publicSessionId}`:auth.sessionId?`mobile:${auth.sessionId}`:'local');
    nativeNetworkSockets.handleUpgrade(request,socket,head,ws=>nativeNetwork!.attach(ws,owner,request.headers['x-cloustra-network-mux']==='1'));return;
  }
  const authorizeSession=():{accessMode:'local'|'remote'|'public';csrfToken:string;publicSessionId?:string}|null=>{
      if(request.headers['x-butler-preview']==='1'&&!app.locals.previewEnabled())return null;
      if(auth.publicSessionId){const session=publicAccess?.getActiveSession(auth.publicSessionId);return session?{accessMode:'public',csrfToken:session.csrfToken,publicSessionId:auth.publicSessionId}:null;}
      if(auth.sessionId)return mobileAccess.isSessionValid(auth.sessionId)?{accessMode:'remote',csrfToken:token}:null;
      return {accessMode:'local',csrfToken:token};
    };
  if([SESSION_FILE_PROTOCOL,SESSION_FILE_RANGE_PROTOCOL,SESSION_FILE_BINARY_PROTOCOL].includes(String(request.headers['sec-websocket-protocol']))){
    if(fileSockets.clients.size>=16||desktopUpgradeBlocked(dataDir)){socket.destroy();return;}
    const authorize=()=>{if(desktopUpgradeBlocked(dataDir))return null;const base=authorizeSession(),principal=app.locals.fileSocketPrincipal(auth,request.headers['x-butler-preview']==='1');return base&&principal?{...base,principal}:null;};
    if(!authorize()){socket.destroy();return;}
    fileSockets.handleUpgrade(request,socket,head,ws=>{fileAuthorities.set(ws,authorize);bindSessionFileSocket(ws,{transfers:app.locals.directTransfers,authorize,uploadRanges:request.headers['sec-websocket-protocol']!==SESSION_FILE_PROTOCOL,binaryFiles:request.headers['sec-websocket-protocol']===SESSION_FILE_BINARY_PROTOCOL});});return;
  }
  sockets.handleUpgrade(request,socket,head,ws=>{previewSockets.track(ws,request);mobileSockets.track(ws,auth.sessionId);publicSockets?.track(ws,auth.publicSessionId);
    const channel=workspaceChannel(ws.protocol);
    bindConnectionHealth(ws,authorizeSession);
    livePeers.set(ws,bindWorkspaceLive(ws,{
      channel,
      authorize:()=>desktopUpgradeBlocked(dataDir)?null:authorizeSession(),execute:app.locals.executeRemote,
      nativeFeed,hasNativeBaseline:app.locals.hasNativeBaseline,resumeNative:app.locals.resumeNative,watchManaged:app.locals.watchManaged,
      nativeThread:id=>{
        const session=workspace.getSession(id);
        return session?.agent==='codex'&&session.executionDriver!=='codex-server'&&!session.archived?session.nativeThreadId??undefined:undefined;
      },
      readDirectory:cursor=>app.locals.readDirectoryUpdate(cursor),
    }));
    if(channel!=='body')bindSessionMessageSocket(ws,{execute:app.locals.executeRemote,authorize:authorizeSession});
    if(channel!=='state'){sockets.emit('connection',ws,request);return;}
    bindSessionSyncSocket(ws,{execute:app.locals.executeRemote,authorize:authorizeSession,onDiagnostic:app.locals.connectionDiagnostics.observeSocket(ws,authorizeSession)});
    bindVerificationSocket(ws,browser,()=>
    (request.headers['x-butler-preview']!=='1'||app.locals.previewEnabled())&&
    (auth.publicSessionId?!!publicAccess?.isSessionValid(auth.publicSessionId):auth.sessionId?mobileAccess.isSessionValid(auth.sessionId):true));const owner=app.locals.browserSocketOwner?.(auth) as import('../shared/chrome-browser.js').BrowserOwner|undefined;if(owner)bindBrowserSocket(ws,chromeBrowser,owner,()=>
    (request.headers['x-butler-preview']!=='1'||app.locals.previewEnabled())&&
    (auth.publicSessionId?!!publicAccess?.isSessionValid(auth.publicSessionId):auth.sessionId?mobileAccess.isSessionValid(auth.sessionId):true));sockets.emit('connection',ws,request);});
});
const stopRecoveryListener=codexBridge.onEvent(event=>{
 if(event.method==='butler/connectionClosed')sharing.lost();
});
async function connectAndOpenDesktop(){
 const state=await sharing.connect();
 if(!state.canSend||!codexBridge.desktopLaunchArguments||process.env.BUTLER_NATIVE_CHANNEL!=='development'||desktopUpgradeBlocked(dataDir))return;
 if(hostCapabilities.installation().desktop)await hostApplications.openSharedDesktopIfClosed().catch(()=>console.warn('尚未确认 ChatGPT 与云舱共享同一服务，请查看功能状态。'));
}
// Leave headroom for the launcher's health deadline on a cold or offline host.
// A slow repair continues with the same promise and cannot report early success.
if(preparingDocuments){
 if(!process.env.MAC_BUTLER_LAUNCH_ID)await preparingDocuments;
 else{
  let deadline:NodeJS.Timeout|undefined;
  try{
   await Promise.race([preparingDocuments,new Promise<void>(done=>{
    deadline=setTimeout(done,process.platform==='win32'?60000:5000);
   })]);
  }finally{clearTimeout(deadline);}
 }
}
server.listen(port, '127.0.0.1', () => { void connectAndOpenDesktop().catch(()=>sharing.lost());fileReferences?.start();store.recoverInterrupted(); writeFileSync(resolve(dataDir, 'server.pid'), String(process.pid), { mode: 0o600 }); console.log(`Cloustra ready: http://127.0.0.1:${port}`); });
publicServer?.listen(publicConfig!.port,'127.0.0.1',()=>console.log(`Cloustra public relay ready: ${publicAccess!.origin} (loopback :${publicConfig!.port})`));
for(const listener of [server,...(publicServer?[publicServer]:[])])listener.on('error',error=>{console.error(error instanceof Error?error.message:'Server failed');void shutdown(1);});
const refresh = setInterval(()=>{startCloudIfReady();mobileSockets.closeInvalid();broadcast({type:'heartbeat'});}, 10000); refresh.unref();
let checkingMobile=false;
const mobileTimer=setInterval(()=>{
  if(desktopUpgradeBlocked(dataDir)||checkingMobile||!mobileAccess.remoteConfig())return;checkingMobile=true;
  void mobileNetwork.status().catch(()=>{}).finally(()=>{checkingMobile=false;mobileSockets.closeInvalid();});
},30000);mobileTimer.unref();
let reconciling=false;
const syncTimer=setInterval(()=>{
  if(desktopUpgradeBlocked(dataDir)||reconciling)return;reconciling=true;
  void codexSync.reconcile('timer').catch(()=>{}).finally(()=>{reconciling=false;observeAgentDeliveries();});
},2000);syncTimer.unref();
let uwReconciling=false;
const uwTimer=setInterval(()=>{
  if(desktopUpgradeBlocked(dataDir)||uwReconciling)return;uwReconciling=true;
  void uw.reconcile('timer').catch(()=>{}).finally(()=>{uwReconciling=false;});
},2000);uwTimer.unref();
let stopCloudInbox=()=>{},cloudStarted=false;
function startCloudIfReady(){if(cloudStarted||desktopUpgradeBlocked(dataDir))return;cloudStarted=true;
 if(!startupDocuments)void documentSetup.start(false)?.then(reportDocuments);
 stopCloudInbox=publicAccess?startCloudInboxConnector({dataDir,origin:publicAccess.origin,
  devices:()=>publicAccess.cloudDevices(),validDevice:id=>publicAccess.isSessionValid(id),revoke:id=>{publicAccess.revoke(id);publicSockets?.closeInvalid();directManager?.closeInvalid();browserLab?.closeInvalid();browserPlugin?.closeInvalid();},
  threads:async()=>(await adapter.list({archived:false,limit:200})).items.map(item=>({id:item.id,title:item.title.slice(0,300)})),
  canSend:async()=>!desktopUpgradeBlocked(dataDir)&&(await codexSync.status()).canSend,receipt:(threadId,id)=>codexSync.receipt(threadId,id),send:(threadId,input)=>codexSync.send(threadId,input),
}):()=>{};}startCloudIfReady();
const stopComputerTunnel=publicConfig?startComputerTunnel(dataDir,publicConfig.port,record=>app.locals.connectionDiagnostics.observeTunnel(record)):()=>{};
let closing = false;
async function shutdown(exitCode=0) {
  if (closing) return; closing = true; documentSetupAbort.abort(); stopRecoveryListener();sharing.close();await automaticAcceptance?.close(); await app.locals.closeJevShadow?.(); clearInterval(refresh);clearInterval(syncTimer);clearInterval(mobileTimer);clearInterval(uwTimer);clearInterval(hostTimer);
  stopConnectionMonitor(); nativeChanges.close(); stopDocumentSync();await fileReferences?.close();await app.locals.closePersonalMonitor?.();await notifications?.close();
  for(const ws of fileSockets.clients)ws.close();fileSockets.close();
  for (const ws of sockets.clients) ws.close(); sockets.close(); server.close(); publicServer?.close();
  await app.locals.settlePreview();
  await gptPlanBridge?.close();await gptPlans?.close();
  await app.locals.closeCopilot?.();
  await app.locals.closeRoomCoordinator?.();
  await app.locals.closeSessionImages?.();
  await superagent?.close();
  await codeProduct?.close();
  await orchestration?.close();
  app.locals.closePhoneDevices?.();
  await codexVoice.close();
  await codexTeams.close();
  await nativeDesktopInference?.restoreLocalSources().catch(()=>console.warn('Native routes may need a manual restore after shutdown.'));
  await closeInferenceBodies(ownerInference.device,[async()=>{await nativeDesktopInference?.close();},()=>runtime.close(),()=>harnessSupervisor.close(),()=>uw.close(),()=>browser.close(),async()=>{codexServer.close();await ownedCodexInference.close();}]).catch(()=>console.warn('Original inference tasks may need receipt reconciliation after shutdown.'));
  stopComputerTunnel();stopCloudInbox();
  await agents.close(); await harnessSupervisor.close(); agentStore.close();
  await directManager?.close();
  nativeNetwork?.close();nativeNetworkSockets.close();nativeNetworkPolicy.close();
  nativeSessionGateway.close();nativeSessionSockets.close();nativePageGateway.close();nativePageSockets.close();
  await webInboxSync.close();
  await mail.close();
  await uwPdf.close();
  await browser.close(); browserStore.close();
  await browserLab?.close();await browserPlugin?.close();await app.locals.wordProjection?.close();await browserControl?.close();await chromeBrowser.close();await standaloneBrowser.close();nativeBrowserBridge.dispose();dailyChromeBridge.dispose();nativeChromeSockets.close();await chatGptBrowser.close();await humanChromeHost.close();chatGptBrowserStore.close();
  await uw.close();uwStore.close();clearInterval(previewCacheTimer);await app.locals.onlyOfficeViews.dispose();await app.locals.officeDocuments?.close();await uwDocuments.close();sessionFiles.close();
  await sessionBridge?.close();await humanBrowser.close();
  credentialVault.close();
  await uwChatGpt.close();uwChatGptStore.close();await chatGptProvider.close();
  await codexAccount.drain();codexAccount.close();
  await codexSettings.drain();codexSettings.close();
  codexActivity.close();codexAutoApprovals.close();codexInteractions.close();await codexBridge.close(); await codexSync.drain(); codexQuestionDismissals.close();codexDeliveryStore.close();await codexWorkspace.drain();await adapter.close();codexWorkspace.close();
  await app.locals.closeFriends?.();await app.locals.closeBrainMessages?.();await app.locals.closeSocialAgent?.(); await runtime.close(); modelService.close(); await app.locals.closeUploadTransfers?.(); app.locals.closeMspaceShares?.();app.locals.closeWebSpaces?.();await app.locals.closeSponsoredAgents?.(); await workspace.close(); store.close();
  const pid = resolve(dataDir, 'server.pid'); if (existsSync(pid) && readFileSync(pid, 'utf8') === String(process.pid)) unlinkSync(pid);
  releaseLock();
  process.exit(exitCode);
}
process.on('SIGINT',()=>void shutdown()); process.on('SIGTERM',()=>void shutdown());
