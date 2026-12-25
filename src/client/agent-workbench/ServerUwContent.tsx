import {uiText} from '../language';
import {ComposerSetting} from '../ComposerSetting';
import {useToolWindowRuntime} from '../tool-window-sources';
import {useToolWindowReady} from '../ToolWindows';
import {useServerPrompts} from './server-prompts';
import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {apiGet,apiPost,errorText} from '../api';
import {UwWindowContent} from '../UwWindowContent';
import type {ToolWindowOwner} from '../tool-window-state';
import {serverSessionDetail,type ServerSession,type ServerCatalog,type ServerPrompt,type ServerAnswer,type ServerCapabilities,type ServerPermissionMode} from '../../shared/agent-workbench';
import {useToolWindowEnvironment} from '../tool-window-environment';
export const effortLabels:Record<string,string>={none:'无',minimal:'最低',low:'低',medium:'中',high:'高',xhigh:'极高',max:'最大',ultra:'Ultra'};
const permissionLabels:Record<ServerPermissionMode,string>={'read-only':'只读',workspace:'工作区访问','full-access':'完全访问'};
type ServerChoice=Pick<ServerSession,'model'|'effort'> & {permissionMode:ServerPermissionMode};
export function ServerSettings({session,catalog,onChange,inline=false,locked=false,onBusyChange}:{
 session:ServerSession;catalog:ServerCatalog|null;onChange:(s:ServerSession)=>void;
 inline?:boolean;locked?:boolean;onBusyChange?:(busy:boolean)=>void;
}){
 const [draft,setDraft]=useState<ServerChoice|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[saved,setSaved]=useState(false);
 useEffect(()=>{setDraft(null);},[session.id,session.model,session.effort,session.permissionMode]);
 const {model,effort,permissionMode='workspace'}=(!inline&&draft)||session;
 const optional=!!catalog?.source&&catalog.catalogState!==undefined;
 const models=catalog?.models??[],chosen=models.find(m=>m.id===model)??(!optional||!model?models.find(m=>m.isDefault)??models[0]:undefined);
 const selectedModel=optional&&model?model:chosen?.id??'',selectedEffort=optional&&model&&effort?effort:chosen?.efforts.includes(effort)?effort:chosen?.defaultEffort??'';
 const current={model:selectedModel,effort:selectedEffort,permissionMode};
 const unavailable=locked||busy||!catalog?.connected||(inline&&catalog.account==='unavailable'),disabled=unavailable||!selectedModel||!selectedEffort;
 const save=async(next:ServerChoice)=>{
  if(unavailable||!next.model||!next.effort)return;
  setBusy(true);onBusyChange?.(true);setError('');setSaved(false);
  try{
   const body={model:next.model,effort:next.effort,...next.permissionMode!==(session.permissionMode??'workspace')?{permissionMode:next.permissionMode}:{}};
   const result=await apiPost<ServerSession>(`/api/codex-server/sessions/${session.id}/settings`,body,65000);
   if(result.id!==session.id)throw Error('会话设置与当前 Server 会话不匹配。');
   onChange(result);setSaved(true);
  }catch(e){setError(errorText(e));}finally{setBusy(false);onBusyChange?.(false);}
 };
 const change=(values:Partial<ServerChoice>)=>{const next={...current,...values};if(inline)void save(next);else setDraft(next);};
 const fields=<><ComposerSetting label={uiText('模型')} icon={inline?'chip':undefined} value={chosen?.name??selectedModel}>
   <select aria-label={inline?uiText('模型'):uiText('Server 会话模型')} value={selectedModel} disabled={unavailable||!models.length} onChange={e=>{
    const next=models.find(m=>m.id===e.target.value);
    if(next)change({model:next.id,effort:next.efforts.includes(selectedEffort)?selectedEffort:next.defaultEffort});
   }}>
    {selectedModel&&!models.some(m=>m.id===selectedModel)&&<option value={selectedModel}>{selectedModel}{uiText('（当前设置）')}</option>}{models.map(m=><option key={m.id} value={m.id}>{m.name}</option>)}
   </select>
  </ComposerSetting>
  <ComposerSetting label={uiText('思考强度')} icon={inline?'gauge':undefined} value={effortLabels[selectedEffort]??selectedEffort}>
   <select aria-label={inline?uiText('思考强度'):uiText('Server 会话思考强度')} value={selectedEffort} disabled={unavailable||!chosen} onChange={e=>change({effort:e.target.value})}>
    {selectedEffort&&!chosen?.efforts.includes(selectedEffort)&&<option value={selectedEffort}>{effortLabels[selectedEffort]??selectedEffort}{uiText('（当前设置）')}</option>}{chosen?.efforts.map(e=><option key={e} value={e}>{effortLabels[e]??e}</option>)}
   </select>
  </ComposerSetting>
  <ComposerSetting label={uiText('权限模式')} icon={inline?'shield':undefined} value={permissionLabels[permissionMode]}>
   <select aria-label={inline?uiText('权限模式'):uiText('Server 会话权限模式')} value={permissionMode} disabled={inline?disabled:unavailable} onChange={e=>change({permissionMode:e.target.value as ServerPermissionMode})}>
    {Object.entries(permissionLabels).map(([value,label])=><option key={value} value={value}>{label}</option>)}
   </select>
  </ComposerSetting></>;
 if(inline)return <><div className="composer-setting-group">{fields}</div>{error&&<span className="composer-settings-feedback" role="alert">{uiText(error)}</span>}</>;
 return <form className="cs-settings" onChange={()=>setSaved(false)} onSubmit={e=>{e.preventDefault();void save(current);}}>
  <label>Agent<input value="GPT · Codex Server" readOnly/></label><p className="cs-muted">{uiText('仅修改「')}{session.title}{uiText('」的设置，任务和文件仍在这条会话所属的设备执行。')}</p>
  {fields}
  <p className="cs-muted">{permissionMode==='full-access'?uiText('允许此会话访问主机文件和网络，执行操作无需审批。'):permissionMode==='read-only'?uiText('默认只读；额外权限需要审批。'):uiText('允许读写会话工作区；额外权限需要审批。')}{uiText(' 保存后对本会话下一回合生效，已有待处理审批保持不变。')}</p>
  <label>{uiText('项目目录')}<input readOnly value={session.cwd}/></label>{error&&<p role="alert">{uiText(error)}</p>}
  <button className="button primary" disabled={disabled}>{busy?uiText('正在保存…'):uiText('保存设置')}</button>
  {saved&&<p role="status">{uiText('已保存，下一回合生效。')}</p>}
 </form>;
}
export function ServerQuestion({prompt,busy,onAnswer,draft,onEdit}:{prompt:ServerPrompt;busy:boolean;onAnswer:(answer:ServerAnswer)=>void;draft?:Record<string,string>;onEdit?:(values:Record<string,string>)=>void}){
 const [local,setLocal]=useState<Record<string,string>>({});
 const answers=draft??local;
 const decisions=prompt.decisions??['decline','accept'];
 const labels={decline:'拒绝',cancel:'取消',accept:prompt.kind==='url'?'完成网页操作':'允许本次'};
 const actions=(values:typeof decisions)=><div className="cs-question-actions">{values.map(d=><button key={d} type="button" className={'button'+(d==='accept'?' primary':'')} disabled={busy} onClick={()=>onAnswer({promptId:prompt.id,decision:d})}>{uiText(labels[d])}</button>)}</div>;
 const set=(id:string,value:string)=>(onEdit??setLocal)({...answers,[id]:value});
 return <section className="cs-question"><h3>{prompt.title}</h3>{prompt.detail&&<pre>{prompt.detail}</pre>}{prompt.kind==='approval'?actions(decisions):prompt.kind==='url'?<><a href={prompt.url} target="_blank" rel="noopener noreferrer">{uiText('打开确认网页')}</a><p>{uiText('完成网页中的操作后，再返回此处确认。')}</p>{actions(decisions)}</>:<form onSubmit={e=>{e.preventDefault();if(!busy)onAnswer({promptId:prompt.id,answers});}}>
  {prompt.questions?.map(q=><label key={q.id}>{q.question}
   {q.options.length>0&&<div className="cs-question-actions">{q.options.map(o=><button className="button" type="button" key={o} disabled={busy} onClick={()=>set(q.id,o)}>{o}</button>)}</div>}
   {q.secret?<input required={q.required!==false} type="password" aria-label={q.question} autoComplete="off" disabled={busy} value={answers[q.id]??''} onChange={e=>set(q.id,e.target.value)}/>:q.type==='boolean'?<select required={q.required!==false} aria-label={q.question} disabled={busy} value={answers[q.id]??''} onChange={e=>set(q.id,e.target.value)}><option value="">{uiText('请选择')}</option><option value="true">{uiText('是')}</option><option value="false">{uiText('否')}</option></select>:q.type==='integer'||q.type==='number'?<input type="number" step={q.type==='integer'?1:'any'} min={q.minimum} max={q.maximum} required={q.required!==false} disabled={busy} aria-label={q.question} value={answers[q.id]??''} onChange={e=>set(q.id,e.target.value)}/>:<textarea required={q.required!==false} minLength={q.minLength} maxLength={q.maxLength} disabled={busy} aria-label={q.question} autoComplete="off" value={answers[q.id]??''} onChange={e=>set(q.id,e.target.value)}/>}
  </label>)}<button className="button primary" disabled={busy}>{uiText('提交回答')}</button>{prompt.decisions&&actions(prompt.decisions.filter(d=>d!=='accept'))}
 </form>}</section>;
}
export function ServerPendingPanel({session,prompts,locked,accept}:{session:ServerSession;prompts:ReturnType<typeof useServerPrompts>;locked:boolean;accept:(session:ServerSession)=>void}){
 const {controller,drafts,busy,error}=prompts;
 return <div className="cs-pending-panel">
  {error&&<p role="alert">{uiText(error)}</p>}
  {!session.pending.length&&<p className="uw-panel-welcome">{uiText('当前没有待处理的问题或审批。')}</p>}
  {session.pending.map(prompt=><ServerQuestion key={prompt.id} prompt={prompt} busy={locked||busy}
    draft={drafts[prompt.id]} onEdit={values=>controller.edit(prompt.id,values)}
    onAnswer={input=>{if(!locked)void controller.answer(session,input,accept);}}/>)}
 </div>;
}
export function ServerCapabilityView({sessionId}:{sessionId:string}){
 const [value,setValue]=useState<ServerCapabilities|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const load=async()=>{if(busy)return;setBusy(true);setError('');try{setValue(await apiGet<ServerCapabilities>(`/api/codex-server/sessions/${sessionId}/capabilities`));}catch(e){setError(errorText(e));}finally{setBusy(false);}};
 const names={skills:'技能目录',mcp:'MCP 工具目录',plugins:'插件目录'},states={available:'可读取',partial:'部分可读',unavailable:'当前不可用'};
 return <section><button type="button" className="button" disabled={busy} onClick={()=>void load()}>{busy?uiText('正在读取能力…'):uiText('查看当前工具与技能')}</button>{error&&<p role="alert">{uiText(error)}</p>}{value&&Object.entries(value).map(([key,entry])=><details key={key}><summary>{names[key as keyof typeof names]} · {uiText(states[entry.state])}</summary><p>{entry.note}</p><ul>{entry.names.map(name=><li key={name}>{name}</li>)}</ul></details>)}</section>;
}
export function ServerUwContent(props:{owner:ToolWindowOwner;requestedTab?:'chat'|'gpt'|'supervision';settingsOnly?:boolean;onRequestClose:()=>void;onRegisterClose?:(handler:()=>void)=>void}){
 const {document,appWindow}=useToolWindowEnvironment(),id=props.owner.threadId;
 const runtime=useToolWindowRuntime(props.owner),ready=useToolWindowReady();
 // A detached UW has its own foreground lifecycle. A pinned UW also has to
 // take over reads as soon as the main workspace switches away.
 const shared=document===appWindow.document&&runtime?.server?.session.id===id?runtime.server:undefined;
 const [local,setLocal]=useState<ServerSession|null>(null),[localCatalog,setCatalog]=useState<ServerCatalog|null>(null),[error,setError]=useState('');
 const [localBusy,setSettingsBusy]=useState(false);
 const [loading,setCatalogLoading]=useState(false),[loadError,setCatalogError]=useState(''),[catalogRevision,setCatalogRevision]=useState(0);
 const generation=useRef(0);
 // Keep pending drafts mounted while the pinned window obtains its own
 // first fresh snapshot. The retained snapshot cannot authorize an answer.
 const retained=useRef<ServerSession|null>(null);
 const fresh=shared?.session??(local?.id===id?local:null);
 useLayoutEffect(()=>{if(fresh)retained.current=fresh;},[fresh]);
 const session=fresh??(retained.current?.id===id?retained.current:null);
 const prompts=useServerPrompts(id,session),{controller,busy,drafts}=prompts;
 const catalog=shared?shared.catalog:localCatalog,catalogLoading=shared?.catalogLoading??loading,catalogError=shared?.catalogError??loadError;
 const settingsBusy=shared?.settingsBusy||localBusy;
 const locked=!fresh||!!session?.archived||!ready||!!runtime?.unavailable||!!runtime?.archived||!!shared?.locked||(!shared&&!!error)||settingsBusy;
 const onSettingsBusy=shared?.onSettingsBusy??setSettingsBusy;
 const refreshCatalog=shared?.refreshCatalog??(()=>setCatalogRevision(n=>n+1));
 // A collaboration session may use a different model supply from the last
 // connection made by another workspace. Keep its catalog scoped to its ID.
 useEffect(()=>{
  if(!props.settingsOnly||shared){setCatalog(null);return;}
  let stopped=false;const c=new AbortController();setCatalogLoading(true);setCatalogError('');setCatalog(null);
  void apiPost<ServerCatalog>('/api/codex-server/connect',{sessionId:id},65000,c.signal).then(value=>{if(!stopped){setCatalog(value);setCatalogError(value.error);}}).catch(e=>{if(!stopped)setCatalogError(errorText(e));}).finally(()=>{if(!stopped)setCatalogLoading(false);});
  return()=>{stopped=true;c.abort();};
 },[id,catalogRevision,!!shared,props.settingsOnly]);
 useEffect(()=>{
  if(shared){setLocal(null);setError('');return;}
  let stopped=false;const c=new AbortController();let timer:ReturnType<typeof setTimeout>;
  const poll=async()=>{
   const version=generation.current,request=controller.generation();
   const current=()=>!stopped&&version===generation.current&&request===controller.generation();
   try{
    const s=await apiGet<ServerSession>(`/api/codex-server/sessions/${id}`,c.signal);
    if(s.id!==id)throw Error('读取结果与当前 Server 会话不匹配。');
    if(current()){setLocal(s);setError('');}
   }catch(e){if(current())setError(errorText(e));}
   finally{if(!stopped)timer=setTimeout(()=>void poll(),1500);}
  };
  void poll();return()=>{stopped=true;c.abort();clearTimeout(timer);};
 },[id,document,controller,!!shared]);
 const accept=shared?.accept??((s:ServerSession)=>{generation.current++;setLocal(s);});
 const closeState={busy:busy||settingsBusy,dirty:Object.values(drafts).some(answers=>Object.values(answers).some(Boolean)),discard:controller.discard};
 return session?<UwWindowContent {...props} server={{detail:serverSessionDetail(session),pendingCount:session.pending.length,closeState,
  settings:<>{catalogError&&<p role="alert">{uiText(catalogError)}</p>}<button type="button" className="button" disabled={catalogLoading} onClick={refreshCatalog}>{catalogLoading?uiText('正在读取会话模型…'):uiText('刷新可用模型')}</button>
   <ServerSettings key={'settings:'+session.id} locked={locked||busy} onBusyChange={onSettingsBusy} session={session} catalog={catalog} onChange={accept}/>
   <ServerCapabilityView key={'capabilities:'+session.id} sessionId={session.id}/></>,
  supervision:<>{!shared&&error&&<p role="alert">{uiText(error)}</p>}<ServerPendingPanel session={session} prompts={prompts} locked={locked} accept={accept}/></>
 }}/> :<p className="loading-note" role="status">{error||uiText('正在读取 Server 会话…')}</p>;
}
