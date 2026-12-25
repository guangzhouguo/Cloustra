import {uiText} from '../language';
import {OfficeComponents,officeMatch} from './OfficeComponents';
import {useEffect,useState} from 'react';
import {Icon} from '../icons';
import {SetupDialog} from '../SetupCenter';
import {useHostReadiness} from '../host-readiness';
import type {ApplicationPluginPackage} from '../../shared/application-plugin-package';
import {ApplicationEnvironment} from './ApplicationEnvironment';
import {ApplicationHelp} from './ApplicationHelp';
import {applicationAvailability} from './application-status';
import {filterTools} from './catalog';
import {bundledOnlyOffice} from './installed-packages';
import {MarketAppIcon} from './MarketAppIcon';
import {AppPinButton} from './AppPinButton';
import type {ApplicationPins} from './plugin-preferences';
import {PluginPackageManager} from './PluginPackageManager';
import type {ApplicationPlugin} from './plugin';
import type {ApplicationManagerState} from './use-application-manager';

const filters={all:'全部',installed:'已启用',pinned:'已固定',available:'未启用'} as const;
type Filter=keyof typeof filters;

export function InstallFeedback({manager}:{manager:ApplicationManagerState}){
  const feedback=manager.feedback;
  return feedback?<p className="market-install-feedback" role={feedback.failed?'alert':'status'}>
    <Icon name={feedback.failed?'warning':'check'} size={16}/>{uiText(feedback.message)}
  </p>:null;
}

function subtitle(app:ApplicationPlugin,office:ApplicationPluginPackage|null){
  if(app.id==='paint')return 'PhotoCraft · 内置图片编辑器';
  if(app.id==='onlyoffice')return uiText('Office 文档编辑 · {0}',(office??bundledOnlyOffice).version);
  if(app.extensions?.length)return app.extensions.slice(0,4).map(ext=>ext.toUpperCase()).join(' · ');
  return app.description;
}

