import {sessionFileId} from '../shared/agent-workspace';
import {readInterfaceLanguage, uiText, useInterfaceLanguage} from './language';
import {LanguagePicker} from './LanguagePicker';
import type {MarketPage} from './personal/market-page';
import {isPersonalArea,personalNames} from '../shared/personal/domain';
import './town-access.css';
import {TownFunctionContext,type TownFunction} from './town/TownFunctionContext';
import {useTownDirectory} from './town/town-data';
import {useSessionAttention} from './use-session-attention';
import {workspaceSessionSummary} from './workspace-session-summary';
import {SessionActivityContext} from './SessionActivityTabs';
import {useOpenClipboard} from './Clipboard';
import {createPortal} from 'react-dom';
import {DesktopNavigation} from './DesktopNavigation';
import {openConference} from './meetings/open-conference';
import {WorkspaceWebTabs} from './WorkspaceWebTabs';
import {readDesktopPreferences,writeDesktopPreferences} from './desktop-workspace-view';
import {useSyncExternalStore} from 'react';
import {readMarketPage,updateMarketLocation} from './application-routing';
import './navigation-shell.css';
import {PhoneWorkspaceBar, PhoneWorkspaceNavigation, usePhoneWorkspace} from './PhoneWorkspace';
import {RecentSessionsPage} from './RecentSessionsPage';
import {AndroidWorkspace,isAndroidWorkspace,type AndroidDestination} from './AndroidWorkspace';
import {BrowserWorkspace,WideWebTabs} from './AndroidWorkspaceNavigation';
import {enterWebDetail,leaveWebNavigation,showWebList,webWorkspaceList} from './web-workspace';
import {readAndroidTab} from './android-workspace-view';
import {acknowledgeDesktopLaunch,openFeatureStatusOnLaunch,subscribeDesktopView,takeDesktopSurface,type DesktopSurface} from './desktop-workspace-view';
import {readColorPreference,readInterfaceTheme,readTownScenery} from './theme';
import type {TownSurface} from './town/TownWorkspace';
import {usePreparePostOffice} from './town/TownMailIndicator';
import {WorkspaceMore,openWorkspaceMenu,useNativeWorkspaceBar,type Navigate,WorkspaceAppLinks,useWorkspacePins} from './WorkspaceNavigation';
import {WorkspaceSearch} from './WorkspaceSearch';
import {FileInviteContext,type FileInvite} from './FileCenterButton';
import {getAccessSignal as fileAccessSignal} from './api';
import {computerStorageKey as fileScope} from './computer-scope';
import {WorkbenchLayout} from './WorkbenchLayout';
import {leaveWorkbenchDocument,type WorkbenchTaskDraft} from './workbench-actions';
import {CopilotEntry} from './copilot/CopilotEntry';
import {AccountWorkspaceGate} from './AccountDevices';
import {useDelayedWarning} from './connection-feedback';
import {HumanBrowserConnection} from './human-browser/HumanBrowserPanel';
import {errorText} from './api';
import {openAccountMessages} from './account-page';
import {COMMUNITY_HALL_NAME} from './town/workspace-buildings';
import {notificationTarget,notificationDestination,listenToPhoneNotifications} from './notification-client';
import {workspaceSessionCache,readSharedWorkspaceDirectory} from './workspace-session-cache';
import {isOfflineSessionDeleted} from './offline-sessions';
import type {TownNavigationRequest} from './town/TownWorkspace';
import {DirectConnection,useDirectConnection} from './DirectConnection';
import {DesktopTransferProgress} from './DesktopTransferProgress';
import {WorkflowHome} from './WorkflowHome';
import {OfficeSessionAddress,ProjectSessionNavigation,OfficeProjectOutlet,type OfficeProjectPane,type ProjectLinkOptions,type TownSessionAddress} from './town/office-session-address';
import {readWorkspaceSelection,rememberWorkspaceSelection,writeWorkspaceSessionLocation,sessionInProject} from './app-workspace-client';
import type {AppWorkspaceSession} from '../shared/agent-workspace';
import {rememberRecentSession} from './recent-sessions';
import {FeatureStatusProvider} from './HostCapabilities';
import {HostReadinessProvider} from './host-readiness';
import {SetupCenter,SetupDialog,SETUP_OPEN,setupComplete,completeSetup,shouldShowSetup} from './SetupCenter';
import { ComputerPicker } from './Computers';
import {AppearanceDialog,useChenSessionTools,useInterfaceTheme} from './ThemeToggle';
import {DevelopmentNavigation} from './DevelopmentNavigation';
import {ServiceWindowStatus} from './ServiceWindowStatus';
import { ClipboardProvider, ClipboardButton } from './Clipboard';
import { CloudSessionProvider, useCloudSession } from './CloudSession';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ApplicationId, ApplicationInfo } from '../shared/types';
import {ToolWindowsProvider,ToolWindowsHost,useToolWindows} from './ToolWindows';
import { initialApplicationSession, initialWorkspaceRoute, readTownPosition, readOfficeView, updateTownSessionLocation, rememberHome, updateApplicationLocation, rememberApplicationSession, type WorkflowSessionRequest, rememberApplication, listenToNativeApplications, showApplication } from './application-routing';
import { useService } from './hooks';
import { MobileAccessGate, MobileAccessSettings, useMobileAccess } from './MobileAccess';
import { ApplicationSwitchContext } from './MobileApplicationSwitcher';
import type {PaintSource} from './PaintWorkspace';
import {PAINT_OPEN,canPaintDocument} from './paint-events';
import {computerBasePath,mobileWorkspaceBase} from './computer-scope';
import {lazy,Suspense,type ReactNode} from 'react';
import {readStartPage,saveStartPage,rememberHomeSurface,updateHomeSurfaceLocation,type HomeSurface} from './application-routing';
const MultiAgentWorkbench=lazy(()=>import('./MultiAgentWorkbench').then(m=>({default:m.MultiAgentWorkbench})));
const ButlerWorkspace=lazy(()=>import('./ButlerWorkspace').then(m=>({default:m.ButlerWorkspace})));
const PaintWorkspace=lazy(()=>import('./PaintWorkspace').then(m=>({default:m.PaintWorkspace})));
const CodexServerWorkspace=lazy(()=>import('./agent-workbench/CodexServerWorkspace').then(m=>({default:m.CodexServerWorkspace})));
const ToolWindowContent=lazy(()=>import('./ToolWindowContents').then(m=>({default:m.ToolWindowContent})));
const CredentialVault=lazy(()=>import('./CredentialVault').then(m=>({default:m.CredentialVault})));
const HostScreenControl=lazy(()=>import('./HostScreenControl').then(m=>({default:m.HostScreenControl})));
const ApplicationWorkspace=lazy(()=>import('./ApplicationWorkspace').then(m=>({default:m.ApplicationWorkspace})));
const HostFileCenter=lazy(()=>import('./HostFileCenter').then(module=>({default:module.HostFileCenter})));
const MailWorkspace=lazy(()=>import('./mail/MailWorkspace').then(module=>({default:module.MailWorkspace})));
const TownWorkspace=lazy(()=>import('./town/TownWorkspace').then(module=>({default:module.TownWorkspace})));
const CollaborationPage=lazy(()=>import('./town/CollaborationPage').then(module=>({default:module.CollaborationPage})));
const OfficeSessionPage=lazy(()=>import('./town/OfficeSessionPage').then(module=>({default:module.OfficeSessionPage})));
const HostBrowserWorkspace=lazy(()=>import('./chrome-browser/HostBrowserWorkspace').then(value=>({default:value.HostBrowserWorkspace})));
const ExtensionCenter=lazy(()=>import('./application-center/PluginCenter').then(module=>({default:module.PluginCenter})));
const ApplicationCenter=lazy(()=>import('./application-center/ApplicationCenter').then(module=>({default:module.ApplicationCenter})));
const WordProjectionPage=lazy(()=>import('./WordProjectionPage').then(value=>({default:value.WordProjectionPage})));

declare const __BUTLER_DEVELOPMENT_GUIDE__:boolean;
const TravelServiceSettings=lazy(()=>import('./TravelServiceSettings').then(m=>({default:m.TravelServiceSettings})));
const DeveloperSettings=lazy(()=>import('./DeveloperSettings').then(m=>({default:m.DeveloperSettings})));
function VisitedWorkspace({active,children}:{active:boolean;children:ReactNode}){
  const [visited,setVisited]=useState(active);
  useEffect(()=>{if(active)setVisited(true);},[active]);
  return (active||visited)?<Suspense fallback={<p role="status">{uiText('正在打开工作区…')}</p>}>{children}</Suspense>:null;
}

