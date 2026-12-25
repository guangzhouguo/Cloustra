import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {serverPermissionModeSchema} from '../shared/agent-workbench.js';
import {z} from 'zod';
import type {CodexBridge} from './codex-platform.js';
import type {CodexPermissionMode,CodexPermissionOption,CodexPermissionsView} from '../shared/codex-settings.js';

// Host-local preference for newly created user sessions only.
export function readNewSessionPermissionMode(dataDir:string):CodexPermissionMode|undefined {
  try {
    const settings=JSON.parse(readFileSync(join(dataDir,'session-defaults.json'),'utf8'));
    return z.object({permissionMode:serverPermissionModeSchema}).parse(settings).permissionMode;
  }catch(error){
    if((error as NodeJS.ErrnoException).code!=='ENOENT')console.warn('Invalid session-defaults.json; using the native session defaults.');
    return undefined;
  }
}

const presets:Array<CodexPermissionOption&{profile:string;sandbox:'read-only'|'workspace-write'|'danger-full-access';approvalPolicy:'on-request'|'never'}>=[
  {id:'read-only',profile:':read-only',sandbox:'read-only',approvalPolicy:'on-request',label:'只读',description:'默认只读；需要额外权限时请求你审批。'},
  {id:'workspace',profile:':workspace',sandbox:'workspace-write',approvalPolicy:'on-request',label:'工作区访问',description:'允许在会话工作区读写；需要额外权限时请求你审批。'},
  {id:'full-access',profile:':danger-full-access',sandbox:'danger-full-access',approvalPolicy:'never',label:'完全访问',description:'允许访问主机文件和网络，执行操作无需审批。'},
];
export function codexPermissionPreset(mode:CodexPermissionMode) {
  const preset=presets.find(item=>item.id===mode);
  if(!preset)throw Object.assign(Error('未知的 Codex 权限模式。'),{status:400});
  return preset;
}
const object=(value:unknown):Record<string,unknown>=>value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{};
const profileSchema=z.object({id:z.string().min(1).max(4096),description:z.string().nullable().optional(),allowed:z.boolean()});
const fullAccessSandbox=z.object({type:z.literal('dangerFullAccess')}).strict();
const unavailable=():CodexPermissionsView=>({mode:null,profileId:null,approvalPolicy:null,options:[],canEdit:false,reason:'当前主机未能确认权限设置，请在电脑端查看或刷新重试。'});

export function codexPermissionMode(value:unknown):CodexPermissionMode|null {
  const runtime=object(value),profileId=object(runtime.activePermissionProfile).id;
  if(runtime.approvalsReviewer!=='user')return null;
  // Legacy native threads may report their effective sandbox without a named
  // profile. Recognize only the complete full-access policy, not a guessed ID.
  if(runtime.activePermissionProfile==null&&runtime.approvalPolicy==='never'&&fullAccessSandbox.safeParse(runtime.sandbox).success)return 'full-access';
  return presets.find(p=>p.profile===profileId&&p.approvalPolicy===runtime.approvalPolicy)?.id??null;
}

export async function allowedPermissionOptions(bridge:Pick<CodexBridge,'request'>,cwd:string) {
  const allowed=new Set<string>(),seen=new Set<string>(),cursors=new Set<string>();let cursor:string|undefined;
  for(let page=0;page<100;page++){
    const result=object(await bridge.request('permissionProfile/list',{cwd,limit:100,...(cursor?{cursor}:{})}));
    for(const item of z.array(profileSchema).parse(result.data)){
      if(seen.has(item.id))throw Error('Duplicate permission profile');
      seen.add(item.id);if(item.allowed)allowed.add(item.id);
    }
    if(result.nextCursor==null)return presets.filter(p=>allowed.has(p.profile)).map(({id,label,description})=>({id,label,description}));
    if(typeof result.nextCursor!=='string'||!result.nextCursor||cursors.has(result.nextCursor))throw Error('Invalid permission cursor');
    cursors.add(result.nextCursor);cursor=result.nextCursor;
  }
  throw Error('Incomplete permission catalog');
}

export function needsNativePermissionConfirmation(error:unknown):boolean {
  // Early relay versions returned the exact refusal text without a reason code.
  return error instanceof Error&&object(error).delivery==='not-sent'&&
    (object(error).reason==='native-permissions-required'||error.message==='原会话的权限设置尚未恢复，请从原生界面打开这条会话一次；未使用默认权限或个人额度。');
}

/** An initial subscription already returned the current settings. Cached subscriptions need a fresh read. */
export async function readCodexPermissions(bridge:Pick<CodexBridge,'request'>,threadId:string,freshResume?:unknown):Promise<{view:CodexPermissionsView;fingerprint:string}> {
  let view=unavailable(),evidence:unknown=null;
  try {
    const runtime=object(freshResume??await bridge.request('thread/resume',{threadId,excludeTurns:true}));
    if(object(runtime.thread).id!==threadId||typeof runtime.cwd!=='string'||!runtime.cwd)throw Error('Unconfirmed permission scope');
    const profile=object(runtime.activePermissionProfile);
    if(runtime.activePermissionProfile!=null&&(typeof profile.id!=='string'||!profile.id)||typeof runtime.approvalsReviewer!=='string'||runtime.approvalPolicy==null)throw Error('Unconfirmed native permissions');
    const profileId=typeof profile.id==='string'?profile.id:null;
    const approvalPolicy=typeof runtime.approvalPolicy==='string'?runtime.approvalPolicy:'granular';
    const mode=codexPermissionMode(runtime);
    evidence=[runtime.cwd,profile,runtime.approvalPolicy,runtime.approvalsReviewer,runtime.sandbox];
    view={mode,profileId,approvalPolicy,canEdit:false,options:[],reason:'当前主机未提供可选权限模式，请在电脑端修改。'};
    const options=await allowedPermissionOptions(bridge,runtime.cwd);
    view={mode,profileId,approvalPolicy,options,canEdit:options.length>0,...(!options.length?{reason:'主机策略未允许可选的权限模式。'}:{})};
  }catch(error){if(needsNativePermissionConfirmation(error))throw error;}
  return {view,fingerprint:createHash('sha256').update(JSON.stringify([evidence,view.options.map(o=>o.id),view.canEdit])).digest('hex')};
}

export function nativeCodexPermissionParams(mode:CodexPermissionMode) {
  const selected=codexPermissionPreset(mode);
  return {permissions:selected.profile,approvalPolicy:selected.approvalPolicy,approvalsReviewer:'user' as const};
}
export function codexPermissionUpdate(mode:CodexPermissionMode,view:CodexPermissionsView|undefined) {
  if(!view?.canEdit||!view.options.some(o=>o.id===mode))throw Object.assign(Error('当前主机不允许选择此权限模式，请刷新后核对。'),{status:400});
  return nativeCodexPermissionParams(mode);
}
