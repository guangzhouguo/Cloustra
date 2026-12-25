import {uiText} from '../language';
import {OfficeComponents,officeMatch} from './OfficeComponents';
import {isPersonalArea,type PersonalArea} from '../../shared/personal/domain';
import {Icon} from '../icons';
import {useInterfaceTheme} from '../ThemeToggle';
import {AppPinButton} from './AppPinButton';
import {RecoverableDrafts} from './RecoverableDrafts';
import {ApplicationQuickStart} from './ApplicationQuickStart';
import {MarketCatalog} from './MarketCatalog';
import {MarketSessionFiles} from './MarketSessionFiles';
import {computerBasePath} from '../computer-scope';
import {WorkbenchRecentDocuments} from '../WorkbenchRecentDocuments';
import {openConference} from '../meetings/open-conference';
import {WebSpacesWorkspace} from '../web-spaces/WebSpacesWorkspace';
import {lazy,Suspense,useRef,useState} from 'react';
import {SetupDialog} from '../SetupCenter';
import type {useWorkspacePins} from '../WorkspaceNavigation';
import {errorText} from '../api';
import {useToolWindows} from '../ToolWindows';
import {applicationRegistry,filterTools} from './catalog';
import type {ApplicationPlugin} from './plugin';
import {ApplicationManagement,InstallFeedback} from './ApplicationManagement';
import {useApplicationManager} from './use-application-manager';
import {useApplicationPins} from './plugin-preferences';
import {packageScope} from './installed-packages';
import './application-center.css';
import './market.css';
import './application-management.css';

const PersonalApp=lazy(()=>import('../personal/PersonalApp'));
const CollectionsApp=lazy(()=>import('../collections/CollectionsApp'));
const DouyinApp=lazy(()=>import('../douyin/DouyinApp'));
const ItineraryApp=lazy(()=>import('../itinerary/ItineraryApp'));