const applications: ApplicationInfo[] = [
  { id: 'butler', name: '云舱', description: '管理这台主机上的对话与任务', mode: 'butler', installed: true, localHistory: false, connectionNote: '云舱任务由 DeepSeek 处理。' },
  { id: 'codex', name: 'Codex', description: '查看和继续 Codex 原会话', mode: 'local-sessions', installed: false, localHistory: true, connectionNote: '选择原会话，将要求发送给该会话的 Codex，并同步它的回复。' },
  { id: 'zcode', name: 'ZCode', description: '你的 ZCode 工作会话', mode: 'official-web', installed: false, localHistory: true, connectionNote: '查看主机上已保存的 ZCode 会话。' },
  {id:'paint',name:'PS',description:'PhotoCraft 绘画与图片编辑',mode:'drawing',installed:true,localHistory:false,connectionNote:'在当前设备编辑，保存作品并加入 M 空间。'},
];

export function App({browserWorkspace=false}:{browserWorkspace?:boolean}={}) {
  useInterfaceLanguage();
  const query=new URLSearchParams(window.location.search);
  const collaborationFrame=query.get('collaborationFrame')==='1';
  const office=query.has('officeSession'), hostBrowser=query.get('hostBrowser')==='1', projection=query.get('wordProjection')==='1';
  const narrow=usePhoneWorkspace();
  const queryTabs=query.has('workspaceTab')||!!history.state?.cloustraWebDetail;
  const [tabsMode,setTabsMode]=useState(()=>queryTabs?'tabs':readWebMode());
  const web=browserWorkspace&&(tabsMode==='tabs'||tabsMode==='auto'&&narrow)&&!collaborationFrame&&!office&&!hostBrowser&&!projection;
  const [instance,setInstance]=useState(0);
  const restoreDetail=useCallback(()=>setInstance(value=>value+1),[]);
  let content;
  if(collaborationFrame)content=<Suspense fallback={null}><CollaborationPage/></Suspense>;
  else if(office)content=<Suspense fallback={null}><OfficeSessionPage/></Suspense>;
  else if(hostBrowser)content=<Suspense fallback={<p role="status">{uiText('正在连接主机浏览器…')}</p>}><HostBrowserWorkspace active online standalone/></Suspense>;
  else if(projection)content=<Suspense fallback={<p role="status">{uiText('正在准备 Word 投影实验…')}</p>}><WordProjectionPage/></Suspense>;
  else content=<ToolWindowsProvider><Workspace key={instance} web={web} browser={browserWorkspace} mode={tabsMode} setMode={setTabsMode} restoreDetail={restoreDetail}/></ToolWindowsProvider>;
  return <BrowserWorkspace.Provider value={web}><WideWebTabs.Provider value={(web||isAndroidWorkspace())&&!narrow}><AccountWorkspaceGate><MobileAccessGate collaborationFrame={collaborationFrame}>
    <CloudSessionProvider><ClipboardProvider><DesktopTransferProgress/>{content}</ClipboardProvider></CloudSessionProvider>
  </MobileAccessGate></AccountWorkspaceGate></WideWebTabs.Provider></BrowserWorkspace.Provider>;
}

