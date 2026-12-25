import {interfaceLanguage, uiText} from './language';
import {useState} from 'react';
import {apiPost,errorText} from './api';
import type {ChatGptCapabilities,ChatGptJob} from '../shared/chatgpt-collaboration';

export function ChatGptConnection({caps,onChanged}:{caps:ChatGptCapabilities;onChanged:()=>void}){
 const [agentId,setId]=useState(''),[token,setToken]=useState(''),[customLabel,setLabel]=useState<string>(),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const label=customLabel??uiText('ChatGPT 工作区专家');
 const save=async(disconnect=false)=>{setBusy(true);setMessage('');try{await apiPost('/api/orchestration/smart/chatgpt/'+(disconnect?'disconnect':'settings'),disconnect?{}:{agentId,token,label});setToken('');setMessage(disconnect?'已移除自动发起授权。':'已保存授权配置，是否有运行权限以首次真实调用为准。');onChanged();}catch(e){setMessage(errorText(e));}finally{setBusy(false);}};
 return <details className="chatgpt-connection"><summary>{uiText('ChatGPT 连接 · ')}{caps.workspace?uiText('已配置自动发起'):uiText('可手动交接')}</summary>
  <p>{uiText('复制任务到 ChatGPT，完成后带回结果即可。')}</p>
  <p>{uiText('自动发起需连接工作区 Agent；结果仍需带回。请使用工作区令牌，不使用普通 API Key。')}</p>
  {caps.canConfigure?<div className="chatgpt-settings">
   <label>{uiText('专家名称')}<input value={label} maxLength={80} onChange={e=>setLabel(e.target.value)} disabled={busy}/></label>
   <label>{uiText('工作区 Agent ID')}<input autoComplete="off" value={agentId} placeholder="agtch_…" maxLength={186} onChange={e=>setId(e.target.value)} disabled={busy}/></label>
   <label>{uiText('工作区访问令牌')}<input type="password" autoComplete="new-password" value={token} maxLength={8192} onChange={e=>setToken(e.target.value)} disabled={busy}/></label>
   <div className="smart-task-actions"><button type="button" className="button" disabled={busy||!agentId||!token||!label.trim()} onClick={()=>void save()}>{uiText('保存连接')}</button>{caps.workspace&&<button type="button" className="button" disabled={busy} onClick={()=>void save(true)}>{uiText('移除自动发起授权')}</button>}</div>
   <p className="orchestration-muted">{uiText('令牌只保存在这台电脑的私有数据目录，不会回显到手机或写入任务提示词。')}</p>
   <details><summary>{uiText('本机 MCP 工具连接')}</summary><p>{uiText('支持本机 stdio MCP 的客户端可以连接云舱的桥接程序。工具只能凭任务专用交接码读取该任务、回传结果，不能创建任务、验收或写文件。是否支持本机 MCP，取决于你的 ChatGPT 客户端与账户。')}</p><p>{uiText('桥接程序：开发版目录下 ')}<code>dist/server/server/orchestration/chatgpt-mcp-entry.js</code>{uiText('，使用 Node 启动，首个参数为主机端口（默认 4327）。本机工具入口不向手机或公网开放。')}</p>{caps.mcpConfig&&<textarea aria-label={uiText('本机 MCP 连接配置')} readOnly rows={8} value={JSON.stringify(caps.mcpConfig,null,2)}/>}</details>
  </div>:<p>{uiText('自动发起的授权配置请在主机端完成；已配对手机可以创建任务、带回结果、继续、验收和停止。')}</p>}
  {message&&<p role="status">{uiText(message)}</p>}
 </details>;
}

