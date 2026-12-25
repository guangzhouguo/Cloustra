import {createCodexSettingsHandlers} from './remote/codex.js';
import {createRemoteDispatcher} from './remote/dispatcher.js';
import {bindRemoteHttp} from './remote/http.js';
import {CODEX_CONTRACTS,updateSchema} from '../shared/remote/codex.js';
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { Router } from 'express';
import { z } from 'zod';
import type {CodexAdapter} from './adapters/codex.js';
import type { CodexBridge } from './codex-platform.js';
import type {ServerCatalog} from '../shared/agent-workbench.js';
import {readCodexPermissions,codexPermissionMode,codexPermissionUpdate,allowedPermissionOptions,needsNativePermissionConfirmation} from './codex-permissions.js';
import type { CodexModelOption,CodexSessionSettingsUpdate,CodexSessionSettingsView,CodexSessionSettingsResult } from '../shared/codex-settings.js';
type SettingsCatalog={models:CodexModelOption[];reason?:string};
type SettingsBridge=Pick<CodexBridge,'status'|'request'|'subscribeThread'|'onEvent'>;
const opaque=z.string().min(1).max(4096).regex(/^[^\u0000-\u001f\u007f]+$/u);
const nativeModelSchema=z.object({id:opaque,model:opaque,displayName:opaque,description:z.string(),hidden:z.boolean(),defaultReasoningEffort:opaque,supportedReasoningEfforts:z.array(z.object({reasoningEffort:opaque,description:z.string()}))});
const desktopPreferencesSchema=z.object({'electron-persisted-atom-state':z.object({'enabled-reasoning-efforts':z.array(opaque).max(32).optional()}).passthrough().optional()});
// ChatGPT desktop stores this picker preference separately from model/list.
// Its default enables Ultra but not Max; both are configurable in Model features.
const desktopDefaultEfforts=['low','medium','high','xhigh','ultra','persistent'];
function fail(message:string,status=409):never {throw Object.assign(new Error(message),{status});}
function record(value:unknown):Record<string,unknown> { return value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{}; }
function revision(threadId:string,model:string|null,reasoningEffort:string|null,permissions:string):string {return createHash('sha256').update(JSON.stringify([threadId,model,reasoningEffort,permissions])).digest('hex');}
async function desktopPreferences(codexHome:string):Promise<Set<string>> {
  try {
    const file=join(codexHome,'.codex-global-state.json');
    if((await stat(file)).size>4*1024*1024)fail('Codex 桌面思考强度设置尚未确认，请刷新。',502);
    const state=desktopPreferencesSchema.parse(JSON.parse(await readFile(file,'utf8')));
    const atoms=state['electron-persisted-atom-state'];
    return new Set(atoms?.['enabled-reasoning-efforts']??desktopDefaultEfforts);
  } catch(error) {
    if(record(error).code==='ENOENT')return new Set(desktopDefaultEfforts);
    return fail('Codex 桌面思考强度设置尚未确认，请刷新。',502);
  }
}
function visibleModels(models:CodexModelOption[],enabled:Set<string>):CodexModelOption[] {
  return models.flatMap(model=>{
    // Persistent is a native execution mode, excluded by the desktop picker too.
    const supportedReasoningEfforts=model.supportedReasoningEfforts.filter(option=>option.reasoningEffort!=='persistent'&&enabled.has(option.reasoningEffort));
    if(!supportedReasoningEfforts.length)return [];
    const defaultReasoningEffort=supportedReasoningEfforts.some(option=>option.reasoningEffort===model.defaultReasoningEffort)?model.defaultReasoningEffort:supportedReasoningEfforts[0].reasoningEffort;
    return [{...model,supportedReasoningEfforts,defaultReasoningEffort}];
  });
}
export async function assertSettingsThread(adapter:Pick<CodexAdapter,'read'>,id:string):Promise<void>{
  const {session}=await adapter.read(id,1,{metadataOnly:true});
  if(session.id!==id||session.archived)fail('此会话已归档或不可修改。');
}