export function ApplicationCenter({shellHeader=false,onExtensions,personalPage,onPersonal,ready,managing,onManage,itineraryOpen=false,onItinerary,collectionsOpen=false,onCollections,douyinOpen=false,onDouyin,active=true,onHome,onPaint,onBrowser,onSetup,onFiles,onMail,launchers,workspacePins,backLabel='返回城镇' }:{workspacePins?:ReturnType<typeof useWorkspacePins>;shellHeader?:boolean;onExtensions?:()=>void;personalPage?:PersonalArea;onPersonal?:(page:PersonalArea|null)=>void;collectionsOpen?:boolean;onCollections?:(open:boolean)=>void;douyinOpen?:boolean;onDouyin?:(open:boolean)=>void;itineraryOpen?:boolean;onItinerary?:(open:boolean)=>void;managing:boolean;onManage:(value:boolean)=>void;ready:boolean;active?:boolean;onHome:()=>void;onPaint:()=>void;onBrowser:()=>void;onSetup:()=>void;onFiles?:()=>void;onMail?:()=>void;launchers?:(query:string,empty:import('react').ReactNode)=>import('react').ReactNode;backLabel?:string}){
 const classic=useInterfaceTheme()==='guo';
 const store=useToolWindows(),manager=useApplicationManager(),pins=useApplicationPins();
 const [query,setQuery]=useState(''),[target,setTarget]=useState<string|null>(null),[error,setError]=useState('');
 const [pinLocations,setPinLocations]=useState(false);
 const paintPin=useRef<HTMLButtonElement>(null);
 const cards=filterTools(query);
 const fileApps=applicationRegistry.list().filter(plugin=>plugin.sessionFiles&&manager.installed(plugin.id));
 const selected=fileApps.find(plugin=>plugin.id===target);
 function open(plugin:ApplicationPlugin){
  setError('');
  plugin.launch({
    store,computerBase:computerBasePath(),openMail:onMail,openConference:()=>{void openConference().catch(reason=>setError(errorText(reason)));},openWebSpaces:()=>setTarget('spaces'),openPersonal:page=>onPersonal?onPersonal(page):setTarget(page),openCollections:()=>onCollections?onCollections(true):setTarget('collections'),openDouyin:()=>onDouyin?onDouyin(true):setTarget('douyin'),openItinerary:()=>onItinerary?onItinerary(true):setTarget('itinerary'),openPaint:onPaint,openBrowser:onBrowser,openHostFiles:onFiles,
    showSessionFiles:()=>setTarget(plugin.id),
  });
 }
 const area=personalPage??(isPersonalArea(target)?target:undefined);
 if(area)return <Suspense fallback={<p role="status">{uiText('正在打开应用…')}</p>}><PersonalApp key={packageScope()+area} area={area} ready={ready} active={active} onBack={()=>onPersonal?onPersonal(null):setTarget(null)}/></Suspense>;
 if(collectionsOpen||target==='collections')return <Suspense fallback={<p role="status">{uiText('正在打开我的收藏…')}</p>}><CollectionsApp key={packageScope()} ready={ready} active={active} onBack={()=>onCollections?onCollections(false):setTarget(null)}/></Suspense>;
 if(douyinOpen||target==='douyin')return <Suspense fallback={<p role="status">{uiText('正在打开抖音…')}</p>}><DouyinApp key={packageScope()} ready={ready} active={active} onBack={()=>onDouyin?onDouyin(false):setTarget(null)}/></Suspense>;
 if(itineraryOpen||target==='itinerary')return <Suspense fallback={<p role="status">{uiText('正在打开我的行程…')}</p>}><ItineraryApp key={packageScope()} ready={ready} active={active} onBack={()=>onItinerary?onItinerary(false):setTarget(null)}/></Suspense>;
 if(target==='spaces')return <WebSpacesWorkspace ready={ready} onClose={()=>setTarget(null)}/>;
 if(managing)return <ApplicationManagement key={packageScope()} manager={manager} pins={pins} active={active} ready={ready} onSetup={onSetup} onBack={()=>onManage(false)}/>;
 if(selected)return <MarketSessionFiles selected={selected} applications={fileApps} active={active} ready={ready} onSelect={setTarget} onBack={()=>setTarget(null)} onSetup={onSetup}/>;
 const launch=(plugin:ApplicationPlugin)=>manager.installed(plugin.id)?open(plugin):void manager.install(plugin);
 // Keep the chooser outside the grid: pinning can move the card between sections.
 const paintInCenter=pins.ids.has('paint'),paintInMenu=workspacePins?.pins.includes('paint');
 const pinButton=(plugin:ApplicationPlugin,pending:boolean)=>plugin.id==='paint'&&workspacePins
  ?<button type="button" ref={paintPin} className="market-pin-toggle" aria-label={uiText(plugin.name)+uiText('，选择固定位置')} aria-haspopup="dialog"
    title={uiText('固定到应用中心或工作区菜单')} data-pinned={paintInCenter||paintInMenu} disabled={pending} onClick={()=>setPinLocations(true)}>
    <span aria-hidden="true"><Icon name="pin" size={15}/></span>
   </button>
  :<AppPinButton app={plugin} pins={pins} disabled={pending}/>;
 const placement=workspacePins&&pinLocations&&active&&<SetupDialog title={uiText('图片编辑的固定位置')} className="market-pin-dialog" onClose={()=>{
  setPinLocations(false);
  requestAnimationFrame(()=>paintPin.current?.focus());
 }}>
  <label><input type="checkbox" checked={paintInCenter} onChange={event=>void pins.setPinned('paint',event.target.checked)}/>{uiText('应用中心')}</label>
  <label><input type="checkbox" checked={paintInMenu} onChange={()=>workspacePins.toggle('paint')}/>{uiText('工作区菜单')}</label>
 </SetupDialog>;
 const recent=<><WorkbenchRecentDocuments ready={ready} active={active} compact/>
    <ApplicationQuickStart ready={ready} onFiles={manager.installed('files')?onFiles:undefined} onSessionFiles={fileApps.length?()=>setTarget(fileApps[0].id):undefined} onLaunch={id=>{const p=applicationRegistry.get(id);if(p&&manager.installed(id))open(p);}}/></>;
 if(classic){
  const components=!!query.trim()&&(officeMatch(query,'office')||officeMatch(query,'kit'));
 const visible=cards.slice().sort((a,b)=>Number(manager.installed(b.id)&&pins.ids.has(b.id))-Number(manager.installed(a.id)&&pins.ids.has(a.id)));
  const empty=!components&&!visible.length&&<p role="status">{uiText('没有找到匹配的应用。')}</p>;
  return <main className="application-center" aria-label={uiText('应用中心')}>
   <header className="application-center-heading">
    {!shellHeader&&<div><span className="eyebrow">CLOUSTRA · APPLICATIONS</span><h1>{uiText('应用中心')}</h1><p>{uiText('可直接新建或打开文档，也可以使用所属会话的 M 空间文件。')}</p></div>}
    <div className="application-center-header-actions">
     {!shellHeader&&<button className="button" type="button" onClick={onHome}>{backLabel}</button>}
     {onExtensions&&<button className="button" type="button" onClick={onExtensions}>{uiText('浏览器扩展')}</button>}
     <button className="button" type="button" onClick={()=>onManage(true)}>{uiText('管理应用')}</button>
     <button className="button" type="button" onClick={onSetup}>{uiText('功能与准备')}</button>
    </div>
   </header>
   <label className="application-center-search">{uiText('搜索应用')}<input type="search" aria-label={uiText('搜索应用')} value={query} onChange={event=>setQuery(event.target.value)} placeholder={uiText('例如 Word、Excel、图片、Python')}/></label>
   <InstallFeedback manager={manager}/>
   {components&&<OfficeComponents query={query}/>}
    <div className="application-center-grid">{visible.map(plugin=>{
    const installed=manager.installed(plugin.id);
    const pending=manager.operation?.id===plugin.id;
    const action=pending?manager.operation!.label:installed?'打开':manager.installLabel(plugin.id);
    return <article key={plugin.id} className="application-center-card" data-tool={plugin.id} aria-label={uiText(plugin.name)}>
     <div className="application-card-top"><span className="application-center-mark" aria-hidden="true">{plugin.mark}</span>
      {installed&&pinButton(plugin,pending)}
     </div>
     <h2>{uiText(plugin.name)}</h2><p>{uiText(plugin.description)}</p><small>{uiText(plugin.note)}</small>
     <div className="application-card-actions">
      <button className="button primary" type="button" disabled={pending||(!installed&&manager.busy)||(installed&&!plugin.worksOffline&&!ready)} aria-label={uiText('{0}{1}',uiText(action),uiText(plugin.name))} onClick={()=>launch(plugin)}>{uiText(action)}</button>
      {installed&&plugin.sessionFiles&&<button className="button" type="button" disabled={!ready} aria-label={uiText(plugin.name)+uiText('的会话文件')} onClick={()=>setTarget(plugin.id)}>{uiText('会话文件')}</button>}
     </div>
    </article>;
   })}</div>
   {placement}
   {launchers?launchers(query,empty):empty}
   {!query.trim()&&<div className="application-center-recent">{recent}</div>}
   {!ready&&<p role="status">{uiText('主机暂不可达。连接恢复后可打开主机文件。')}</p>}
   <RecoverableDrafts ready={ready}/>
   {error&&<p role="alert">{uiText(error)}</p>}
  </main>;
 }
 const search=<label className="market-search"><Icon name="search" size={18}/><input type="search" aria-label={uiText('搜索应用')} value={query} onChange={event=>setQuery(event.target.value)} placeholder={shellHeader?uiText('搜索应用'):uiText('搜索应用或文件格式')}/></label>;
 return <main className="application-center market-center" aria-label={uiText('应用中心')}><div className="market-content">
  <div className={shellHeader?"market-toolbar market-shell-tools":"market-toolbar"}>
   {!shellHeader&&<nav aria-label={uiText('当前位置')}><button type="button" onClick={onHome} aria-label={backLabel}><Icon name="chevron" size={14}/>{backLabel==='返回城镇'?uiText('我的城镇'):backLabel}</button><span aria-hidden="true">/</span><span>{uiText('小镇集市')}</span></nav>}
   {shellHeader&&search}
   <div className="market-actions">
    <button type="button" onClick={()=>onManage(true)}><Icon name="settings" size={16}/>{uiText('管理应用')}</button>
   </div>
  </div>
  {!shellHeader&&<header className="market-heading market-home-heading"><h1>{uiText('应用中心')}</h1>
   {search}
  </header>}
  <InstallFeedback manager={manager}/>
  {placement}
  <MarketCatalog query={query} cards={cards} pins={pins} pinButton={pinButton} ready={ready}
   manager={manager} onLaunch={launch}
   launchers={launchers} recent={recent}/>
  {!ready&&<p role="status">{uiText('主机暂不可达。连接恢复后可打开主机文件。')}</p>}
  <RecoverableDrafts ready={ready}/>
  {error&&<p role="alert">{uiText(error)}</p>}
 </div></main>;
}