export function ChatGptHandoff({job,disabled,onAction,local}:{job:ChatGptJob;disabled:boolean;onAction:(action:string,extra?:Record<string,unknown>)=>void;local:boolean}){
 const [text,setText]=useState(''),[url,setUrl]=useState(''),[links,setLinks]=useState(''),[message,setMessage]=useState('');
 const waiting=['waiting','dispatching','unknown'].includes(job.status),name=job.mode==='work'?'ChatGPT Work':'ChatGPT';
 const copy=async()=>{try{await navigator.clipboard.writeText(job.prompt);setMessage('已复制任务。到 ChatGPT 粘贴发送即可。');}catch{setMessage('未能自动复制，请展开任务内容后手动复制。');}};
 const submit=()=>{if(url.trim()){try{const u=new URL(url.trim());if(u.protocol!=='https:'||u.hostname!=='chatgpt.com'||u.username||u.password)throw Error();}catch{setMessage('会话链接请使用 https://chatgpt.com/ 下的地址。');return;}}const list=links.split('\n').map(v=>v.trim()).filter(Boolean);if(list.length>5||list.some(v=>{try{return new URL(v).protocol!=='https:';}catch{return true;}})){setMessage('最多填写 5 个 HTTPS 产物链接，每行一个。');return;}if(JSON.stringify({text:text.trim(),sourceUrl:url.trim(),artifacts:list.map((v,i)=>({label:'产物 '+(i+1),url:v}))}).length>7800){setMessage('结果和链接过长，请保留关键结论和必要链接。');return;}setMessage('');onAction('chatgpt_result',{result:{text:text.trim(),...(url.trim()?{sourceUrl:url.trim()}:{}),artifacts:list.map((v,i)=>({label:'产物 '+(i+1),url:v}))}});};
 return <section className="chatgpt-handoff" aria-label={uiText('ChatGPT 协作交接')}>
  <div className="chatgpt-section-title"><div><span className="chatgpt-eyebrow">{uiText('协作专家')}</span><h4>{name}</h4></div><span className="chatgpt-badge">{{prepared:uiText('等待开始'),waiting:uiText('等待结果'),dispatching:uiText('正在发起'),unknown:uiText('投递待核对'),received:uiText('结果已带回'),cancelled:uiText('已停止')}[job.status]}</span></div>
  <p>{job.status==='prepared'?uiText('开始后将生成可复制的任务。'):job.status==='received'?uiText('材料已保存，可以继续核查。'):job.status==='cancelled'?uiText('本机协作已停止，交接码已失效。若 ChatGPT 仍在运行，请到原会话停止。'):uiText('在 ChatGPT 完成后，把结果粘贴到下方。')}</p>
  {job.error&&<p role="status">{uiText(job.error)}</p>}
  {waiting&&<>
   <div className="smart-task-actions"><button type="button" className="button primary" disabled={disabled} onClick={()=>void copy()}>{uiText('复制交接任务')}</button><a className="button" href={job.conversationUrl??'https://chatgpt.com/'} target="_blank" rel="noopener noreferrer">{job.conversationUrl?uiText('打开对应会话'):uiText('打开 ChatGPT')}</a>{job.runId&&<button type="button" className="button" disabled={disabled} onClick={()=>onAction('chatgpt_check')}>{uiText('检查远端进度')}</button>}{local&&job.transport==='workspace'&&job.status==='unknown'&&<button type="button" className="button" disabled={disabled} onClick={()=>onAction('chatgpt_retry')}>{uiText('核对原投递')}</button>}</div>
   <p className="orchestration-muted">{job.mode==='work'?uiText('在 ChatGPT 中切换到 Work 后粘贴任务，可让它研究并生成文件。'):uiText('在 ChatGPT 的聊天模式粘贴任务即可。')}{uiText('复制的内容包含仅限此任务的交接码，请勿公开分享。')}</p>
   <details><summary>{uiText('查看交接内容')}</summary><textarea aria-label={uiText('ChatGPT 交接内容')} readOnly value={job.prompt} rows={7}/></details>
   <div className="chatgpt-return"><label>{uiText('带回结果')}<textarea aria-label={uiText('ChatGPT 返回结果')} value={text} onChange={e=>setText(e.target.value)} maxLength={6000} rows={5} disabled={disabled} placeholder={uiText('粘贴 ChatGPT 的结论、依据和限制。保存后继续由 Codex 核查。')}/></label>
    <details><summary>{uiText('附上会话或产物链接（可选）')}</summary><label>{uiText('ChatGPT 会话链接')}<input aria-label={uiText('ChatGPT 会话链接')} value={url} onChange={e=>setUrl(e.target.value)} maxLength={1500} placeholder="https://chatgpt.com/c/…" disabled={disabled}/></label><label>{uiText('产物链接')}<textarea aria-label={uiText('ChatGPT 产物链接')} value={links} onChange={e=>setLinks(e.target.value)} maxLength={10000} rows={2} placeholder={uiText('每行一个 HTTPS 链接，最多 5 个')} disabled={disabled}/></label></details>
    <button type="button" className="button primary" disabled={disabled||!text.trim()} onClick={submit}>{uiText('保存 ChatGPT 结果')}</button>
   </div>
  </>}
  {job.result&&<details className="chatgpt-return"><summary>{uiText('已带回的材料')}</summary><p className="orchestration-muted">{job.result.origin==='manual'?uiText('手动带回的材料'):uiText('任务工具回传的材料')}{uiText(' · 尚不代表结果正确或已验收')}</p><div className="agent-result-text">{job.result.text}</div>{job.result.sourceUrl&&<a href={job.result.sourceUrl} target="_blank" rel="noopener noreferrer">{uiText('查看来源会话')}</a>}{job.result.artifacts.map((a,i)=><p key={i}><a href={a.url} target="_blank" rel="noopener noreferrer">{a.label}</a></p>)}</details>}
  {message&&<p role="status">{uiText(message)}</p>}
  <details className="agent-technical-details"><summary>{uiText('交接记录')}</summary>
  <div className="chatgpt-footnote"><span>{uiText('ChatGPT token / 费用：未提供')}</span><span>{uiText('交接经过：')}{job.startedAt?Math.max(0,Math.round(((job.finishedAt??Date.now())-job.startedAt)/1000))+uiText(' 秒'):uiText('尚未开始')}{uiText('（含等待）')}</span></div>
  {job.remoteStatus&&<p>{uiText('官方运行状态：')}{job.remoteStatus}{uiText('；接单或运行结束不等于材料已验收。')}</p>}
  <ol>{job.events.map((e,i)=><li key={i}>{new Date(e.at).toLocaleTimeString(interfaceLanguage())} · {e.message}</li>)}</ol></details>
 </section>;
}
