import {uiText} from './language';
import {useState} from 'react';
import {apiGet,errorText} from './api';
import type {SuperMemoryReceipt} from '../shared/superagent';

const base='/api/orchestration/superagent';
const roles:Record<string,string>={execute:'完成任务',review:'独立核查',consult:'局部咨询',takeover:'接管',synthesis:'整合','branch-a':'分工一','branch-b':'分工二'};
export function SuperMemorySource({enabled,sessionId,disabled,onChange}:{enabled:boolean;sessionId:string;disabled:boolean;onChange:(enabled:boolean,id:string)=>void}){
  const [sources,setSources]=useState<{id:string;title:string}[]|null>(null),[error,setError]=useState('');
  async function load(){try{setSources((await apiGet<{sources:{id:string;title:string}[]}>(base+'/memory/sources')).sources);setError('');}catch(e){setError(errorText(e));}}
  return <details className="super-settings" onToggle={e=>{if(e.currentTarget.open&&sources===null)void load();}}><summary>{uiText('记住要求与参考资料')}</summary>
    <label><input type="checkbox" checked={enabled} disabled={disabled} onChange={e=>onChange(e.target.checked,sessionId)}/>{uiText(' 按角色保留要求、更正和相关依据')}</label>
    {enabled&&<label>{uiText('参考已有会话（可选）')}<select aria-label={uiText('任务参考会话')} value={sessionId} disabled={disabled||sources===null} onChange={e=>onChange(enabled,e.target.value)}><option value="">{uiText('仅使用本任务内容')}</option>{sources?.map(s=><option key={s.id} value={s.id}>{s.title}</option>)}</select></label>}
    <p className="orchestration-muted">{uiText('只读取你选定的会话文字，按需交给参与者。来源是参考，执行仍遵守本次合同；不会自动增加 Agent。')}</p>
    {error&&<p role="alert">{uiText(error)} <button type="button" className="button" onClick={()=>void load()}>{uiText('重新读取列表')}</button></p>}
  </details>;
}
export function SuperMemoryPanel({taskId,receipts}:{taskId:string;receipts:SuperMemoryReceipt[]}){
  const [source,setSource]=useState<{text:string;nextOffset:number|null;ref:string;status?:string}|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  async function read(ref:string,offset?:number){
    setBusy(true);setError('');
    try{const r=await apiGet<{text:string;nextOffset:number|null;status?:string}>(`${base}/tasks/${taskId}/memory?ref=${ref}${offset===undefined?'':`&offset=${offset}`}`);setSource({...r,ref});}
    catch(e){setError(errorText(e).includes('SUPER_MEMORY_SOURCE_INVALIDATED')?'这条原文已修改或不可用，旧引用失效。下一协作步骤会重新读取来源。':errorText(e));setSource(null);}
    finally{setBusy(false);}
  }
  return <details className="super-settings"><summary>{uiText('任务依据 · 按角色读取（')}{receipts.reduce((n,r)=>n+r.selected,0)}{uiText(' 条）')}</summary>
    <p>{uiText('路由只作观察建议，实际分工保持你的选择。记忆不代替测试或验收。')}</p>
    {receipts.length===0&&<p>{uiText('首次执行时建立来源记录。')}</p>}
    {receipts.map(r=><details key={r.key}><summary>{roles[r.role]??r.role} · {r.sourceTitle} · {r.selected}{uiText(' 条')}</summary>
      <p>{r.routing.reason}{uiText(' 本次实际模式：')}{r.routing.actual}。</p><small>{uiText('上下文 ')}{r.contextBytes}{uiText(' 字节 · 本地整理 ')}{r.buildMs}{uiText(' 毫秒')}{!r.sourceComplete?uiText(' · 来源覆盖不完整'):''}{uiText('。字节数不是 token 用量。')}</small>
      {r.omitted>0&&<p className="orchestration-muted">{uiText('另有 ')}{r.omitted}{uiText(' 条候选未选入本角色上下文。')}</p>}
      <ul>{r.sources.map(s=><li key={s.ref}><small>{s.by==='user'?uiText('用户原文'):uiText('助手报告，未核验')} · {s.layer==='constraints'?uiText('要求与更正'):s.layer==='state'?uiText('状态记录'):uiText('参考')}</small><p>{s.text}</p><button className="button" disabled={busy} onClick={()=>void read(s.ref)}>{uiText('查看原文')}</button></li>)}</ul>
    </details>)}
    {error&&<p role="alert">{uiText(error)}</p>}{source&&<section aria-label={uiText('记忆原文')}>{source.status&&['superseded','withdrawn'].includes(source.status)&&<p>{uiText('这条依据已被更正或撤回，仅供查看历史。')}</p>}<pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{source.text}</pre>{source.nextOffset!==null&&<button className="button" disabled={busy} onClick={()=>void read(source.ref,source.nextOffset!)}>{uiText('继续读原文')}</button>}</section>}
  </details>;
}
