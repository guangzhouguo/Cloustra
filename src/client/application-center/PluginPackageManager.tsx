import {uiText} from '../language';
import {useRef} from 'react';
import {comparePackageVersions} from '../../shared/application-plugin-package';
import packageUrl from './packages/onlyoffice.cloustra-plugin.json?url&no-inline';
import {bundledOnlyOffice,previousPluginPackage} from './installed-packages';
import type {ApplicationManagerState} from './use-application-manager';

export function PluginPackageManager({manager}:{manager:ApplicationManagerState}){
  const picker=useRef<HTMLInputElement>(null);
  const installed=manager.office,previous=previousPluginPackage();
  const update=installed&&comparePackageVersions(bundledOnlyOffice.version,installed.version)>0;
  return <details className="market-support"><summary>{uiText('ONLYOFFICE 安装包')}</summary>
    <div className="market-package-tools">
      <p>{uiText('随附版本 ')}{bundledOnlyOffice.version}{installed?uiText(' · 本机版本 ')+installed.version:''}</p>
      {update&&<button type="button" disabled={manager.busy} onClick={()=>void manager.installOfficePackage()}>{uiText('安装随附更新')}</button>}
      {previous&&<button type="button" disabled={manager.busy} onClick={()=>void manager.restoreOfficePackage(previous)}>{uiText('恢复上一版本 ')}{previous.version}</button>}
      <button type="button" disabled={manager.busy} onClick={()=>picker.current?.click()}>{uiText('从文件安装或更新')}</button>
      <a href={packageUrl} download="onlyoffice.cloustra-plugin.json">{uiText('下载随附插件包')}</a>
      <input ref={picker} type="file" hidden accept=".cloustra-plugin.json,.json,application/json" aria-label={uiText('选择云舱插件包')} onChange={event=>{
        const file=event.currentTarget.files?.[0];event.currentTarget.value='';if(file)void manager.installOfficePackage(file);
      }}/>
    </div>
  </details>;
}