export interface CodexSettingsPort {
  list(threadId:string):Promise<CodexSessionSettingsView>;
  update(threadId:string,body:CodexSessionSettingsUpdate):Promise<CodexSessionSettingsResult>;
}
export class CodexSessionSettingsService {
  private readonly bridge:SettingsBridge;
  private readonly codexHome:string;
  private readonly assertThread:(threadId:string)=>Promise<void>;
  private readonly onChange?: (threadId:string)=>void;
  private readonly inferenceCatalog?: (threadId:string)=>Promise<ServerCatalog|null>;
  private readonly unsubscribe:()=>void;
  private readonly reads=new Map<string,Promise<CodexSessionSettingsView>>();
  private readonly writes=new Map<string,Promise<CodexSessionSettingsResult>>();
  private readonly preflights=new Map<string,{changed:boolean}>();
  constructor(options:{bridge:SettingsBridge;codexHome:string;assertThread:(threadId:string)=>Promise<void>;onChange?:(threadId:string)=>void;inferenceCatalog?:(threadId:string)=>Promise<ServerCatalog|null>}) {
    this.bridge=options.bridge;this.codexHome=options.codexHome;this.assertThread=options.assertThread;this.onChange=options.onChange;
    this.inferenceCatalog=options.inferenceCatalog;
    this.unsubscribe=this.bridge.onEvent(event=>{
      const threadId=record(event.params).threadId;
      if(event.method==='butler/connectionClosed'||event.method==='account/updated')this.reads.clear();
      if(this.reads.size&&typeof threadId==='string'&&['thread/closed','thread/deleted','thread/archived','thread/settings/updated'].includes(event.method))this.reads.delete(threadId);
      if(event.method==='thread/settings/updated'&&typeof threadId==='string'){
        const preflight=this.preflights.get(threadId);if(preflight)preflight.changed=true;
        this.onChange?.(threadId);
      }
    });
  }
  close():void {this.unsubscribe();}
  async drain():Promise<void> {await Promise.allSettled([...this.writes.values()]);}
  private async ready(threadId:string):Promise<void> {
    z.string().uuid().parse(threadId);await this.assertThread(threadId);
    const status=await this.bridge.status();if(!status.canSend)fail(status.reason,503);
  }
  private async catalog(threadId:string,managedOnly=false):Promise<SettingsCatalog> {
    let source:ServerCatalog|null|undefined;
    try {source=await this.inferenceCatalog?.(threadId);}
    catch {return {models:[],reason:'当前推理来源的模型目录暂时不可用。'};}
    if(source){
      if(!source.connected||(source.source!=='owner-brain'&&source.source!=='group-pool'))return {models:[],reason:'当前推理来源的模型目录暂时不可用。'};
      if(!source.models.length)return {models:[],reason:source.source==='group-pool'?'共享额度池暂未提供可选模型。':'主机暂未提供可选模型。'};
      // The supplying host owns model/effort availability. Receiver desktop
      // preferences cannot remove valid choices from that different catalog.
      return {models:source.models.map(model=>({id:model.id,model:model.id,displayName:model.name,description:'',defaultReasoningEffort:model.defaultEffort,supportedReasoningEfforts:model.efforts.map(reasoningEffort=>({reasoningEffort,description:''}))}))};
    }
    if(managedOnly)return {models:[],reason:'当前推理来源的模型目录暂时不可用。'};
    return this.modelCatalog();
  }
  async modelCatalog():Promise<SettingsCatalog>{
    const enabled=await desktopPreferences(this.codexHome);
    const models=new Map<string,CodexModelOption>();const cursors=new Set<string>();let cursor:string|undefined;
    for(let page=0;page<100;page++) {
      const response=record(await this.bridge.request('model/list',{includeHidden:false,limit:100,...(cursor?{cursor}:{})}));
      if(!Array.isArray(response.data))fail('Codex 模型列表尚未确认。',502);
      for(const value of response.data) {
        const result=nativeModelSchema.safeParse(value);if(!result.success)fail('Codex 模型列表不完整，请刷新。',502);
        const {hidden,...model}=result.data;
        if(hidden)continue;
        if(new Set(model.supportedReasoningEfforts.map(option=>option.reasoningEffort)).size!==model.supportedReasoningEfforts.length||!model.supportedReasoningEfforts.some(option=>option.reasoningEffort===model.defaultReasoningEffort))fail('Codex 模型推理选项不完整，请刷新。',502);
        if(models.has(model.model)&&JSON.stringify(models.get(model.model))!==JSON.stringify(model))fail('Codex 模型列表存在冲突，请刷新。',502);
        models.set(model.model,model);
      }
      if(response.nextCursor==null)return {models:visibleModels([...models.values()],enabled)};
      if(typeof response.nextCursor!=='string'||!response.nextCursor||cursors.has(response.nextCursor))fail('Codex 模型分页未确认，请刷新。',502);
      cursor=response.nextCursor;cursors.add(cursor);
    }
    return fail('Codex 模型列表过长，请刷新。',502);
  }
  private async read(threadId:string,{models,reason}:SettingsCatalog,freshResume?:unknown):Promise<CodexSessionSettingsView> {
    const thread=record(record(await this.bridge.request('thread/read',{threadId,includeTurns:false})).thread);
    if(thread.id!==threadId)fail('模型设置与原会话不匹配，请刷新。',502);
    for(const field of ['model','reasoningEffort'])if(thread[field]!==null&&thread[field]!==undefined&&(typeof thread[field]!=='string'||!thread[field]))fail('原会话的模型设置尚未确认。',502);
    // thread/read exposes configured settings while loaded and the latest
    // persisted settings otherwise. Global defaults and turn telemetry differ.
    const model=typeof thread.model==='string'?thread.model:null;
    const reasoningEffort=typeof thread.reasoningEffort==='string'?thread.reasoningEffort:null;
    // Analytics source and thread appearance do not identify the desktop's
    // global Chat / Work / Codex product selection. The current bridge has no
    // confirmed read of that setting, so retain an explicit unknown value.
    const gptMode=null;
    const permissions=await readCodexPermissions(this.bridge,threadId,freshResume);
    return {threadId,model,reasoningEffort,gptMode,models,permissions:permissions.view,revision:revision(threadId,model,reasoningEffort,permissions.fingerprint),canEdit:models.length>0,...(!models.length?{reason:reason??'当前账号尚无可选模型。'}:{})};
  }
  private async current(threadId:string):Promise<{view:CodexSessionSettingsView;restore:boolean}> {
    try {
      let freshResume:unknown;
      await this.bridge.subscribeThread(threadId,result=>{freshResume=result;});
      return {view:await this.read(threadId,await this.catalog(threadId),freshResume),restore:false};
    } catch(error) {
      if(!needsNativePermissionConfirmation(error))throw error;
      const thread=record(record(await this.bridge.request('thread/read',{threadId,includeTurns:false})).thread);
      const status=record(thread.status).type;
      // The relay also permits explicit recovery after a mismatched cold resume left the native thread idle.
      if(thread.id!==threadId||status!=='notLoaded'&&status!=='idle'||typeof thread.cwd!=='string'||!thread.cwd)throw error;
      const [options,catalog]=await Promise.all([allowedPermissionOptions(this.bridge,thread.cwd),this.catalog(threadId,true)]);
      const reason='请选择这条原会话的权限以恢复连接。';
      const permissions={mode:null,profileId:null,approvalPolicy:null,options,canEdit:options.length>0,reason:options.length?reason:'主机未允许可选的权限模式。'};
      const model=typeof thread.model==='string'?thread.model:null,effort=typeof thread.reasoningEffort==='string'?thread.reasoningEffort:null;
      const fingerprint=JSON.stringify(['restore',status,thread.cwd,thread.updatedAt,options.map(o=>o.id)]);
      return {restore:true,view:{threadId,model,reasoningEffort:effort,gptMode:null,models:catalog.models,canEdit:false,reason:catalog.reason?reason+' '+catalog.reason:reason,permissions,revision:revision(threadId,model,effort,fingerprint)}};
    }
  }
  async list(threadId:string):Promise<CodexSessionSettingsView> {
    await this.ready(threadId);
    // Share only concurrent reads of the same thread. A save performs its own
    // preflight and readback, and callers joining it need a fresh view.
    const write=this.writes.get(threadId);
    if(write){await write.catch(()=>{});return this.list(threadId);}
    const pending=this.reads.get(threadId);
    if(pending)return pending;
    const work=this.current(threadId).then(result=>result.view);
    this.reads.set(threadId,work);
    try{return await work;}finally{if(this.reads.get(threadId)===work)this.reads.delete(threadId);}
  }
  async update(threadId:string,body:CodexSessionSettingsUpdate):Promise<CodexSessionSettingsResult> {
    const parsed=updateSchema.parse(body);
    if(this.writes.has(threadId))fail('此会话的设置正在保存，请稍后核对。');
    this.reads.delete(threadId);
    const preflight={changed:false};this.preflights.set(threadId,preflight);
    const work=this.apply(threadId,parsed,preflight);this.writes.set(threadId,work);
    try{return await work;}finally{if(this.writes.get(threadId)===work)this.writes.delete(threadId);if(this.preflights.get(threadId)===preflight)this.preflights.delete(threadId);}
  }
  private async apply(threadId:string,body:CodexSessionSettingsUpdate,preflight:{changed:boolean}):Promise<CodexSessionSettingsResult> {
    await this.ready(threadId);
    const {view:before,restore}=await this.current(threadId),models=before.models;
    if(body.revision!==before.revision)fail('原会话的设置已变化，请核对后重新选择。');
    if(restore&&(!body.permissionMode||body.model!==undefined||body.effort!==undefined))fail('请先单独确认原会话的权限。');
    const changingModel=body.model!==undefined||body.effort!==undefined;
    const selected=models.find(model=>model.model===(body.model??before.model));
    if(changingModel&&!selected)fail('该模型当前不可选择，请刷新模型列表。',400);
    const changedModel=changingModel&&selected!.model!==before.model;
    let effort=body.effort;
    if(effort===undefined&&changedModel)effort=selected!.supportedReasoningEfforts.some(option=>option.reasoningEffort===before.reasoningEffort)?before.reasoningEffort!:selected!.defaultReasoningEffort;
    if(effort!==undefined&&!selected?.supportedReasoningEfforts.some(option=>option.reasoningEffort===effort))fail('该模型不支持所选推理程度。',400);
    const permissions:Partial<ReturnType<typeof codexPermissionUpdate>>=body.permissionMode===undefined?{}:codexPermissionUpdate(body.permissionMode,before.permissions);
    // Only an explicit permission selection changes the profile and approval policy.
    // This endpoint affects subsequent turns, without changing the active turn.
    const params={threadId,...(body.model!==undefined?{model:selected!.model}:{}),...(effort!==undefined?{effort}:{}),...permissions};
    await this.assertThread(threadId);
    // The desktop may change settings while the catalog or authorization check
    // is in flight. Do not overwrite a change observed after preflight began.
    if(preflight.changed)fail('原会话的设置已变化，请核对后重新选择。');
    const beforeSend=()=>{
      // request() also awaits host identity checks. Keep guarding until its
      // synchronous transport dispatch, then allow our own update notification.
      if(preflight.changed)throw Object.assign(Error('原会话的设置已变化，请核对后重新选择。'),{status:409,delivery:'not-sent'});
      this.preflights.delete(threadId);
    };
    let acknowledged=false;
    try {
      if(restore){
        // Recover on the thread's selected managed source, with no personal transport fallback.
        const result=record(await this.bridge.request('thread/resume',{threadId,excludeTurns:true,...permissions},{beforeSend,requireManagedRoute:true}));
        acknowledged=record(result.thread).id===threadId&&result.modelProvider==='openai'&&codexPermissionMode(result)===body.permissionMode&&result.approvalPolicy===permissions.approvalPolicy&&result.approvalsReviewer===permissions.approvalsReviewer;
      }else{await this.bridge.request('thread/settings/update',params,{beforeSend});acknowledged=true;}
    }catch(error){if(record(error).delivery==='not-sent')throw error;}
    let settings:CodexSessionSettingsView|undefined;
    try {
      // A catalog outage must not obscure a verified, thread-scoped permission restore.
      settings=await this.read(threadId,{models,reason:restore?undefined:before.reason});
    }catch {/* A lost or mismatched readback cannot confirm this mutation. */}
    this.onChange?.(threadId);
    if(acknowledged&&settings&&settings.model===(changingModel?selected!.model:before.model)&&settings.reasoningEffort===(effort??before.reasoningEffort)&&(body.permissionMode===undefined||settings.permissions?.mode===body.permissionMode))return {threadId,status:'updated',settings};
    return {threadId,status:'unknown',...(settings?{settings}:{}),message:'会话设置结果尚未确认，正在核对原会话，请勿重复提交。'};
  }
}

export function codexSettingsRoutes(settings?:CodexSettingsPort){
 const router=Router(),handlers=createCodexSettingsHandlers(settings);
 bindRemoteHttp(router,createRemoteDispatcher(handlers),(_req,res)=>({accessMode:res.locals.accessMode??'local',csrfToken:'',signal:new AbortController().signal,assertAuthorized(){}}),CODEX_CONTRACTS.filter(contract=>Object.hasOwn(handlers,contract.operation)),'/api/apps/codex/sessions');
 return router;
}
