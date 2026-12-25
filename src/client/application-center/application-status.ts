import type {HostCapabilitiesReport} from '../../shared/host-capabilities';
export function documentToolsOnDemand(report:HostCapabilitiesReport|null){
 return !!report?.readiness?.steps.some(step=>step.id==='documents'&&(step.state==='pending'||step.state==='optional'))
  && report.features.some(feature=>feature.id==='documents'&&feature.state==='needs-action');
}
export type ApplicationAvailability={state:'ready'|'connect'|'install'|'setup'|'unknown';label:string;detail:string};
export function applicationAvailability(id:string,ready:boolean,report:HostCapabilitiesReport|null):ApplicationAvailability{
 if(!ready)return {state:'connect',label:'需要连接主机',detail:'连接恢复后可打开与保存主机文件。'};
 const documents=report?.features.find(v=>v.id==='documents');
 if(['word','excel','pdf','script'].includes(id)){
  if(!documents)return {state:'unknown',label:'待检测',detail:'尚未取得主机文档能力，请重新检测。'};
  if(documentToolsOnDemand(report))return {state:'unknown',label:'使用时验证',detail:documents.detail};
  if(['unavailable','needs-action'].includes(documents.state))return {state:'setup',label:'检查文档环境',detail:documents.detail};
  if(documents.state==='partial')return {state:'setup',label:'部分可用',detail:documents.detail};
  return {state:'ready',label:'可使用',detail:id==='word'||id==='excel'?'可独立打开；AI 能力按当前主机检测。':'可独立打开设备或主机文件。'};
 }
 if(id==='onlyoffice')return {state:'setup',label:'检查服务',detail:'插件已安装，还需来源主机的 ONLYOFFICE Docs 服务。'};
 return {state:'ready',label:'可打开',detail:'具体格式与功能会在打开时验证。'};
}