export function ApplicationManagement({manager,pins,ready,active,onBack,onSetup}:{manager:ApplicationManagerState;pins:ApplicationPins;ready:boolean;active:boolean;onBack:()=>void;onSetup:()=>void}){
  const [filter,setFilter]=useState<Filter>('all'),[query,setQuery]=useState('');
  const [removing,setRemoving]=useState<{app:ApplicationPlugin;office:ApplicationPluginPackage|null}|null>(null);
  const [information,setInformation]=useState(false);
  useEffect(()=>{
    if(!active)return;
    function back(event:Event){
      if(document.querySelector('dialog[open]:not(:has(.manager-confirm))'))return;
      event.preventDefault();event.stopImmediatePropagation();
      if(removing)setRemoving(null);else onBack();
    }
    window.addEventListener('cloustra-android-back',back,true);
    return ()=>window.removeEventListener('cloustra-android-back',back,true);
  },[active,removing,onBack]);
  const host=useHostReadiness(),apps=filterTools(query);
  const installedApps=apps.filter(app=>manager.installed(app.id));
  const groups={available:apps.filter(app=>!manager.installed(app.id)),installed:installedApps,pinned:installedApps.filter(app=>pins.ids.has(app.id))};
  const visibleGroups=filter==='all'?(['available','installed'] as const):[filter];
  return <main className="application-center market-center market-manager" aria-label={uiText('管理应用')}><div className="market-content manager-content">
    <div className="market-toolbar"><nav aria-label={uiText('当前位置')}><button type="button" onClick={onBack} aria-label={uiText('返回应用中心')}><Icon name="chevron" size={16}/>{uiText('应用中心')}</button></nav></div>
    <header className="market-heading manager-heading"><h1>{uiText('管理应用')}</h1>
      <label className="market-search"><Icon name="search" size={18}/><input type="search" aria-label={uiText('搜索管理的应用')} placeholder={uiText('搜索应用或文件格式')} value={query} onChange={event=>setQuery(event.target.value)}/></label>
    </header>
    <div className="manager-filters" role="group" aria-label={uiText('筛选应用')}>
      {(Object.keys(filters) as Filter[]).map(key=><button key={key} type="button" aria-pressed={filter===key} onClick={()=>setFilter(key)}>{uiText(filters[key])}</button>)}
    </div>
    <InstallFeedback manager={manager}/>
    {active&&<OfficeComponents query={query} filter={filter}/>}
    {visibleGroups.map(group=>{
      const installed=group!=='available',items=groups[group];
      if(!items.length)return null;
      return <section key={group} className="manager-group" aria-label={uiText(filters[group])}>
        <h2>{uiText(filters[group])} <span>{items.length}</span></h2>
        <ul className="manager-list">{items.map(app=>{
          const pending=manager.operation?.id===app.id?manager.operation:null;
          const action=installed?manager.removeLabel(app.id):manager.installLabel(app.id);
          const label=pending?uiText(pending.label)+(pending.percent===undefined?'':' '+pending.percent+'%'):action;
          return <li key={app.id} data-tool={app.id}>
            <div className="manager-app-icon"><MarketAppIcon app={app}/>
              {installed&&<AppPinButton app={app} pins={pins} disabled={!!pending}/>}
            </div>
            <div className="manager-app-info"><h3>{uiText(app.name)}</h3><p>{uiText(subtitle(app,manager.office))}</p></div>
            <button type="button" className="manager-action" data-installed={installed} disabled={manager.busy}
              aria-label={uiText(label)+' '+uiText(app.name)} onClick={()=>installed?setRemoving({app,office:app.id==='onlyoffice'?manager.office:null}):void manager.install(app)}><span>{uiText(label)}</span></button>
          </li>;
        })}</ul>
      </section>;
    })}
    {!(query.trim()&&(officeMatch(query,'office')||officeMatch(query,'kit')))&&visibleGroups.every(group=>!groups[group].length)&&<p className="manager-empty">{query.trim()?uiText('没有找到匹配的应用。'):filter==='pinned'?uiText('还没有固定应用。'):filter==='installed'?uiText('还没有启用应用。'):uiText('所有应用均已启用。')}</p>}
    <div className="manager-support">
      {manager.officeConfigured&&<PluginPackageManager manager={manager}/>}
      <details className="market-support" onToggle={event=>setInformation(event.currentTarget.open)}><summary>{uiText('应用与主机信息')}</summary>
        {information&&<div className="manager-support-body"><dl>{filterTools('').map(app=><div key={app.id}><dt>{uiText(app.name)}</dt>
          <dd>{uiText(app.description)} {uiText(app.note)}</dd><dd>{manager.installed(app.id)?uiText(applicationAvailability(app.id,ready,host.report).detail):manager.missingPackage(app.id)?uiText('未安装'):uiText('已停用')}</dd>
          {['word','excel'].includes(app.id)&&<dd>{host.report?.features?.some(f=>f.id==='office-collaboration-v3')?uiText('AI 支持实时修改、分析与副本'):uiText('AI 新能力需要更新主机')}</dd>}
        </div>)}</dl><ApplicationHelp officeConfigured={manager.officeConfigured}/><ApplicationEnvironment report={host.report} onRefresh={()=>{void host.refresh(true).catch(()=>{});}}/>
          <button className="button" type="button" onClick={onSetup}>{uiText('功能与准备')}</button></div>}
      </details>
    </div>
    {removing&&<SetupDialog title={uiText('{0}{1}？',uiText(manager.removeLabel(removing.app.id)),uiText(removing.app.name))} onClose={()=>setRemoving(null)}>
     <div className="manager-confirm">
      {removing.office
        ?<p>{uiText('将卸载 ')}{removing.office.name} {removing.office.version}{uiText(' 插件包。仅影响此客户端的当前账号和主机，已保存的文件和主机上的文档服务不受影响。')}</p>
        :<p>{uiText('仅在此客户端的当前账号和主机下停用这款内置应用。已保存的文件和固定设置会保留，可在「未启用」中恢复。')}</p>}
      <div><button type="button" onClick={()=>setRemoving(null)}>{uiText('取消')}</button><button type="button" className="manager-destructive" onClick={()=>{
        setRemoving(null);void manager.uninstall(removing.app,removing.office);
      }}>{uiText(manager.removeLabel(removing.app.id))}</button></div>
     </div>
    </SetupDialog>}
  </div></main>;
}