const workspaceTitles:Record<Exclude<ApplicationId,'chatgpt'>|HomeSurface,string>={
  workflow:'工作总览',town:'我的城镇',files:'文件中心','multi-agent':'任务',applications:'应用中心',mail:'邮箱',
  'codex-server':'Codex Server',butler:'云舱助手',zcode:'ZCode',paint:'图片编辑',codex:'项目与会话',recents:'最近会话',
};
const marketTitles:Record<MarketPage,string>={
  ...personalNames,catalog:'应用中心',collections:'我的收藏',douyin:'抖音',itinerary:'我的行程',
  extensions:'浏览器扩展',manage:'管理应用',files:'会话文件',
};
type WebMode='auto'|'desktop'|'tabs';
function readWebMode():WebMode {
  try{const value=localStorage.getItem('cloustra:web-layout');if(value==='tabs'||value==='desktop'||value==='auto')return value;}catch{}
  return 'tabs';
}
function Workspace({web,restoreDetail,browser,mode,setMode}:{web:boolean;restoreDetail:()=>void;browser:boolean;mode:WebMode;setMode:(mode:WebMode)=>void}) {
  const embedded=window.cloustraDocumentTabs?.version===1;
  const sharedView=useSyncExternalStore(subscribeDesktopView,readDesktopPreferences,readDesktopPreferences);
  const [collapsed,setCollapsed]=useState(false);
  const railCollapsed=sharedView.collapsed??collapsed;
  const [barSlot,setBarSlot]=useState<HTMLDivElement|null>(null);
  const [webPage,setWebPage]=useState<string|null>(null);
  const [documentDock,setDocumentDock]=useState<HTMLDivElement|null>(null);
  const interfaceTheme=useInterfaceTheme();
  const access=useMobileAccess();
  const appShell=(isAndroidWorkspace()||web)&&access.scope!=='collaboration-rooms';
  const narrow=usePhoneWorkspace();
  const phone=narrow||appShell;
  const modernNavigation=browser||!!window.cloustraWorkspaceBar?.setEnabled;
  const phoneNavigation=phone&&!appShell&&modernNavigation;
  const [appStage,setAppStage]=useState<'home'|'work'|'returned'>(()=>{
    if(!appShell||notificationTarget())return 'work';
    if(!web&&!location.search&&readAndroidTab()!=='chats')return 'home';
    if(!location.search&&readStartPage()!=='recent')return 'work';
    if(web)return !history.state?.cloustraWebDetail&&webWorkspaceList(location.search)?'home':'work';
    return !location.search&&(mobileWorkspaceBase()||readStartPage()==='recent')?'home':'work';
  });
  const workVisible=!appShell||appStage==='work';
  const showWorkbench=!appShell||appStage!=='home';
  const enterWorkspace=useCallback(()=>{
    if(web&&appShell)enterWebDetail();
    if(appShell)setAppStage('work');
    setWebPage(null);
    leaveWorkbenchDocument();
  },[appShell,web]);
  const showList=()=>{
    leaveWorkbenchDocument();
    setAppStage('returned');
    if(!web)history.replaceState(history.state,'',location.pathname);
  };
  const backToList=()=>{
    if(web&&history.state?.cloustraWebDetail){history.back();return;}
    showList();
    if(web)showWebList(readAndroidTab(),null,true);
  };
  useEffect(()=>{
    if(!web||!appShell)return;
    const restore=()=>{
      if(!history.state?.cloustraWebDetail&&webWorkspaceList(location.search)){
        if(appStage==='work'){leaveWorkbenchDocument();setAppStage('returned');}
      }else{
        const position=history.state?.cloustraTown?.position;
        if(appStage!=='work'||(history.state?.cloustraTownChild==='building'&&(position?.desk||position?.projectId)))restoreDetail();
      }
    };
    window.addEventListener('popstate',restore);
    return ()=>window.removeEventListener('popstate',restore);
  },[web,appShell,appStage,restoreDetail]);
  const service = useService(),direct=useDirectConnection();
  const system=service.data?.system;
  const hostName=system&&'displayName' in system&&typeof system.displayName==='string'&&system.displayName||system?.hostname;
  const cloud = useCloudSession();
  const [initialTown]=useState(()=>{
    if(location.search||readStartPage()==='recent')return readTownPosition();
    if(readStartPage()==='town')return {place:'town',projectId:'',desk:false,filesSession:'',sessionId:null,overview:false};
  });
  const [officeMarker]=useState(()=>!location.search&&readStartPage()!=='recent'?undefined:readOfficeView());

  const [entry]=useState(()=>{
    const route=initialWorkspaceRoute(window.location.search,cloud.enabled?'codex':'butler');
    return officeMarker||(initialTown&&new URLSearchParams(location.search).has('workspaceSession'))
      ?{application:null,surface:'town' as const}:route;
  });
  const projectRooms=modernNavigation&&!appShell&&interfaceTheme!=='guo'&&(!phone||!!window.cloustraWorkspaceBar);
  const [initialProject]=useState(()=>!appShell&&entry.application==='codex'
    ? {sessionId:readWorkspaceSelection()?.id??initialApplicationSession('codex')} : null);
  const [initialOffice]=useState(()=>initialProject&&!projectRooms
    ?{sessionId:initialProject.sessionId??null,overview:false}
    :officeMarker??(initialTown?.desk?{sessionId:initialTown.sessionId,overview:initialTown.overview}:undefined));
  const [selected, setSelected] = useState<ApplicationId|null>(initialProject?null:entry.application);
  const [screenOpen,setScreenOpen]=useState(false);
  const [credentialsOpen,setCredentialsOpen]=useState<'credentials'|'model'>();
  const openCredentials=()=>openAccountPanel('credentials');
  const openModel=access.scope==='collaboration-rooms'||access.mode==='remote'?undefined:()=>openAccountPanel('model');
  function openAccountPanel(mode:'credentials'|'model'){
    const request=window.cloustraWorkspaceBar?.openKeyring;
    if(!request){setCredentialsOpen(mode);return;}
    setNavigationError('');
    void (mode==='model'?request(mode):request()).catch(()=>false).then(opened=>{
      if(!opened)setNavigationError(uiText('无法打开个人密码串，请检查云舱登录状态后重试。'));
    });
  }
  const closeCredentials=useCallback(()=>setCredentialsOpen(undefined),[]);
  const [developerOpen,setDeveloperOpen]=useState(false);
  const [setupDialog,setSetupDialog]=useState<'features'|'setup'|null>(()=>{
    if(web||notificationTarget()||access.mode!=='local'||access.scope==='collaboration-rooms')return null;
    if(openFeatureStatusOnLaunch!==undefined)return openFeatureStatusOnLaunch&&!location.search&&!location.hash?'features':null;
    return shouldShowSetup(location.search,true,setupComplete())?'setup':null;
  });
  const setupOpen=setupDialog!==null;
  useLayoutEffect(acknowledgeDesktopLaunch,[]);
  useEffect(()=>{const open=()=>setSetupDialog('setup');window.addEventListener(SETUP_OPEN,open);return()=>window.removeEventListener(SETUP_OPEN,open);},[]);
  const [homeSurface,setHomeSurface]=useState<HomeSurface>(initialProject?'town':entry.surface);
  const [filesOpened,setFilesOpened]=useState(()=>homeSurface==='files');
  const [centerReturn,setCenterReturn]=useState<'town'|'workflow'>('town');
  const [marketPage,setMarketPage]=useState<MarketPage>(()=>entry.surface==='applications'&&typeof window!=='undefined'?readMarketPage(new URLSearchParams(window.location.search)):'catalog');
  const showMarketPage=useCallback((page:MarketPage)=>{
    setMarketPage(page);
    updateMarketLocation(page);
  },[]);
  useEffect(()=>{
    const restoreMarket=()=>{
      const query=new URLSearchParams(location.search);
      if(query.get('applications')!=='1'||query.has('app'))return;
      setCenterFromTown(history.state?.cloustraTownChild==='apps');
      setApplicationsOpened(true);setMarketPage(readMarketPage(query));
      setSelected(null);
      setHomeSurface('applications');
    };
    window.addEventListener('popstate',restoreMarket);
    return ()=>window.removeEventListener('popstate',restoreMarket);
  },[]);
  const [applicationsOpened,setApplicationsOpened]=useState(()=>homeSurface==='applications');
  const [workbenchDraft,setWorkbenchDraft]=useState<WorkbenchTaskDraft>();
  const navigationId=useRef(0);
  const [sessionRequest,setSessionRequest]=useState<WorkflowSessionRequest>();
  const [zcodeRequest,setZcodeRequest]=useState<WorkflowSessionRequest>();
  const [invite,setInvite]=useState<FileInvite>();
  useEffect(()=>{
    if(!invite)return;
    const clear=()=>setInvite(undefined),timer=window.setTimeout(clear,60000);
    invite.access.addEventListener('abort',clear);
    return ()=>{window.clearTimeout(timer);invite.access.removeEventListener('abort',clear);};
  },[invite]);
  const [fileRequest,setFileRequest]=useState<{sequence:number;entry:import('../shared/host-library').LibraryEntry}|{sequence:number;view:'sync'|'files'|'conflicts'}>();
  const [agentTaskRequest,setAgentTaskRequest]=useState<import('../shared/agent-task-center').AgentTaskTarget>();
  const [navigationError,setNavigationError]=useState('');
  const [townNavigation,setTownNavigation]=useState<TownNavigationRequest|undefined>(()=>initialProject&&projectRooms
    ? initialProject.sessionId?{view:'project',notification:{id:0,sessionId:initialProject.sessionId}}:{view:'office'}
    : undefined);
  const [townSurface,setTownSurface]=useState<TownSurface>('overview');
  const townOverview=townSurface==='overview';
  const [phoneBuildingTitle,setPhoneBuildingTitle]=useState<string|null>(null);
  const [centerFromTown,setCenterFromTown]=useState(()=>appShell&&history.state?.cloustraTownChild==='apps');
  const [butlerRequest,setButlerRequest]=useState<{id:number;view:'chat'|'browser'|'tasks'|'settings';taskId?:string}>();
  const [copilotOpen,setCopilotOpen]=useState(false);
  const [mspaceDock,setMspaceDock]=useState<HTMLDivElement|null>(null);
  const [copilotSlot,setCopilotSlot]=useState<HTMLSpanElement|null>(null);
  const [mobileOpen,setMobileOpen]=useState(false);
  const [importedContext, setImportedContext] = useState<{ id: string; text: string } | null>(null);
  const [paintSource,setPaintSource]=useState<PaintSource|null>(null);
  const appList = applications.map(fallback => {const info=service.data?.applications?.find(app => app.id === fallback.id) ?? fallback;return info.id==='paint'?{...info,installed:true}:info.id==='codex'?{...info,name:'项目',description:'App 项目与会话，选择 Agent 继续工作'}:info.id==='zcode'?{...info,name:'ZCode 历史'}:info;});
  const chooseHome=useCallback(()=>{enterWorkspace();setSelected(null);setHomeSurface('workflow');rememberHomeSurface('workflow');updateHomeSurfaceLocation('workflow');showApplication('butler');},[enterWorkspace]);
  const chooseServer=useCallback(()=>{enterWorkspace();setSelected(null);setHomeSurface('codex-server');rememberHomeSurface('codex-server');updateHomeSurfaceLocation('codex-server');showApplication('butler');},[enterWorkspace]);
  const chooseFiles=useCallback(()=>{enterWorkspace();setFilesFromCenter(false);setFilesOpened(true);setSelected(null);setHomeSurface('files');rememberHomeSurface('files');updateHomeSurfaceLocation('files');showApplication('butler');},[enterWorkspace]);
  const chooseMultiAgent=useCallback(()=>{enterWorkspace();setSelected(null);setHomeSurface('multi-agent');rememberHomeSurface('multi-agent');updateHomeSurfaceLocation('multi-agent');showApplication('butler');},[enterWorkspace]);
  const chooseCenter=useCallback(()=>{
    const fromTown=appShell&&workVisible&&selected===null&&homeSurface==='town'&&townOverview;
    if(homeSurface==='town'||homeSurface==='workflow')setCenterReturn(homeSurface);
    setCenterFromTown(fromTown);
    const rememberParent=web&&fromTown&&history.state?.cloustraWebDetail;
    if(rememberParent)history.pushState(history.state,'');
    enterWorkspace();setApplicationsOpened(true);setMarketPage('catalog');setSelected(null);
    setHomeSurface('applications');rememberHomeSurface('applications');updateHomeSurfaceLocation('applications');
    if(rememberParent)history.replaceState({...history.state,cloustraTownChild:'apps'},'');
    showApplication('butler');
  },[homeSurface,enterWorkspace,appShell,web,workVisible,selected,townOverview]);

  const [townVisited,setTownVisited]=useState(()=>selected===null&&homeSurface==='town');
  const townActive=selected===null&&homeSurface==='town';
  const [officePane,setOfficePane]=useState<OfficeProjectPane|null>(null);
  const pane=workVisible&&townActive?officePane:null;
  const townConversation=pane?{...pane,embeddedSession:pane.session}:null;
  const projectHome=useRef<HTMLDivElement>(null);
  const [projectSurface]=useState(()=>Object.assign(document.createElement('div'),{className:'project-conversation-surface'}));
  // The portal target stays the same across entrances, preserving the conversation, draft and scroll state.
  useLayoutEffect(()=>{
    const target=pane?.host??projectHome.current;
    if(target&&projectSurface.parentElement!==target)target.appendChild(projectSurface);
  },[projectSurface,pane?.host,workVisible,appShell]);
  const paneSession=pane?.session;
  useLayoutEffect(()=>{
    if(paneSession){
      const id=++navigationId.current,threadId=paneSession.nativeThreadId??paneSession.id;
      setSessionRequest(previous=>previous?.threadId===threadId?previous:{id,threadId,workspaceSession:paneSession});
    }
  },[paneSession?.id,paneSession?.nativeThreadId]);
  const [townAddress,setTownAddress]=useState<TownSessionAddress|null>(null);
  const publishedTownAddress=useRef(false);
  useLayoutEffect(()=>{
    if(workVisible&&townActive&&(townAddress||publishedTownAddress.current)){
      updateTownSessionLocation(townAddress?.sessionId??null,townAddress?.inOffice?townAddress.overview:undefined);
    }
    publishedTownAddress.current=townActive&&townAddress!==null;
  },[townActive,townAddress,workVisible]);
  const showTown=useCallback(()=>{enterWorkspace();setTownVisited(true);setSelected(null);setHomeSurface('town');rememberHomeSurface('town');updateHomeSurfaceLocation('town');showApplication('butler');},[enterWorkspace]);
  useEffect(()=>{
    if(!web||!appShell)return;
    function restoreTown(){
      if(!history.state?.cloustraWebDetail||new URLSearchParams(location.search).get('town')!=='1')return;
      const position=readTownPosition();
      if(!position||position.desk||position.projectId)return;
      setTownNavigation(position.place==='town'?{view:'overview'}:{view:'building',building:position.place});
      showTown();
    }
    window.addEventListener('popstate',restoreTown);
    return ()=>window.removeEventListener('popstate',restoreTown);
  },[web,appShell,showTown]);
  const chooseApplication=useCallback((id:ApplicationId,sessionId?:string)=>{
    const target=id==='chatgpt'?'codex':id;
    if(target==='codex'&&projectRooms){
      const session=sessionId??readWorkspaceSelection()?.id??initialApplicationSession('codex');
      showTown();
      setTownNavigation(session?{view:'project',notification:{id:++navigationId.current,sessionId:session}}:{view:'office'});
      if(session){updateApplicationLocation('codex');writeWorkspaceSessionLocation(session);}
      return;
    }
    enterWorkspace();setSelected(target);updateApplicationLocation(target);showApplication(target);
  },[projectRooms,showTown,enterWorkspace]);

  const [projectSession,setProjectSession]=useState<AppWorkspaceSession|null>(null);
  const [returnTo,setReturnTo]=useState<{session:AppWorkspaceSession;town:boolean;desk:boolean}|null>(null);
  const chooseTown=useCallback(()=>{
    setReturnTo(null);setTownNavigation({view:'overview'});
    showTown();
  },[showTown]);
  useEffect(()=>{
    const open=(event:Event)=>{event.preventDefault();writeWorkspaceSessionLocation(null);chooseTown();};
    window.addEventListener('cloustra-open-town',open);
    return ()=>window.removeEventListener('cloustra-open-town',open);
  },[chooseTown]);
  const chooseMail=useCallback(()=>{enterWorkspace();setSelected(null);setHomeSurface('mail');rememberHomeSurface('mail');updateHomeSurfaceLocation('mail');showApplication('butler');},[enterWorkspace]);
  const continueSession=(id?:string,openFiles=false)=>{
    if(id){
      rememberApplicationSession('codex',id);rememberRecentSession(id);
      if(!projectRooms||openFiles)setSessionRequest({id:++navigationId.current,threadId:id,openFiles});
    }
    chooseApplication('codex',id);
  };
  const openTownSession=useCallback((session:AppWorkspaceSession,openFiles=false,options?:ProjectLinkOptions)=>{
    const threadId=session.nativeThreadId??session.id;
    if(web&&appShell)enterWebDetail();
    rememberWorkspaceSelection(session);
    if(!projectRooms||openFiles||options)setSessionRequest({id:++navigationId.current,threadId,workspaceSession:session,openFiles,...options});
    if(session.nativeThreadId&&session.agent==='codex'){
      rememberApplicationSession('codex',threadId);
      rememberRecentSession(threadId);
    }
    chooseApplication('codex',session.id);
  },[chooseApplication,projectRooms,web,appShell]);
  const followProjectLink=useCallback((session:AppWorkspaceSession,options?:ProjectLinkOptions)=>{
    openTownSession(session,false,options);
  },[openTownSession]);
  const chooseProjects=()=>{
    if(!townActive)snapshotOrigin();
    setTownNavigation({view:'projects'});
    showTown();
  };
  const chooseFromNavigation=(id:ApplicationId)=>{
    if(id==='codex'&&projectRooms)chooseProjects();
    else if(id==='codex'&&selected===null&&homeSurface==='town'&&townConversation)openTownSession(townConversation.embeddedSession);
    else chooseApplication(id);
  };
  const openNotification=useCallback((target:NonNullable<ReturnType<typeof notificationTarget>>)=>{
    try{
      const destination=notificationDestination(target);
      setSetupDialog(null);
      if(destination.app==='applications'){
        chooseCenter();setMarketPage(destination.page);updateMarketLocation(destination.page,true);
      }else if(destination.app==='office'){
        setTownNavigation({view:'office',notification:{id:++navigationId.current,sessionId:destination.sessionId}});
        showTown();
      }else if(destination.app==='multi-agent'){
        setAgentTaskRequest(destination.task);
        chooseMultiAgent();
      }else{
        if(destination.app==='butler')setButlerRequest({id:++navigationId.current,view:destination.view,...('taskId' in destination?{taskId:destination.taskId}:{})});
        else{
          rememberApplicationSession('zcode',destination.threadId);
          setZcodeRequest({id:++navigationId.current,threadId:destination.threadId});
        }
        chooseApplication(destination.app);
      }
      const url=new URL(window.location.href);
      url.searchParams.delete('notificationSession');
      url.searchParams.delete('notificationSource');
      window.history.replaceState(window.history.state,'',url);
    }catch(error){setNavigationError('未能打开通知会话：'+errorText(error));}
  },[chooseApplication,chooseMultiAgent,showTown,chooseCenter]);
  useLayoutEffect(()=>{
    const target=notificationTarget();if(target)openNotification(target);
  },[openNotification]);
  useEffect(()=>listenToPhoneNotifications(openNotification,id=>{
    if(!service.authorized||!service.data)return;
    const record=readSharedWorkspaceDirectory()?.sessions.find(s=>s.nativeThreadId===id||s.id===id);
    if(record?.agent==='codex'&&!record.archived&&!record.executionDriver&&record.nativeThreadId&&!isOfflineSessionDeleted(record.nativeThreadId)){
      workspaceSessionCache().invalidate(record.nativeThreadId);
    }
  }),[openNotification,service.authorized,!!service.data]);
  useEffect(() => {if(selected===null){rememberHome();rememberHomeSurface(homeSurface);}else rememberApplication(selected);}, [selected,homeSurface]);
  useEffect(() => listenToNativeApplications(id=>{
    setSetupDialog(current=>current==='features'?null:current);
    chooseApplication(id);
  },()=>{if(access.mode==='local'){setSetupDialog(null);setMobileOpen(true);}}), [chooseApplication,access.mode]);
  useEffect(()=>{
    const open=(event:Event)=>{const data=(event as CustomEvent).detail;if(data?.computer!==computerBasePath()||!data.document||!canPaintDocument(data.document))return;setPaintSource({id:Date.now(),document:data.document});chooseApplication('paint');};
    window.addEventListener(PAINT_OPEN,open);return()=>window.removeEventListener(PAINT_OPEN,open);
  },[chooseApplication]);
  const importContext = (text: string) => {
    setImportedContext({ id: crypto.randomUUID(), text });
    chooseApplication('butler');
  };

  const initialProblem=useDelayedWarning(!service.data&&!!service.error);
  const directProblem=useDelayedWarning(direct.preference==='direct'&&!service.connected);
  const healthProblem=useDelayedWarning(service.connectionHealth==='unreachable',0);
  const remoteNotice = access.mode !== 'local' && !cloud.enabled && (initialProblem||directProblem||healthProblem||!service.authorized);
  // A failed background snapshot is not evidence that an authorized message
  // cannot be dispatched. Its own receipt determines whether it was received.
  const canUseService = !!service.data && service.authorized && (access.mode === 'local' || service.online);
  const toolReady=!!service.data&&service.authorized&&(direct.state==='ready'||access.mode==='local'||service.online);
  const preview=__BUTLER_DEVELOPMENT_GUIDE__&&window.location.pathname.startsWith('/_developer-preview/');
  const pins=useWorkspacePins();

  const [panel,setPanel]=useState<'settings'|'appearance'|'device'|'search'|'more'|'travel'|null>(null);
  const [startPage,setStartPage]=useState(readStartPage);
  const navigate:Navigate=id=>{
    if(!['town','codex','settings'].includes(id))snapshotOrigin();
    switch(id){
      case 'settings':setPanel('settings');break;
      case 'workflow':chooseHome();break;
      case 'multi-agent':chooseMultiAgent();break;
      case 'files':chooseFiles();break;
      case 'applications':chooseCenter();break;
      case 'town':chooseTown();break;
      case 'mail':chooseMail();break;
      case 'codex-server':chooseServer();break;
      default:chooseFromNavigation(id);
    }
  };
  const current=selected==='chatgpt'?'codex':selected??homeSurface;
  const townOverviewActive=current==='town'&&townOverview;
  const [phoneToolbar,setPhoneToolbar]=useState<HTMLDivElement|null>(null);
  const nativeBar=useNativeWorkspaceBar(access.scope!=='collaboration-rooms'&&interfaceTheme!=='guo'&&(!phone||!!window.cloustraWorkspaceBar?.openMenu),command=>{
    if(typeof command==='object')return;
    if(command==='conference-return'){
      setPanel(null);
      if(!currentSession){
        if(returnTo)restoreConversation();
        else if(recent)switchSession(recent);
        else chooseRecents();
      }
      return;
    }
    if(command==='search'||command==='more'||command==='device'||command==='settings')setPanel(command);
    else {setPanel(null);navigate(command);}
  });
  const full=access.scope!=='collaboration-rooms';
  usePreparePostOffice(full&&toolReady&&!setupOpen&&homeSurface!=='mail'&&
    (selected!==null||homeSurface!=='town'||townOverview));
  const catalog=useTownDirectory(full,toolReady);
  const windows=useToolWindows();
  const attention=useSessionAttention();
  useEffect(()=>{
    if(!full||!catalog.directory?.sync.available)return;
    attention.observe(catalog.directory.sessions.map(session=>{
      const summary=workspaceSessionSummary(session),reply=summary.lastCompletedTurn;
      return reply?{...summary,latestTurn:reply}:summary;
    }),catalog.directory.observedAt);
  },[full,attention,catalog.directory]);
  const inRoom=current==='town'&&townConversation?.active===true;
  const currentSession=inRoom?townConversation.embeddedSession:current==='codex'?projectSession:null;
  const viewedSessionId=currentSession?.agent==='codex'?(currentSession.nativeThreadId??currentSession.id):currentSession?.id;
  useEffect(()=>{if(phone&&!appShell&&viewedSessionId)rememberRecentSession(viewedSessionId);},[phone,appShell,viewedSessionId]);
  const inDesk=inRoom&&townConversation.directory.label==='办公室目录';
  const readingProject=current==='codex'||(inRoom&&!inDesk);
  const readingLocation=useRef({currentSession,inRoom,inDesk});
  readingLocation.current={currentSession,inRoom,inDesk};
  useLayoutEffect(()=>{
    windows.captureSessionReturn=owner=>{
      const matches=(session:AppWorkspaceSession|null|undefined)=>!!session&&(session.id===owner.threadId||session.nativeThreadId===owner.threadId);
      const origin=readingLocation.current;
      const session=matches(origin.currentSession)?origin.currentSession:readSharedWorkspaceDirectory()?.sessions.find(matches);
      if(!session)return;
      return ()=>{
        const now=readingLocation.current;
        if(matches(now.currentSession)&&now.inRoom===origin.inRoom&&now.inDesk===origin.inDesk)return;
        if(origin.inRoom){
          setTownNavigation(origin.inDesk?{view:'office',notification:{id:++navigationId.current,sessionId:session.id}}:{view:'room',session});
          showTown();
        }else openTownSession(session);
      };
    };
    return ()=>{delete windows.captureSessionReturn;};
  },[windows,openTownSession,showTown]);
  const snapshotOrigin=()=>{if(currentSession)setReturnTo({session:currentSession,town:inRoom,desk:inDesk});};
  const chooseRecents=()=>{
    snapshotOrigin();enterWorkspace();setSelected(null);setHomeSurface('recents');
    updateHomeSurfaceLocation('recents');showApplication('butler');
  };
  const desktopSurface:DesktopSurface=current==='town'&&townSurface!=='overview'&&townSurface!=='building'
    ? townSurface : readingProject?'codex':current;
  const desktopNavigation=useRef<(target:DesktopSurface)=>void>(()=>{});
  desktopNavigation.current=target=>{
    // An older desktop may send the 'projects' dialog as a destination. Acknowledge
    // the request below, but opening All projects requires a local user action.
    if(target!=='projects'&&(target!==desktopSurface || target==='town'&&!townOverview)){
      if(target==='codex'&&projectRooms){
        const sessionId=readWorkspaceSelection()?.id??initialApplicationSession('codex')??undefined;
        setTownNavigation(sessionId?{view:'resume-project',sessionId}:{view:'office'});
        showTown();
      }else if(target==='office'){
        setTownNavigation({view:target});
        showTown();
      }else if(target==='recents')chooseRecents();
      else navigate(target);
    }
    void window.cloustraWorkspaceView?.surface(target).catch(()=>{});
  };
  useLayoutEffect(()=>{
    const bridge=window.cloustraWorkspaceView;
    if(!bridge)return;
    const apply=()=>{
      const target=takeDesktopSurface();
      if(target)desktopNavigation.current(target);
    };
    const unsubscribe=subscribeDesktopView(apply);
    apply();
    void bridge.update({language:readInterfaceLanguage(),color:readColorPreference(),design:readInterfaceTheme(),scenery:readTownScenery(),pins:pins.pins,collapsed:false},true).catch(()=>{});
    return unsubscribe;
  },[]);
  useEffect(()=>{if(desktopSurface!=='projects')void window.cloustraWorkspaceView?.surface(desktopSurface).catch(()=>{});},[desktopSurface]);
  const switchSession=(session:AppWorkspaceSession,projectId?:string)=>{
    setReturnTo(null);
    const roomId=sessionInProject(session,projectId)?projectId:session.projectId;
    const project=catalog.directory?.projects.find(p=>p.id===roomId);
    if(current==='town'&&!session.archived&&project&&!project.systemGroup){
      setTownNavigation({view:'room',session,projectId:project.id});showTown();
    }else openTownSession(session);
  };
  const atOrigin=returnTo&&currentSession?.id===returnTo.session.id&&returnTo.town===inRoom&&returnTo.desk===inDesk;
  const returnLabel=phone&&returnTo?uiText('返回「{0}」',returnTo.session.title):uiText('返回会话');
  function restoreConversation(){
    if(!returnTo)return;
    if(returnTo.town){
      if(townConversation?.embeddedSession.id!==returnTo.session.id||townConversation.directory.label!==(returnTo.desk?'办公室目录':'房间目录')){
        setTownNavigation(returnTo.desk?{view:'office',notification:{id:++navigationId.current,sessionId:returnTo.session.id}}:{view:'room',session:returnTo.session});
      }
      showTown();
    }else openTownSession(returnTo.session);
    setReturnTo(null);
  }
  const returnButton=returnTo&&!atOrigin?<button type="button" className="work-return" title={uiText(returnLabel)} onClick={restoreConversation}>{uiText(returnLabel)}</button>:null;
  const showFiles=(view:'sync'|'files'|'conflicts')=>{setFileRequest({sequence:++navigationId.current,view});chooseFiles();};
  const recentId=projectSession?.id??readWorkspaceSelection()?.id;
  const recent=catalog.directory?.sessions.find(s=>s.id===recentId&&!s.archived);
  const clipboard=useOpenClipboard();
  function action(label:string,group:string,keywords:string,run:()=>void,away=false):TownFunction{
    return {label,group,keywords,run:()=>{setPanel(null);if(away)snapshotOrigin();run();}};
  }
  const openMeeting=()=>{
    setNavigationError('');
    void openConference().catch(error=>setNavigationError(errorText(error)));
  };
  const functions=[
    ...(access.scope==='collaboration-rooms'?[]:[action('小舱','会话','语音 助手 对话',()=>setCopilotOpen(true))]),
    action('全部项目','工作区','跨楼 项目目录 项目管理 项目与会话',chooseProjects),
    action('最近会话','工作区','最近使用 历史',chooseRecents,true),
    action('浏览器扩展','小镇集市','扩展中心 插件',()=>{chooseCenter();showMarketPage('extensions');},true),
    action('文件同步','图书馆','同步文件 备份 单向 双向 冲突',()=>showFiles('sync'),true),
    action('文件中心','图书馆','资料查找 文件库 全部文件',()=>showFiles('files'),true),
    action('我的办公室','办公大楼','办公桌 任务窗口',()=>{setTownNavigation({view:'office'});showTown();},true),
    action('办公大楼的项目','办公大楼','项目房间 新建会话 导入旧会话',()=>{setTownNavigation({view:'building',building:'office'});showTown();},true),
    action('任务','办公大楼','工作流 多任务 Multi Agent 任务工作台 验收 会话记忆',chooseMultiAgent,true),
    action('设备与连接','协作楼','主机 连接方式',()=>setPanel('device')),
    action('云舱会议','应用中心','开会 加入会议 会议号',openMeeting),
    action('邮箱','邮局','邮件 收件箱',chooseMail,true),
    action('消息与好友',COMMUNITY_HALL_NAME,'邻里 聊天 私聊 群聊 通讯录 好友申请',()=>{
      setNavigationError('');
      void openAccountMessages().catch(error=>setNavigationError(errorText(error)));
    }),
    ...(access.mode==='local'?[action('出行服务','设置','地图查价 高德 百度 飞猪 国际机票 密钥 数据源',()=>setPanel('travel'))]:[]),
    action('应用中心','小镇集市','集市 安装 应用',chooseCenter,true),
    action('已归档会话','档案馆','历史 归档',()=>{setTownNavigation({view:'building',building:'archive'});showTown();},true),
    ...(__BUTLER_DEVELOPMENT_GUIDE__&&full?[action('开发设置','工作区','开发导航 版本与手机访问',()=>setDeveloperOpen(true))]:[]),
    action('设置','工作区','启动时打开 网页导航 账号 模型 主机设置 语言 英文 中文 English Language',()=>setPanel('settings')),
    action('外观','工作区','界面主题 城镇街景 河湾街道 林间小径 杏花广场 明暗模式 白天 夜晚 跟随系统',()=>setPanel('appearance')),
    action('工作总览','工作区','工作流 首页',chooseHome,true),
    action('Codex Server','应用','主机',chooseServer,true),
    action('云舱助手','应用','助手',()=>chooseApplication('butler'),true),
    action('ZCode','应用','历史',()=>chooseApplication('zcode'),true),
    action('图片编辑','应用','PS 绘画',()=>chooseApplication('paint'),true),
    action('主机锁屏','工作区','锁屏',()=>setScreenOpen(true)),
    action('账号与密钥','工作区','密码与凭据 登录 账户 帐号 网站 个人密码串 SSH API Key Token 数据库 密钥 授权',openCredentials),
    ...(openModel?[action('云舱模型','设置','配置模型 模型设置 API Key 模型服务 供应商 LLM DeepSeek Cloustra model',openModel)]:[]),
    ...(clipboard?[action('剪贴板','工作区','复制 粘贴',clipboard)]:[]),
    ...(nativeBar==='inline'?[action('截取当前屏幕','桌面菜单 · 选择截取当前屏幕','截图 截屏',()=>{void window.cloustraWorkspaceBar?.openMenu?.('more');})]:[]),
    ...(inRoom&&townConversation.directory.files?[action('房间文件','当前会话','项目文件',townConversation.directory.files)]:[]),
    ...(inRoom?[action(townConversation.directory.label,'当前会话','目录 放到办公桌',townConversation.directory.open)]:[]),
    ...(currentSession&&sessionFileId(currentSession)?(currentSession.agent==='codex'?['Mspace','会话交互','会话设置'] as const:['Mspace','会话设置'] as const).map(label=>action(label,'当前会话',label==='Mspace'?'会话文件 Magic Space M空间':label==='会话交互'?'待处理 选项 审批':'Agent 模型 思考 推理强度 权限 协作 账户 主机模式',()=>{
      const owner={computerBase:computerBasePath(),threadId:sessionFileId(currentSession)!,sessionTitle:currentSession.title};
      windows.open(label==='Mspace'?{kind:'magic-space',owner}:label==='会话设置'?{kind:'session-settings',owner}:{kind:'uw',owner,tab:'supervision'});
    })):[]),
  ];
  const detailSession=currentSession??(current==='codex'?sessionRequest?.workspaceSession:undefined);
  const marketDetail=current==='applications'&&marketPage!=='catalog';
  const buildingTitle=current==='town'&&townSurface==='building'?phoneBuildingTitle:null;
  const workspaceTitle=buildingTitle||uiText(marketDetail?marketTitles[marketPage]:workspaceTitles[current]);
  const detailTitle=detailSession?.title||workspaceTitle;
  const documentTitle=useSyncExternalStore(windows.subscribe,()=>workVisible&&(appShell||webPage)
    ?windows.getSnapshot().find(entry=>entry.documentTab?.active)?.documentTab?.title:undefined,()=>undefined);
  // Project details and compact sessions have different title bars but share the same file slot.
  const compactSessionControls=useChenSessionTools();
  const phoneSessionBar=appShell&&!documentTitle&&readAndroidTab()!=='projects'&&compactSessionControls&&current==='codex'
    &&!!detailSession&&!!sessionFileId(detailSession)&&detailSession.executionDriver!=='codex-server';
  const webReturnLabel=uiText('返回{0}',documentTitle?uiText('文档'):detailSession?uiText('会话'):workspaceTitle);
  const backToTown=!!buildingTitle||(current==='applications'&&centerFromTown)||(appShell&&readAndroidTab()==='town'&&!townOverviewActive);
  const detailBackLabel=documentTitle?uiText('返回{0}',detailTitle):marketDetail?uiText(marketPage==='douyin'?'返回集市':'返回应用中心'):backToTown?uiText('返回我的城镇'):undefined;
  function backFromDetail(){
    if(documentTitle)windows.selectDocumentTab(null);
    else if(marketDetail)showMarketPage('catalog');
    else if(backToTown){
      if(buildingTitle&&!window.dispatchEvent(new Event('cloustra-town-back',{cancelable:true})))return;
      if(web&&history.state?.cloustraTownChild)history.back();
      else chooseTown();
    }else backToList();
  }
  const navigationAlert=navigationError&&<div role="alert" className={appShell&&!workVisible?'android-sync-error':undefined}>
    <span>{uiText(navigationError)}</span><button onClick={()=>setNavigationError('')}>{uiText('关闭')}</button>
  </div>;
  const androidNavigate=(target:AndroidDestination)=>{
    if(target==='meeting')openMeeting();
    else if(target==='credentials')openCredentials();
    else if(target==='device'||target==='search'||target==='appearance')setPanel(target);
    else navigate(target);
  };
  const desktopMenu=!phone&&full&&interfaceTheme!=='guo';
  const companion=workVisible&&!documentTitle?mspaceDock:null;
  const webTabs=full&&(browser||nativeBar==='inline');
  const desktop=phone?undefined:{
    header:()=>{
      const content=<>{!webPage&&returnButton}{webTabs&&<WorkspaceWebTabs selected={webPage} setSelected={setWebPage} returnLabel={webReturnLabel}/>}</>;
      return barSlot?createPortal(content,barSlot):returnButton||webTabs?<div className="work-header">{content}</div>:null;
    },
    directory:modernNavigation&&full&&interfaceTheme!=='guo'&&['codex','multi-agent','files'].includes(current),
  };
  const phoneReading=phoneNavigation&&readingProject&&!!currentSession;
  const chooseFilesFromCenter=()=>{chooseFiles();setFilesFromCenter(true);};
  const [filesFromCenter,setFilesFromCenter]=useState(false);
  return <SessionActivityContext.Provider value={{directory:catalog.directory,open:switchSession,phone,detailSessionId:appShell&&!phoneSessionBar&&!documentTitle?detailSession?.id:undefined,showActivityTabs:!appShell&&!phoneReading}}><TownFunctionContext.Provider value={full?{hostName,directory:catalog,recent,actions:functions,openSession:switchSession,sync:()=>showFiles('sync'),conflicts:()=>showFiles('conflicts')}:null}><HostReadinessProvider writesReady={toolReady} active={selected===null&&homeSurface==='workflow'||setupOpen}><FeatureStatusProvider configureModel={openModel} closeStartup={setupDialog==='features'?()=>setSetupDialog(null):undefined}><ApplicationSwitchContext.Provider value={{applications:appList,desktopMenu,selected,copilot:access.scope==='collaboration-rooms'?undefined:()=>setCopilotOpen(true),choose:id=>{snapshotOrigin();chooseFromNavigation(id);},home:()=>{snapshotOrigin();chooseHome();},town:chooseTown,townActive:townActive&&townSurface!=='projects'&&townSurface!=='codex',center:()=>{snapshotOrigin();chooseCenter();},files:()=>{snapshotOrigin();chooseFiles();},filesActive:selected===null&&homeSurface==='files',mail:()=>{snapshotOrigin();chooseMail();},mailActive:selected===null&&homeSurface==='mail',server:()=>{snapshotOrigin();chooseServer();},multiAgent:()=>{snapshotOrigin();chooseMultiAgent();},multiAgentActive:selected===null&&homeSurface==='multi-agent',serverActive:selected===null&&homeSurface==='codex-server',screen:()=>setScreenOpen(true),credentials:openCredentials,model:openModel,centerActive:selected===null&&homeSurface==='applications'}}><div data-wide-tabs={appShell&&!narrow||undefined} data-navigation={appShell||phoneNavigation?undefined:interfaceTheme} data-embedded={embedded&&nativeBar!=='inline'||undefined} data-collapsed={interfaceTheme==='navigator'&&railCollapsed||undefined} data-phone-reading={phoneReading||undefined} className={'workspace-shell cloustra-workspace'+(appShell?' android-workspace':phone?'':' simple-workspace')+(web&&appShell?' web-workspace':'')}>
    <CopilotEntry open={copilotOpen} onOpenChange={setCopilotOpen} rail={copilotSlot} sessionId={townActive?townAddress?.sessionId??undefined:selected==='codex'?new URLSearchParams(location.search).get('workspaceSession')??undefined:undefined}
      onOpenSession={sessionId=>{enterWorkspace();setTownNavigation({view:'office',notification:{id:++navigationId.current,sessionId}});showTown();}}/>
    <ServiceWindowStatus enabled={access.mode==='local'&&!cloud.enabled&&!preview}/>
    {setupDialog==='setup'&&<SetupDialog title={uiText('就绪中心')} onClose={()=>{completeSetup();setSetupDialog(null);}}><SetupCenter onFinish={()=>setSetupDialog(null)}/></SetupDialog>}
    {screenOpen&&<SetupDialog title={uiText('主机锁屏')} onClose={()=>setScreenOpen(false)}><Suspense fallback={null}><HostScreenControl/></Suspense></SetupDialog>}
    {credentialsOpen==='model'&&openModel&&<Suspense fallback={null}><CredentialVault modelOnly onClose={closeCredentials} settings={service.data?.settings} onSaved={service.refresh}/></Suspense>}
    {credentialsOpen==='credentials'&&<SetupDialog title={uiText('账号与密钥')} onClose={closeCredentials}><Suspense fallback={null}><CredentialVault/></Suspense></SetupDialog>}
    {__BUTLER_DEVELOPMENT_GUIDE__&&developerOpen&&<SetupDialog title={uiText('开发设置')} onClose={()=>setDeveloperOpen(false)}><Suspense fallback={<p role="status">{uiText('正在打开开发设置…')}</p>}><DeveloperSettings initialOpen/></Suspense></SetupDialog>}
    {mobileOpen&&<SetupDialog title={uiText('手机连接设置')} onClose={()=>setMobileOpen(false)}><MobileAccessSettings/></SetupDialog>}
    {!appShell&&!phoneNavigation&&<DesktopNavigation onProjects={chooseProjects} projects={current==='codex'||townActive&&(townSurface==='projects'||townSurface==='codex')} host={hostName??''} platform={system?.platform} embedded={embedded} nativeInline={nativeBar==='inline'} webTabs={webTabs} offline={remoteNotice}
      collapsed={railCollapsed} onCollapse={()=>{setCollapsed(!railCollapsed);writeDesktopPreferences({collapsed:!railCollapsed});}}
      copilotSlot={setCopilotSlot} documentDock={setDocumentDock} barSlot={setBarSlot} pins={pins.pins} navigate={navigate}
      onConnection={()=>setPanel('device')} onMeeting={openMeeting}
      onSearch={()=>setPanel('search')} onSettings={()=>setPanel('settings')} workflow={current==='workflow'} files={current==='files'}
      onFiles={()=>{snapshotOrigin();chooseFiles();}} onMobile={()=>setMobileOpen(true)}/>}
    {appShell&&<AndroidWorkspace navigationAlert={!workVisible&&navigationAlert} copilotSlot={setCopilotSlot} showList={showList} townOverview={townOverviewActive&&!documentTitle} sessionToolbar={phoneSessionBar?setPhoneToolbar:undefined} mspaceHost={setMspaceDock} detail={workVisible} detailTitle={documentTitle||detailTitle} detailBackLabel={detailBackLabel}
      detailSessionId={documentTitle?undefined:detailSession?.id} backToList={backFromDetail}
      directory={catalog.directory} directoryError={catalog.error} ready={toolReady} host={hostName||uiText('当前设备')}
      refresh={()=>{catalog.refresh();if(!service.online)service.reconnect();}} unread={session=>attention.hasUnread(workspaceSessionSummary(session))}
      openSession={openTownSession} createdSession={result=>{catalog.accept({session:result.session});openTownSession(result.session);}}
      prepareTask={draft=>{setWorkbenchDraft(draft);chooseMultiAgent();}} navigate={androidNavigate}/>}
    {phoneNavigation&&full&&<PhoneWorkspaceNavigation onRecents={chooseRecents} recentsActive={current==='recents'} onFind={()=>setPanel('search')} directory={current==='town'&&townConversation?.active?townConversation.directory:undefined} townActive={current==='town'&&!inRoom} projectActive={readingProject} desktopTools={nativeBar==='inline'?()=>{void window.cloustraWorkspaceBar?.openMenu?.('more');}:undefined} town={chooseTown} mail={chooseMail}/>}
    {panel==='more'&&<WorkspaceMore native={nativeBar!=='web'} navigate={id=>{setPanel(null);navigate(id);}} pins={pins.pins} onClose={()=>setPanel(null)} onBrowser={()=>{setPanel(null);setButlerRequest({id:++navigationId.current,view:'browser'});chooseApplication('butler');}}/>}
    {panel==='search'&&<SetupDialog title={uiText('找功能')} className={phone&&!appShell?'phone-finder':undefined} backLabel={phone&&!appShell?(townOverviewActive?uiText('我的城镇'):readingProject?uiText('项目'):current==='recents'?uiText('最近会话'):uiText('工作台')):undefined} onClose={()=>setPanel(null)}><WorkspaceSearch actions={functions} host={hostName} phone={phone} withBottomNav={phoneNavigation} openProject={full?id=>{
        setPanel(null);snapshotOrigin();setTownNavigation({view:'project-room',projectId:id});showTown();
      }:undefined} openTask={target=>{setPanel(null);snapshotOrigin();setAgentTaskRequest(target);chooseMultiAgent();}} openFile={entry=>{setPanel(null);snapshotOrigin();setFileRequest({sequence:++navigationId.current,entry});chooseFiles();}} open={(session,id)=>{setPanel(null);switchSession(session,id);}}/>{phone&&!appShell&&<PhoneWorkspaceNavigation town={chooseTown} onRecents={chooseRecents} projectActive={false} townActive={false} findActive onNavigate={()=>setPanel(null)} onFind={()=>document.querySelector<HTMLInputElement>('.phone-finder input[type=search]')?.focus()}/>}</SetupDialog>}
    {panel==='travel'&&access.mode==='local'&&<SetupDialog title={uiText('出行服务')} onClose={()=>setPanel(null)}><Suspense fallback={<p role="status">{uiText('正在打开出行服务…')}</p>}><TravelServiceSettings/></Suspense></SetupDialog>}
    {panel==='appearance'&&<AppearanceDialog onClose={()=>setPanel(null)}/>}
    {panel==='settings'&&<SetupDialog title={uiText(appShell?'更多选项':'设置')} onClose={()=>setPanel(null)}><div className="work-preferences">
      {!appShell&&<LanguagePicker/>}
      {access.mode==='local'&&<button className="button" onClick={()=>setPanel('travel')}>{uiText('出行服务')}</button>}
      {browser&&<label>{uiText('网页导航')}<select value={mode} onChange={event=>{
        const next=event.target.value as WebMode;
        try{localStorage.setItem('cloustra:web-layout',next);}catch{}
        setPanel(null);setMode(next);
        if(next==='tabs'&&!web){showWebList('chats',null,true);setAppStage('home');}
        else if(next!=='tabs')leaveWebNavigation();
      }}><option value="auto">{uiText('跟随屏幕宽度')}</option><option value="tabs">{narrow?uiText('会话、项目、枢纽、我'):uiText('会话、项目、我的城镇、枢纽、我')}</option><option value="desktop">{uiText('工作台')}</option></select></label>}
      <label>{uiText('启动时打开')}<select value={startPage} onChange={event=>{const value=event.target.value as typeof startPage;saveStartPage(value);setStartPage(value);}}><option value="recent">{uiText('上次工作区')}</option><option value="codex">{uiText('项目')}</option><option value="workflow">{uiText('工作总览')}</option><option value="town">{uiText('我的城镇')}</option></select></label>
      <button className="button" onClick={()=>{setPanel(null);setButlerRequest({id:++navigationId.current,view:'settings'});chooseApplication('butler');}}>{uiText('账号、模型与主机设置')}</button>
      {!desktopMenu&&<button className="button" onClick={()=>setPanel('device')}>{uiText('设备与连接')}</button>}
      {phone&&!appShell&&<ClipboardButton/>}
      {openModel&&<button className="button" onClick={()=>{setPanel(null);openModel();}}>{uiText('云舱模型')}</button>}
      {!appShell&&<button className="button" onClick={()=>{setPanel(null);openCredentials();}}>{uiText('账号与密钥')}</button>}
      {__BUTLER_DEVELOPMENT_GUIDE__&&full&&<DevelopmentNavigation active={current==='codex'?'projects':current==='codex-server'?'server':current==='multi-agent'?'multi-agent':null} settingsOpen={developerOpen}
        onServer={()=>{setPanel(null);chooseServer();}} onProjects={()=>{setPanel(null);chooseApplication('codex');}} onMultiAgent={()=>{setPanel(null);chooseMultiAgent();}} onSettings={()=>{setPanel(null);setDeveloperOpen(true);}}/>}
    </div></SetupDialog>}
    {panel==='device'&&<SetupDialog title={uiText('设备与连接')} onClose={()=>setPanel(null)}><div className="work-preferences">
      <h3>{hostName||uiText('当前设备')}</h3><ComputerPicker/>
      <p>{uiText('控制台 · ')}{access.mode==='local'?uiText('本机'):direct.preference==='direct'?uiText('直连'):uiText('云端')} · {service.online?uiText('在线'):uiText('等待主机连接')}</p>
      {access.mode==='public'&&<DirectConnection compact ready={!!service.data}/>}
      {!desktopMenu&&!appShell&&<button className="button" onClick={()=>{setPanel(null);setScreenOpen(true);}}>{uiText('主机锁屏')}</button>}
      {access.mode==='local'&&<button className="button" onClick={()=>{setPanel(null);setMobileOpen(true);}}>{uiText('手机连接设置')}</button>}
    </div></SetupDialog>}
    <div hidden={!workVisible} className={`workspace-body ${showWorkbench?'has-workbench':''} ${remoteNotice ? 'has-connection-notice' : ''} ${preview?'has-developer-preview':''}`}>
      {phoneNavigation&&full?<PhoneWorkspaceBar native={nativeBar} mspaceHost={setMspaceDock} reading={readingProject&&currentSession?{session:currentSession,project:catalog.directory?.projects.find(p=>p.id===currentSession.projectId)?.name,back:()=>{setTownNavigation({view:'projects'});showTown();}}:undefined} onFind={()=>setPanel('search')} toolbar={<>{returnButton}<div className="work-context" ref={setPhoneToolbar}/></>} host={hostName||uiText('当前设备')} ready={toolReady} openSession={openTownSession}
        prepare={draft=>{setWorkbenchDraft(draft);chooseMultiAgent();}}><DirectConnection compact ready={!!service.data}/></PhoneWorkspaceBar>
        :<DirectConnection compact quiet={appShell||townActive} ready={!!service.data}/>}
      <HumanBrowserConnection ready={toolReady}/>
      {workVisible&&navigationAlert}
      {remoteNotice && <div className="remote-connection-banner" role="status"><span>{!service.authorized?uiText('请重新连接设备。'):!service.online ? uiText('当前设备已离线，联网后会自动恢复。') : initialProblem?uiText('首次同步尚未完成，正在重试。'): uiText('暂时连不上主机，正在自动重连。')}</span><button onClick={() => service.reconnect()}>{uiText('重连')}</button></div>}
      {appShell&&returnButton}
      {showWorkbench&&<FileInviteContext.Provider value={{invite,clear:()=>setInvite(undefined)}}><WorkbenchLayout docked={!!documentDock} companion={companion} phoneToolbar={phoneNavigation||phoneSessionBar?phoneToolbar:undefined} desktop={desktop} ready={toolReady} hostName={hostName} onPrepareTask={draft=>{setWorkbenchDraft(draft);chooseMultiAgent();}}>
      {current==='recents'&&<RecentSessionsPage directory={catalog.directory} ready={toolReady} error={catalog.error} onRetry={()=>{catalog.refresh();if(!service.online)service.reconnect();}} onOpen={switchSession}/>}
      {selected===null&&homeSurface==='workflow'&&<WorkflowHome onOpenTask={target=>{setAgentTaskRequest(target);chooseMultiAgent();}} onTown={chooseTown} onOrchestration={chooseMultiAgent} onFileCenter={chooseFiles} onServer={chooseServer} onApplications={chooseCenter} onContinue={id=>continueSession(id)} onResearch={()=>{setButlerRequest({id:++navigationId.current,view:'browser'});chooseApplication('butler');}} onFiles={id=>continueSession(id,true)} onMobile={()=>setMobileOpen(true)} onSetup={()=>setSetupDialog('setup')}/>}
      {applicationsOpened&&<div className="workspace-host" hidden={selected!==null||homeSurface!=='applications'}><Suspense fallback={<p role="status">{uiText('正在打开应用中心…')}</p>}>{marketPage==='extensions'?<ExtensionCenter shellHeader={appShell} onBack={()=>showMarketPage('catalog')}/>:<ApplicationCenter shellHeader={appShell} workspacePins={pins} onExtensions={()=>showMarketPage('extensions')} personalPage={isPersonalArea(marketPage)?marketPage:undefined} onPersonal={page=>showMarketPage(page??'catalog')} collectionsOpen={marketPage==='collections'} onCollections={value=>showMarketPage(value?'collections':'catalog')} douyinOpen={marketPage==='douyin'} onDouyin={value=>showMarketPage(value?'douyin':'catalog')} managing={marketPage==='manage'} onManage={value=>showMarketPage(value?'manage':'catalog')} itineraryOpen={marketPage==='itinerary'} onItinerary={value=>showMarketPage(value?'itinerary':'catalog')} launchers={(query,empty)=><WorkspaceAppLinks navigate={navigate} pins={pins} query={query} empty={empty}/>} backLabel={centerReturn==='town'?uiText('返回城镇'):uiText('返回总览')} onMail={chooseMail} active={workVisible&&selected===null&&homeSurface==='applications'} onFiles={chooseFilesFromCenter} ready={toolReady} onHome={centerReturn==='town'?showTown:chooseHome} onPaint={()=>chooseApplication('paint')} onBrowser={()=>{setButlerRequest({id:++navigationId.current,view:'browser'});chooseApplication('butler');}} onSetup={()=>setSetupDialog('setup')}/>}</Suspense></div>}
      {filesOpened&&<div className="workspace-host" hidden={selected!==null||homeSurface!=='files'}><Suspense fallback={<p role="status">{uiText('正在打开文件中心…')}</p>}><HostFileCenter onDraft={(session,items)=>{
        setInvite({items,scope:fileScope('center-attachment'),access:fileAccessSignal(),threadId:sessionFileId(session)!});
        openTownSession(session);
      }} fileRequest={fileRequest} hostName={hostName} ready={toolReady} active={workVisible&&selected===null&&homeSurface==='files'} onHome={filesFromCenter?chooseCenter:chooseHome} backLabel={filesFromCenter?uiText('返回应用中心'):uiText('返回工作总览')} onSession={id=>continueSession(id,true)}/></Suspense></div>}
      {townVisited&&<div className="workspace-host" hidden={selected!==null||homeSurface!=='town'}><Suspense fallback={<p role="status">{uiText('正在打开云舱城镇…')}</p>}><OfficeSessionAddress.Provider value={setTownAddress}><ProjectSessionNavigation.Provider value={followProjectLink}><OfficeProjectOutlet.Provider value={setOfficePane}><TownWorkspace onPhoneTitleChange={appShell?setPhoneBuildingTitle:undefined} workspaceMenu={appShell||nativeBar==='inline'&&interfaceTheme==='classic'&&!phone} phoneNavigation={phoneNavigation} onReconnect={service.reconnect} initialPosition={initialTown} address={townAddress} initialOffice={initialOffice} navigation={setupOpen?undefined:townNavigation} onSurfaceChange={setTownSurface} active={workVisible&&selected===null&&homeSurface==='town'} ready={toolReady} onSession={session=>switchSession(session)} onImportContext={importContext} onOpenThread={continueSession}/></OfficeProjectOutlet.Provider></ProjectSessionNavigation.Provider></OfficeSessionAddress.Provider></Suspense></div>}
      {selected===null&&homeSurface==='mail'&&<Suspense fallback={<p role="status">{uiText('正在打开邮箱…')}</p>}><MailWorkspace ready={toolReady} onClose={showTown} closeLabel={uiText('返回城镇')}/></Suspense>}
      {selected===null&&homeSurface==='codex-server'&&<div className="workspace-host"><Suspense fallback={null}><CodexServerWorkspace/></Suspense></div>}
      <div className="workspace-host" hidden={selected!==null||homeSurface!=='multi-agent'}><VisitedWorkspace active={selected===null&&homeSurface==='multi-agent'}><MultiAgentWorkbench initialDraft={workbenchDraft} active={workVisible&&selected===null&&homeSurface==='multi-agent'} initialTask={agentTaskRequest}/></VisitedWorkspace></div>
      <div className="workspace-host" hidden={selected !== 'butler'}><VisitedWorkspace active={selected==='butler'}><ButlerWorkspace initialTaskId={butlerRequest?.taskId} initialView={butlerRequest?.view} viewRequestKey={butlerRequest?.id} service={service} selectedApplication={selected} importedContext={importedContext} onOpenApplication={chooseApplication} onOpenCodex={id=>{
        const session=catalog.directory?.sessions.find(item=>item.agent==='codex'&&(item.nativeThreadId===id||item.id===id));
        if(session)openTownSession(session);else continueSession(id);
      }}/></VisitedWorkspace></div>
      <div className="workspace-host" ref={projectHome} hidden={selected!=='codex'}/>
      {createPortal(<VisitedWorkspace active={!!pane?.active||selected==='codex'||!!initialProject||cloud.offline&&homeSurface==='town'}><ApplicationWorkspace onCurrentSession={setProjectSession} retainHistory workspaceMode app="codex" application={appList.find(app=>app.id==='codex')!}
        active={workVisible&&(pane?.active??(selected==='codex'))} ready={pane?.ready??canUseService} onImportContext={importContext}
        workflowRequest={sessionRequest} sessionOnly={!!pane} embeddedSession={pane?.session}
        historyTarget={pane?pane.historyTarget:sessionRequest?.historyTarget} onHistoryTargetConsumed={pane?.onHistoryTargetConsumed}
        uwRequest={pane?.uwRequest} onOpenWorker={pane?.onOpenWorker} onOpenThread={pane?.onOpenThread} onViewedSession={pane?.onViewedSession}/></VisitedWorkspace>,projectSurface)}
      <div className="workspace-host" hidden={selected!=='zcode'}><VisitedWorkspace active={selected==='zcode'}><ApplicationWorkspace app="zcode" workflowRequest={zcodeRequest} application={appList.find(app=>app.id==='zcode')!} active={workVisible&&selected==='zcode'} ready={canUseService} onImportContext={importContext}/></VisitedWorkspace></div>
      <div className="workspace-host" hidden={selected!=='paint'}><VisitedWorkspace active={selected==='paint'}><PaintWorkspace active={workVisible&&selected==='paint'} source={paintSource}/></VisitedWorkspace></div>
      </WorkbenchLayout></FileInviteContext.Provider>}
    </div>
  </div><ToolWindowsHost documentDock={documentDock} ready={toolReady} renderWindow={entry=><Suspense fallback={<p role="status">{uiText('正在打开工具…')}</p>}><ToolWindowContent entry={entry} ready={toolReady}/></Suspense>}/></ApplicationSwitchContext.Provider></FeatureStatusProvider></HostReadinessProvider></TownFunctionContext.Provider></SessionActivityContext.Provider>;
}
