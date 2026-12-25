import {interfaceLanguage, uiText} from './language';
import type {AgentTaskPresentation} from './agent-task-presentation';
import {smartTaskSummary,agentTaskLabels,agentTaskTitle,leadStage} from '../shared/agent-task-center';
import {ChatGptConnection,ChatGptHandoff} from './ChatGptCollaboration';
import type {ChatGptChoice} from '../shared/chatgpt-collaboration';
import {useEffect,useRef,useState} from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {apiGet,apiPost,ApiResponseError,errorText,getAccessMode} from './api';
import {computerStorageKey} from './computer-scope';
import {chooseSmartRoute,type SmartCapabilities,type SmartMode,type SmartTask} from '../shared/smart-task';
import {DshLeadPanel,dshStatus} from './DshLeadPanel';

const base='/api/orchestration/smart';
type Intent={path:string;body:Record<string,unknown>&{requestId:string}};
const key=()=>computerStorageKey('butler:smart-task:pending');
function saved():Intent|null{try{const v=JSON.parse(localStorage.getItem(key())||'null');return v&&typeof v.path==='string'&&/^\/api\/orchestration\/smart\/tasks(?:\/[a-f0-9-]{36}\/actions)?$/.test(v.path)&&typeof v.body?.requestId==='string'&&/^[a-f0-9-]{36}$/.test(v.body.requestId)?v:null;}catch{return null;}}
const statusNames={waiting:'等待 ChatGPT 结果',ready:'等待执行',running:'正在处理',completed:'已完成，等待验收',failed:'未完成，可转交 Codex',unknown:'结果未知，已停止自动推进',cancelled:'已停止',handoff:'已转交 Codex'};
function status(task:SmartTask){return agentTaskLabels[smartTaskSummary(task).state];}
function Text({value}:{value:string}){return <div className="orchestration-prose"><Markdown remarkPlugins={[remarkGfm]} skipHtml components={{img:({alt})=><span>{uiText('[图片：')}{alt}]</span>,a:({href,children})=>href&&/^https?:\/\//i.test(href)?<a href={href} target="_blank" rel="noopener noreferrer">{children}</a>:<span>{children}</span>}}>{value}</Markdown></div>;}

export function SmartTaskWorkspace({active,onOpenCodex,presentation,taskId,refreshKey,readOnly=false,managed=false,onCreated,onChanged,initialObjective=''}:{active:boolean;initialObjective?:string;onOpenCodex:(id:string)=>void}&AgentTaskPresentation){
  const [collaboration,setCollaboration]=useState<ChatGptChoice|null>(null);
  const [caps,setCaps]=useState<SmartCapabilities|null>(null),[objective,setObjective]=useState(initialObjective),[mode,setMode]=useState<SmartMode>('auto');
  const [tasks,setTasks]=useState<SmartTask[]>([]),[task,setTask]=useState<SmartTask|null>(null),[reason,setReason]=useState('');
  const [error,setError]=useState(''),[busy,setBusy]=useState(false),[intent,setIntent]=useState<Intent|null>(saved);
  const [online,setOnline]=useState(navigator.onLine!==false),[reload,setReload]=useState(0);
  const locked=useRef(false),mounted=useRef(true),selection=useRef<string|null>(taskId??null),generation=useRef(0);
  useEffect(()=>{if(taskId){selection.current=taskId;generation.current++;setTask(null);setReason('');}},[taskId]);
  const choose=(t:SmartTask)=>{selection.current=t.id;generation.current++;setTask(t);setReason('');try{localStorage.setItem(computerStorageKey('butler:smart-task:selected'),t.id);}catch{}};
  const pending=(v:Intent|null)=>{setIntent(v);try{if(v)localStorage.setItem(key(),JSON.stringify(v));else localStorage.removeItem(key());}catch{}};
  useEffect(()=>{mounted.current=true;const change=()=>setOnline(navigator.onLine!==false);window.addEventListener('online',change);window.addEventListener('offline',change);return()=>{mounted.current=false;window.removeEventListener('online',change);window.removeEventListener('offline',change);};},[]);
  useEffect(()=>{
    if(!active||!online)return;let disposed=false,timer:ReturnType<typeof setTimeout>|undefined;const controller=new AbortController();
    const read=async()=>{
      if(document.hidden){timer=setTimeout(read,15000);return;}
      const before=generation.current;let interval=15000;
      try{const [c,list]=await Promise.all([apiGet<SmartCapabilities>(base+'/capabilities',controller.signal),taskId?apiGet<SmartTask>(base+'/tasks/'+encodeURIComponent(taskId),controller.signal).then(task=>({tasks:[task]})):presentation==='create'?Promise.resolve({tasks:[] as SmartTask[]}):apiGet<{tasks:SmartTask[]}>(base+'/tasks',controller.signal)]);
        if(disposed)return;setCaps(c);setTasks(list.tasks);setError('');if(list.tasks.some(t=>t.codex?.run.control.active||t.status==='running'))interval=5000;
        if(before===generation.current){let id=selection.current;if(!id)try{id=localStorage.getItem(computerStorageKey('butler:smart-task:selected'));}catch{}
          const next=list.tasks.find(t=>t.id===id)??(!selection.current?list.tasks[0]:undefined);if(next){selection.current=next.id;setTask(next);}}
      }catch(e){if(!disposed)setError(errorText(e));}
      if(!disposed&&!presentation)timer=setTimeout(read,interval);
    };void read();return()=>{disposed=true;controller.abort();clearTimeout(timer);};
  },[active,online,reload,taskId,presentation,refreshKey]);
  const send=async(op:Intent)=>{
    if(locked.current||!active||!online||readOnly||managed&&!['reconcile','revalidate'].includes(String(op.body.action)))return;locked.current=true;setBusy(true);setError('');pending(op);generation.current++;
    const before=generation.current;
    try{const next=await apiPost<SmartTask>(op.path,op.body,15000);if(!next?.id||!/^[a-f0-9-]{36}$/.test(next.id))throw Error('操作结果尚未确认。');
      pending(null);if(!mounted.current)return;setTasks(list=>[next,...list.filter(t=>t.id!==next.id)]);
      if(before===generation.current){choose(next);if(op.path===base+'/tasks')setObjective(current=>current.trim()===op.body.objective?'':current);}
      onChanged?.();if(op.path===base+'/tasks'||taskId&&taskId!==next.id)onCreated?.(next.id);
      setReload(v=>v+1);
    }catch(e){if(e instanceof ApiResponseError&&e.status>=400&&e.status<500&&e.status!==408)pending(null);if(mounted.current)setError(errorText(e));}
    finally{locked.current=false;if(mounted.current)setBusy(false);}
  };
  const action=(action:string,extra:Record<string,unknown>={})=>{if(task&&!intent)void send({path:base+'/tasks/'+task.id+'/actions',body:{requestId:crypto.randomUUID(),action,...extra}});};
  const route=chooseSmartRoute(objective,mode),disabled=busy||!!intent||!online||!caps||readOnly;
  const run=task?.codex?.run,report=task?.leader?task.answer:task?.codex?run?.finalReport:task?.answer;
  const canStart=!managed&&task&&(task.leader?task.leader.canStart:run?run.control.canResume:task.status==='ready');
  const canCancel=!managed&&task&&(task.leader?task.leader.canCancel:run?run.control.canCancel:['ready','running','unknown'].includes(task.status));
  const canAccept=!managed&&task&&(task.leader?task.leader.status==='completed'&&!task.leader.active:run?run.control.canAccept:task.status==='completed');
  const digest=task?.leader?task.resultDigest:task?.codex?task.codex.reportDigest:task?.resultDigest;
  const acceptance=task?.leader?task.acceptance:task?.codex?run?.acceptance:task?.acceptance;
  const dsh=caps?.mainAgent==='dsh-deepseek';
  return <section className={`smart-task-workspace ${presentation?'agent-focused':''}`} aria-label={uiText('智能文字任务')}>
    <form hidden={presentation==='detail'} className="orchestration-create" onSubmit={e=>{e.preventDefault();if(objective.trim()&&!disabled)void send({path:base+'/tasks',body:{requestId:crypto.randomUUID(),objective:objective.trim(),mode,...(collaboration?{collaboration}:{})}});}}>
      <label htmlFor="smart-objective">{uiText('你想完成什么？')}</label><textarea id="smart-objective" aria-label={uiText('智能任务目标')} value={objective} onChange={e=>setObjective(e.target.value)} maxLength={12000} rows={4} disabled={busy||!!intent} placeholder={uiText('例如：把下面的会议记录整理成三条待办。请直接贴入需要处理的文字。')}/>
      {dsh&&<p className="dsh-lead-role"><strong>{uiText('DeepSeek 是你的主 Agent')}</strong><span>{uiText('简单任务直接完成，需要时请专家协作')}</span></p>}
      <details className="agent-advanced" open={!presentation}><summary>{uiText('协作方式 · ')}{mode==='auto'?uiText('管家自动安排'):mode==='deepseek'?uiText('仅 DeepSeek'):uiText('请 Codex 参与')}</summary><div className="smart-mode-options" role="group" aria-label={uiText('选择处理方式')}>{(dsh?[['auto','交给管家决定','DeepSeek 自行处理或请 Codex 协助'],['deepseek','仅 DeepSeek','主 Agent 直接处理文字'],['codex','请 Codex 参与','DeepSeek 分派并汇总专家结果']]:[['auto','自动选择','简单文字用 DeepSeek，复杂分析用 Codex'],['deepseek','DeepSeek','独立处理文字，调用一次'],['codex','Codex','分析、推理与复杂任务']]).map(([id,title,description])=><button key={id} type="button" aria-pressed={mode===id} disabled={disabled} onClick={()=>{setMode(id as SmartMode);if(id!=='codex')setCollaboration(null);}}><strong>{uiText(title)}</strong><span>{uiText(description)}</span></button>)}</div>
      {caps?.chatgpt&&<div className="chatgpt-composer"><label className="chatgpt-toggle"><input type="checkbox" checked={!!collaboration} disabled={disabled} onChange={e=>{setCollaboration(e.target.checked?{mode:'chat',transport:'handoff'}:null);if(e.target.checked)setMode('codex');}}/><span><strong>{uiText('请 ChatGPT 一起完成')}</strong><small>{uiText('先分析或研究，再由 Codex 核查，DeepSeek 汇总')}</small></span></label>
       {collaboration&&<><div className="chatgpt-mode-options" role="group" aria-label={uiText('ChatGPT 专家类型')}>{([['chat','聊天分析','澄清需求、比较方案'],['work','Work 工作','研究资料、整理交付物']] as const).map(([id,title,description])=><button key={id} type="button" aria-pressed={collaboration.mode===id} disabled={disabled} onClick={()=>setCollaboration({...collaboration,mode:id})}><strong>{uiText(title)}</strong><span>{uiText(description)}</span></button>)}</div>
        <label>{uiText('交接方式')}<select aria-label={uiText('ChatGPT 交接方式')} value={collaboration.transport} disabled={disabled} onChange={e=>setCollaboration({...collaboration,transport:e.target.value as ChatGptChoice['transport']})}><option value="handoff">{uiText('复制到 ChatGPT，再带回结果')}</option><option value="workspace" disabled={!caps.chatgpt.workspace}>{uiText('工作区 Agent 自动发起')}{!caps.chatgpt.workspace?uiText('（尚未配置）'):''}</option></select></label>
        <p className="orchestration-muted">{uiText('由 Codex 核查返回内容。目标限 6000 字符。')}</p></>}
      </div>}
      </details><p className="smart-route-hint">{dsh?uiText('开始后由 DeepSeek 判断并处理，最多两次主 Agent 决策。'):objective.trim()?<>{uiText('将交给 ')}<strong>{route.provider==='deepseek'?'DeepSeek':'Codex'}</strong>：{route.reason}</>:uiText('自动选择在本机完成，不额外调用模型。')}</p>
      <p className="orchestration-muted">{uiText('本入口处理你提供的文字，不读取本机文件或操作网页。需要改代码请切换“代码任务”。')}</p>
      <div className="agent-composer-footer"><span>{uiText('创建后再开始执行')}</span><button className="button primary" disabled={disabled||!objective.trim()||!!collaboration&&(objective.length>6000||!caps?.codex)||!!caps&&!caps[dsh?'deepseek':route.provider]}>{uiText('创建任务')}</button></div>
      {caps&&!caps[dsh?'deepseek':route.provider]&&<p role="status">{dsh||route.provider==='deepseek'?uiText('DeepSeek 尚未配置。'):uiText('Codex 执行器尚未就绪。')}</p>}
    </form>
    {caps?.chatgpt&&presentation!=='detail'&&<ChatGptConnection caps={caps.chatgpt} onChanged={()=>setReload(v=>v+1)}/>}
    {!online&&<p role="status">{uiText('当前离线，操作不会自动重发。')}</p>}{error&&<p role="alert" className="orchestration-error">{uiText(error)}</p>}
    {intent&&<div className="orchestration-pending"><p>{busy?uiText('正在提交操作，请等待回执。'):uiText('原操作结果待确认。不会自动重发；重试只核对同一个请求。')}</p>{!busy&&<button className="button" disabled={busy||!online} onClick={()=>void send(intent)}>{uiText('核对上次操作')}</button>}</div>}
    <div className="orchestration-layout">
      <aside hidden={!!presentation} className="orchestration-runs" aria-label={uiText('智能任务记录')}><h3>{uiText('最近任务')}</h3>{!tasks.length?<p>{uiText('还没有智能任务。')}</p>:<ul>{tasks.map(t=><li key={t.id}><button type="button" className={task?.id===t.id?'selected':''} onClick={()=>choose(t)}><strong>{t.objective}</strong><span>{t.collaboration?'ChatGPT + Codex':t.mainAgent?uiText('DeepSeek 主导'):t.codexRunId?'Codex':t.route.provider==='deepseek'?'DeepSeek':'Codex'} · {status(t)}</span></button></li>)}</ul>}</aside>
      <div hidden={presentation==='create'} className="orchestration-detail" aria-label={uiText('智能任务详情')}>{task?<>
        <h3>{presentation?agentTaskTitle(task.objective):task.objective.length>160?task.objective.slice(0,160)+'…':task.objective}</h3><p className="orchestration-state">{status(task)}</p>{presentation&&!report&&<p className="agent-center-progress">{leadStage(task.leader,status(task))}{task.leader?.message&&['blocked','unknown','paused'].includes(task.leader.status)&&<> · {task.leader.message}</>}</p>}{report&&<section className="agent-detail-result" aria-label={uiText('智能任务结果')}><h4>{uiText('结果')}</h4><Text value={report}/></section>}{task.leader?<DshLeadPanel lead={task.leader} compact={!!presentation}/>:<p>{task.route.reason}</p>}
        {task.chatgpt&&<ChatGptHandoff key={task.id} job={task.chatgpt} disabled={disabled} local={!!caps?.chatgpt?.canConfigure} onAction={action}/>}
        {canStart&&<button className="button primary" disabled={disabled} onClick={()=>action('start')}>{task.chatgpt?.status==='received'?uiText('继续由 Codex 核查'):uiText('开始执行')}</button>}
        <button className="button" disabled={busy||!online} onClick={()=>setReload(v=>v+1)}>{uiText('刷新任务')}</button>
        {task.leader&&['unknown','paused'].includes(task.leader.status)&&<button className="button" disabled={disabled||task.leader.active} onClick={()=>action('reconcile')}>{uiText('核对主 Agent 回执')}</button>}
        {getAccessMode()==='local'&&task.leader?.canRevalidate&&<div><button className="button" disabled={disabled||task.leader.active} onClick={()=>action('revalidate')}>{uiText('重新校验已保存回执')}</button><p>{uiText('只重新解析已有回执，不调用模型；恢复出的后续执行仍需明确开始。')}</p></div>}
        {task.codexRunId&&<button className="button" onClick={()=>onOpenCodex(task.codexRunId!)}>{uiText('查看 Codex 执行详情')}</button>}
        {presentation&&<details><summary>{uiText('完整任务目标')}</summary><p className="agent-result-text">{task.objective}</p></details>}{task.status==='unknown'&&!task.collaboration&&<p role="status">{uiText('请求可能已到达 DeepSeek，但没有可靠结果。不自动重试或升级，避免重复调用；可核对回执或停止并保留记录。')}</p>}
        {task.errorCode&&!task.codexRunId&&<p className="orchestration-error">{task.errorCode==='SMART_CREDENTIAL_UNAVAILABLE'?uiText('DeepSeek 凭证不可用，请在云舱设置中核对。'):task.status==='failed'?uiText('本次没有取得完整答案。可说明原因后转交 Codex。'):task.errorCode}</p>}

        {(canAccept||canCancel||!managed&&!task.codexRunId&&['failed','completed'].includes(task.status))&&<><label>{uiText('你的意见')}<textarea aria-label={uiText('智能任务操作意见')} rows={2} value={reason} onChange={e=>setReason(e.target.value)} maxLength={2000} placeholder={uiText('说明已核对的内容，或需要修改的地方。')} disabled={disabled}/></label><div className="smart-task-actions agent-primary-actions">
          {canAccept&&digest&&acceptance?.decision!=='accept'&&<><button className="button primary" disabled={disabled||!reason.trim()} onClick={()=>action('acceptance',{reason:reason.trim(),decision:'accept',expectedRevision:acceptance?.revision??0,digest})}>{uiText('验收通过')}</button><button className="button" disabled={disabled||!reason.trim()} onClick={()=>action('acceptance',{reason:reason.trim(),decision:'request_changes',expectedRevision:acceptance?.revision??0,digest})}>{uiText('记录修改意见')}</button></>}
          {canCancel&&<button className="button" disabled={disabled||!reason.trim()} onClick={()=>action('cancel',{reason:reason.trim()})}>{uiText('停止任务')}</button>}
          {!managed&&!task.mainAgent&&!task.codexRunId&&['failed','completed'].includes(task.status)&&<button className="button" disabled={disabled||!reason.trim()||!caps?.codex} onClick={()=>action('handoff',{reason:reason.trim()})}>{uiText('转交 Codex 继续')}</button>}
        </div><p className="orchestration-muted">{task.leader?uiText('停止会通知主 Agent 与所属专家，并保留所有记录。'):uiText('转交只准备任务，再点“开始执行”才调用 Codex。停止保留记录，远端停止状态可能无法确认。')}</p></>}
        {presentation&&canAccept&&!reason&&<button className="button" disabled={disabled} onClick={()=>setReason('已核对本次结果，符合任务目标。')}>{uiText('填入“已核对结果”')}</button>}{acceptance&&<p role="status">{acceptance.decision==='accept'?uiText('已验收'):uiText('已记录修改意见')}：{acceptance.reason}</p>}
        {!task.leader&&<div className="agent-cost-summary" aria-label={uiText('智能任务用量')}><div><span>{uiText('DeepSeek 已记录用量')}</span><strong>{task.usage?task.usage.totalTokens.toLocaleString(interfaceLanguage())+' token':task.startedAt?uiText('待确认'):uiText('尚未调用')}</strong></div><div><span>{uiText('DeepSeek 处理耗时')}</span><strong>{task.startedAt?Math.max(0,Math.round(((task.finishedAt??Date.now())-task.startedAt)/1000))+uiText(' 秒'):'—'}</strong></div><div><span>{uiText('估算费用')}</span><strong>{uiText('暂无法估算')}</strong></div></div>}
        {task.codexRunId&&<p className="orchestration-muted">{uiText('Codex 用量在执行详情中查看；以上没有将两种模型的用量混为完整总成本。')}</p>}
        {!task.leader&&<details className="agent-technical-details"><summary>{uiText('选择原因与运行记录')}</summary><p>{uiText('本地规则 v1 · 路由模型调用 0 次 · DeepSeek 每任务最多一次请求、输出上限 4096 token；这不是实际费用硬上限。')}</p>{task.usage&&<p>{uiText('输入 ')}{task.usage.inputTokens}{uiText('（其中缓存 ')}{task.usage.cachedInputTokens??uiText('未知')}{uiText('）· 输出 ')}{task.usage.outputTokens}{uiText('。缓存属于输入，不重复相加。')}</p>}<ol>{task.events.map((e,i)=><li key={i}>{new Date(e.at).toLocaleTimeString(interfaceLanguage())} · {e.message}</li>)}</ol></details>}
      </>:<p>{uiText('选择一个任务，查看进度和结果。')}</p>}</div>
    </div>
  </section>;
}
