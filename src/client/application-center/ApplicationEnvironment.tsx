import {uiText} from '../language';
import {useEffect,useState} from 'react';
import {apiGet} from '../api';
import type {HostCapabilitiesReport} from '../../shared/host-capabilities';
declare const __BUTLER_BUILD__:{buildId:string}|undefined;
const loadedBuild=typeof __BUTLER_BUILD__==='undefined'?null:__BUTLER_BUILD__.buildId;
type Versions={running?:{buildId?:string};installed?:{buildId?:string};selected?:string;previewBuild?:{buildId?:string};backendInstalled?:{buildId?:string}};
export function ApplicationEnvironment({report,onRefresh}:{report:HostCapabilitiesReport|null;onRefresh:()=>void}){const [versions,setVersions]=useState<Versions|null>(null),[busy,setBusy]=useState(false);
 useEffect(()=>{const controller=new AbortController();void apiGet<Versions>('/api/developer/status',controller.signal).then(setVersions).catch(()=>{});return()=>controller.abort();},[]);
 const feature=report?.features?.find(f=>f.id==='office-collaboration-v3'),pending=versions?.backendInstalled?.buildId&&versions.backendInstalled.buildId!==versions.running?.buildId;
 return <section className="application-environment" aria-label={uiText('应用能力与更新状态')}><span>{pending?uiText('后台更新已安装，等待安全重启'):!report?uiText('尚未取得主机能力，请连接后重新检测'):feature?uiText('已检测当前主机能力'):uiText('部分新功能需要更新主机后启用')}</span><button type="button" className="button" disabled={busy} onClick={()=>{setBusy(true);onRefresh();void apiGet<Versions>('/api/developer/status').then(setVersions).catch(()=>{}).finally(()=>setBusy(false));}}>{busy?uiText('正在检测…'):uiText('重新检测')}</button><details><summary>{uiText('版本与能力')}</summary><p>{uiText('当前页面：')}{loadedBuild??uiText('未标记开发界面')}<br/>{uiText('所选界面：')}{versions?.selected??versions?.installed?.buildId??uiText('尚未确认')}<br/>{uiText('运行后台：')}{versions?.running?.buildId??uiText('尚未确认')}<br/>{uiText('已安装后台：')}{versions?.backendInstalled?.buildId??uiText('旧主机未报告')}</p><p>{feature?uiText(feature.detail):uiText('当前主机未报告 Excel 实时 AI、分析与副本能力。基础编辑仍按现有能力提供。')}</p>{loadedBuild&&versions?.selected&&loadedBuild!==versions.selected&&<p role="status">{uiText('当前页面仍是旧界面。请保存工作后刷新。')}</p>}{versions?.selected&&versions.previewBuild?.buildId&&versions.selected!==versions.previewBuild.buildId&&<p role="status">{uiText('原访问入口尚未切到所选界面，请等待更新完成后保存草稿并刷新。')}</p>}</details></section>;
}
