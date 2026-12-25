import {uiText} from './language';
import {RemoteDownload} from './RemoteDownload';
import {useCallback,useEffect,useRef,useState} from 'react';
import {apiGet,apiPost,errorText} from './api';
import {agentRequestId,clearAgentRequest} from './agent-request';
import {teamTerminal,type TeamRun,type TeamPhase,type TeamCall} from '../shared/codex-team';

type Directory={runs:Pick<TeamRun,'id'|'goal'|'phase'|'created'>[];projects:{id:string;name:string}[];dshReady:boolean;shellNotice?:string};
const base='/api/codex-teams';
const stages:Record<TeamPhase,string>={planning:'主 Codex 拆解中',workers:'分工执行中',synthesis:'主 Codex 正在整合',completed:'已交付',attention:'待处理',stopped:'已停止'};
const states:Record<TeamCall['state'],string>={queued:'排队',running:'执行中',done:'已交付',waiting:'等待凭据',failed:'已失败',unknown:'回执待核对',stopped:'已停止'};
function sessionLink(id:string|null){return id&&<a className="button" href={'?home=1&codexServer=1&codexSession='+encodeURIComponent(id)}>{uiText('打开 Codex 会话')}</a>;}
export function CodexTeamWorkspace({active,id,select}:{active:boolean;id:string|null;select:(id:string|null)=>void}){
  const [dir,setDir]=useState<Directory|null>(null),[run,setRun]=useState<TeamRun|null>(null),[goal,setGoal]=useState(''),[project,setProject]=useState('auto');
  const webScope=project==='public-web'||project==='auto';
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[generation,refresh]=useState(0);
  const lock=useRef(false),sequence=useRef(0);
  const [visible,setVisible]=useState(()=>typeof document==='undefined'||!document.hidden);
  useEffect(()=>{
    const changed=()=>setVisible(!document.hidden);
    document.addEventListener('visibilitychange',changed);
    changed();
    return()=>document.removeEventListener('visibilitychange',changed);
  },[]);
  useEffect(()=>{
    if(!active||!visible)return;
    let closed=false,timer:ReturnType<typeof setTimeout>|undefined;const abort=new AbortController();
    const read=async()=>{
      const version=++sequence.current;
      try{
        const result=id?await apiGet<TeamRun>(base+'/'+id,abort.signal):await apiGet<Directory>(base,abort.signal);
        if(closed||version!==sequence.current)return;
        if('phase' in result)setRun(result);else setDir(result);
        if(!lock.current&&(!id||('phase' in result&&!teamTerminal(result.phase))))timer=setTimeout(()=>void read(),id?2500:10000);
      }catch(e){if(!closed)setError(errorText(e)||'分层协作暂时无法同步。');}
    };
    void read();return()=>{closed=true;abort.abort();clearTimeout(timer);};
  },[active,visible,id,generation]);
  useEffect(()=>{setError('');},[id]);
  const send=useCallback(async(path:string,payload:Record<string,unknown>)=>{
    if(lock.current)return;lock.current=true;setBusy(true);setError('');sequence.current++;
    const key='codex-team:'+path;
    try{
      const requestId=await agentRequestId(key,payload);
      const value=await apiPost<TeamRun>(path,{...payload,requestId},30000);
      if(!value?.id)throw Error('未收到任务回执。');
      await clearAgentRequest(key,payload);
      setRun(value);if(path===base){setGoal('');select(value.id);}
    }catch(e){setError(errorText(e));}
    finally{lock.current=false;setBusy(false);refresh(n=>n+1);}
  },[select]);
  const action=(name:string,task?:string)=>{if(id)void send(base+'/'+id+'/actions',{action:name,...task?{task}:{}});};
  const current=run?.id===id?run:null;
  return <section className="super-workspace" aria-label={uiText('Codex 分层协作')}>
    <p>{uiText('主 Codex 拆分需求。困难任务交给独立 Codex 会话，简单任务交给 DSH；所有必要结果返回原主会话核查、整合。DSH 无法完成的步骤可手动改交 Codex。')}</p>
    {error&&<p role="alert">{uiText(error)} <button className="button" onClick={()=>{setError('');refresh(n=>n+1);}}>{uiText('重新读取')}</button></p>}
    {!id?<><form className="orchestration-create" onSubmit={e=>{e.preventDefault();void send(base,{goal:goal.trim(),projectId:webScope?null:project||null,...webScope?{publicResearch:project==='auto'?'auto':true}:{}});}}>
      <label>{uiText('需求')}<textarea required maxLength={6000} value={goal} onChange={e=>setGoal(e.target.value)} placeholder={uiText('描述你希望最终拿到的成果')}/></label>
      <label>{uiText('工作范围')}<select aria-label={uiText('分层协作工作范围')} value={project} onChange={e=>setProject(e.target.value)}>
        <option value="auto">{uiText('自动分工（按需求读取公开网页）')}</option><option value="">{uiText('仅处理提供的需求与材料')}</option><option value="public-web">{uiText('公开网页取数与分析')}</option>{dir?.projects.map(p=><option key={p.id} value={p.id}>{p.name}{uiText(' · Git 副本')}</option>)}</select></label>
      <small>{webScope?uiText('可读取公开明细页，采集样本经主机核对后供后续绘图。'):project?uiText('主会话与困难子任务分别使用同一已提交版本的独立副本；主会话负责检查、集成和测试。DSH 可收到计划列出的源码片段。'):uiText('Codex 使用独立工作目录，DSH 只处理下发的文字材料。')}{uiText(' 最多 8 份分工、2 份同时运行。')}</small>
      {dir?.shellNotice&&<p role="status">{uiText(dir.shellNotice)}</p>}
      {dir&&!dir.dshReady&&<p role="status">{uiText('DSH 凭据尚不可用。可先启动主 Codex，简单步骤将等待，也可逐项改交 Codex。')}</p>}
      <button className="button primary" disabled={busy||!dir||!goal.trim()}>{uiText('交给主 Codex')}</button>
    </form><h3>{uiText('协作任务')}</h3>{dir?.runs.map(r=><button className="agent-center-card" key={r.id} onClick={()=>select(r.id)}><strong>{r.goal}</strong><p>{stages[r.phase]}</p></button>)}</>:
    current?<><h3>{current.goal}</h3><p role="status">{stages[current.phase]}{uiText(' · 困难 ')}{current.workers.filter(w=>w.tier==='hard').length}{uiText(' 份 / 简单 ')}{current.workers.filter(w=>w.tier==='simple').length}{uiText(' 份')}</p>
      {current.revision&&<p>{uiText('项目基线 ')}<code>{current.revision.slice(0,12)}</code></p>}
      {sessionLink(current.lead.sessionId)}
      {(current.phase==='planning'?current.lead.error:current.phase==='synthesis'?current.final.error:'')&&<p role="status">{current.phase==='planning'?current.lead.error:current.final.error}</p>}
      <ol className="team-worker-list">{current.workers.map(w=><li key={w.id}><strong>{w.id} · {w.provider==='codex'?'Codex':'DSH'} · {w.report?.status==='blocked'?uiText('待补充'):states[w.call.state]}</strong><p>{w.goal}</p>
        <small>{uiText('验收 · ')}{w.acceptance}{w.dependsOn.length?uiText(' ｜ 依赖 ')+w.dependsOn.join('、'):''}</small>
        {w.verified&&<p>{uiText('已核实 · ')}{Object.entries(w.verified.counts).map(([k,n])=>k+' '+n+' 条').join('，')}</p>}
        {w.verified?.files.map(f=>{const format=f.endsWith('.svg')?'svg':'csv';return <RemoteDownload key={format} className="button" path={base+'/'+current.id+'/artifacts/'+w.id+'/'+format} download={w.id+'.'+format}>{format==='svg'?uiText('下载曲线图'):uiText('下载明细数据')}</RemoteDownload>;})}
        {w.call.error&&<p>{uiText(w.call.error)}</p>}
        {w.previous&&<small>{uiText('上一尝试 · ')}{w.previous.error||states[w.previous.state]}</small>}
        {w.report&&<details><summary>{uiText('结果与证据')}</summary><p>{w.report.result}</p><p>{w.report.evidence}</p></details>}
        {w.provider==='codex'&&sessionLink(w.call.sessionId)}
        {current.phase==='attention'&&w.provider==='codex'&&w.report?.status==='blocked'&&w.call.sessionId&&<p>{uiText('在此步骤的 Codex 会话中补充答案或数据。收到执行结果后，回到这里点「核对并继续」。')}</p>}
        {current.phase==='attention'&&w.provider==='dsh'&&['waiting','failed'].includes(w.call.state)&&<button className="button" disabled={busy} onClick={()=>action('promote',w.id)}>{uiText('此步交给 Codex')}</button>}
        {current.phase==='attention'&&w.call.state==='failed'&&!(w.report?.status==='blocked'&&w.call.sessionId)&&<button className="button" disabled={busy} onClick={()=>action('retry',w.id)}>{uiText('重试此步')}</button>}
      </li>)}</ol>
      {current.error&&<p role="status">{uiText(current.error)}</p>}
      {current.result&&<section className="agent-detail-result"><h4>{uiText('主 Codex 的交付')}</h4><p className="agent-result-text">{current.result}</p></section>}
      {current.phase==='attention'&&<button className="button" disabled={busy} onClick={()=>action('continue')}>{uiText('核对并继续')}</button>}
      {!teamTerminal(current.phase)&&<button className="button" disabled={busy} onClick={()=>action('stop')}>{uiText('停止协作')}</button>}
    </>:<p>{uiText('正在读取任务…')}</p>}
    {id&&<button className="button" onClick={()=>select(null)}>{uiText('返回协作记录')}</button>}
  </section>;
}
