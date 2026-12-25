import type {CodexBridgeStatus} from './codex-sync.js';
export type CapabilityState='available'|'partial'|'needs-action'|'unavailable';
export interface HostCapability {id:string;name:string;state:CapabilityState;detail:string}
export type SetupStepId='codex'|'model'|'browser'|'mobile'|'documents';
export type SetupAction='repair-codex-connection'|'open-codex'|'configure-model'|'pair-mobile'|'repair-documents';
export interface SetupStep {id:SetupStepId;label:string;state:'done'|'pending'|'optional'|'blocked';detail:string;action?:SetupAction;reasonCode?:CodexBridgeStatus['reasonCode']}
export interface HostReadiness {state:'ready'|'partial'|'needs-setup';steps:SetupStep[]}
export const codexConnectionActions=['reconnect','open-shared','enable-menu','disable-menu'] as const;
export type CodexConnectionAction=typeof codexConnectionActions[number];
export interface CodexConnectionInfo {
 desktop:'shared'|'unconfirmed'|'unavailable'|'unknown';
 menu:'enabled'|'available'|'conflict'|'unsupported';
 canOpen:boolean;
 mac?:{hostConnected:boolean;state:'shared'|'closed'|'sidecar'|'separate'|'unknown';detail:string;manual:boolean};
}
export interface HostCapabilitiesReport {platform?:string;observedAt:string;checking:boolean;archivedConnections:number;features:HostCapability[];readiness?:HostReadiness;codexConnection?:CodexConnectionInfo}
export function readinessState(steps:SetupStep[]):HostReadiness['state'] {
 const core=steps.filter(step=>step.id==='codex'||step.id==='model');
 if(core.length===2&&core.every(step=>step.state==='done'))return steps.some(step=>step.state==='blocked')?'partial':'ready';
 return core.some(step=>step.state==='done')?'partial':'needs-setup';
}
/** Old hosts remain usable without presenting an unknown capability as ready. */
export function readinessForReport(report:HostCapabilitiesReport):HostReadiness {
 if(report.readiness)return report.readiness;
 const feature=(id:string)=>report.features.find(item=>item.id===id);
 const codex=feature('codex-send'),model=feature('butler'),documents=feature('documents'),configured=!!model&&['available','partial'].includes(model.state);
 const steps:SetupStep[]=[
  {id:'codex',label:'连接 Codex',state:codex?.state==='available'?'done':'pending',detail:codex?.detail??'旧版本未提供连接证据，请在主机上检查。',action:codex?.state==='available'?undefined:codex?.state==='needs-action'?'open-codex':'repair-codex-connection'},
  {id:'model',label:'配置模型',state:configured?'done':'pending',detail:model?.detail??'尚未确认模型配置。',action:configured?undefined:'configure-model'},
  {id:'mobile',label:'手机 / iPad',state:'optional',detail:'可稍后配对，不影响本机使用。',action:'pair-mobile'},
  {id:'documents',label:'文档处理',state:documents?.state==='available'?'done':'blocked',detail:documents?.detail??'尚未确认文档运行环境。',action:documents?.state==='available'?undefined:'repair-documents'},
 ];
 return {state:readinessState(steps),steps};
}
