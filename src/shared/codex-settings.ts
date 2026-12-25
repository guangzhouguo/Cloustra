import {z} from 'zod';

const selectionValue=(max:number)=>z.string().min(1).max(max).regex(/^[^\u0000-\u001f\u007f]+$/u);
export const sessionCreationSettingsSchema=z.object({
  model:selectionValue(160).optional(),
  effort:selectionValue(30).optional(),
  permissionMode:z.enum(['read-only','workspace','full-access']).optional(),
}).strict().refine(value=>(value.model===undefined)===(value.effort===undefined),'请选择模型及其支持的思考强度。');
export type SessionCreationSettings=z.infer<typeof sessionCreationSettingsSchema>;
export interface SessionCreationOptions {
  models:CodexModelOption[];
  permissions:CodexPermissionOption[];
  defaults:SessionCreationSettings;
}

export function creationSelectionError(settings:SessionCreationSettings,options:SessionCreationOptions):string|undefined {
  const selected=options.models.find(m=>m.model===settings.model);
  if(settings.model&&!selected?.supportedReasoningEfforts.some(e=>e.reasoningEffort===settings.effort))
    return '所选模型或思考强度已不可用，请重新选择。';
  if(settings.permissionMode&&!options.permissions.some(p=>p.id===settings.permissionMode))
    return '当前项目不允许所选权限，请重新选择。';
}

export interface CodexReasoningEffortOption { reasoningEffort:string; description:string }
export type CodexPermissionMode='read-only'|'workspace'|'full-access';
export interface CodexPermissionOption {id:CodexPermissionMode;label:string;description:string}
export interface CodexPermissionsView {
  mode:CodexPermissionMode|null;
  profileId:string|null;
  approvalPolicy:string|null;
  options:CodexPermissionOption[];
  canEdit:boolean;
  reason?:string;
}
export interface CodexModelOption {
  id:string;
  model:string;
  displayName:string;
  description:string;
  defaultReasoningEffort:string;
  supportedReasoningEfforts:CodexReasoningEffortOption[];
}
export interface CodexSessionSettingsView {
  threadId:string;
  model:string|null;
  reasoningEffort:string|null;
  /** Native GPT experience. Absent on old hosts; null means unconfirmed. */
  gptMode?:'codex'|'gptwork'|null;
  models:CodexModelOption[];
  revision:string;
  canEdit:boolean;
  reason?:string;
  /** Absent on older hosts. Never infer this from model or global defaults. */
  permissions?:CodexPermissionsView;
}
export interface CodexSessionSettingsUpdate { revision:string; model?:string; effort?:string;permissionMode?:CodexPermissionMode }
export interface CodexSessionSettingsResult {
  threadId:string;
  status:'updated'|'unknown';
  settings?:CodexSessionSettingsView;
  message?:string;
}
