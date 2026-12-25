import {uiText,interfaceLanguage} from './language';
import {useEffect,useRef,useState} from 'react';
import {apiGet,errorText} from './api';
import {readWorkspaceDirectory} from './app-workspace-client';
import type {AppWorkspaceDirectory} from '../shared/agent-workspace';
import {approvePersonalCredential,controlCatalog,controlRequest,credentialMutate,enrollCredentialTerminal,provisionCredential,unlockCredentialTerminal} from './credential-control-api';
import {credentialMetadata,type CredentialMetadata,type CredentialSummary} from '../shared/credential-vault';
import type {ControlAction,ControlCatalog,ControlRequest,DelegationRequest} from '../shared/credential-control';
const statusNames={pending:'等待批准',trusted:'已信任',revoked:'已撤销',approved:'已授权',denied:'已拒绝',expired:'已到期'};
const labels:Record<string,string>={
 'personal-link':'关联个人密码串','personal-unlink':'撤销密码串关联',claim:'绑定主机','approve-device':'批准终端','revoke-device':'撤销终端',enroll:'登记终端',request:'申请使用',execute:'执行操作',decide:'审批',revoke:'撤销授权',agent:'修改代用权限',
 'provision-save':'保存主机凭据',remove:'删除主机凭据',pause:'暂停代用',resume:'恢复代用',success:'成功',pending:'待审批',denied:'已拒绝',deny:'已拒绝',once:'仅本次',session:'限时授权',started:'已开始',failed:'失败',uncertain:'未确认'
};
export function CredentialControlPanel({onChanged,records,personalIds=[],history=false}:{onChanged:()=>Promise<void>;records:CredentialSummary[];personalIds?:string[];history?:boolean}){
 const [state,setState]=useState<ControlCatalog|null>(null),[directory,setDirectory]=useState<AppWorkspaceDirectory|null>(null),[error,setError]=useState(''),[notice,setNotice]=useState(''),[pending,setPending]=useState(false),[name,setName]=useState(''),[role,setRole]=useState<'manager'|'executor'>('manager'),[passphrase,setPassphrase]=useState(''),[confirmed,setConfirmed]=useState(false),[editing,setEditing]=useState(false),[editId,setEditId]=useState<string|undefined>(),[kind,setKind]=useState<'api'|'ssh'>('api'),[label,setLabel]=useState(''),[purpose,setPurpose]=useState(''),[secret,setSecret]=useState(''),[provider,setProvider]=useState<'github'|'deepseek'>('github'),[resource,setResource]=useState(''),[host,setHost]=useState(''),[port,setPort]=useState(22),[account,setAccount]=useState(''),[projects,setProjects]=useState<string[]>([]),[agentEnabled,setAgentEnabled]=useState(false),[credentialId,setCredentialId]=useState(''),[projectId,setProjectId]=useState(''),[sessionId,setSessionId]=useState(''),[command,setCommand]=useState(''),[result,setResult]=useState('');
 const epoch=useRef(0);
 useEffect(()=>{
  const clear=()=>{epoch.current++;setPassphrase('');setSecret('');document.querySelectorAll<HTMLInputElement>('input[data-vault-approval]').forEach(i=>{i.value='';});};
  document.addEventListener('visibilitychange',clear);
  return()=>{epoch.current++;document.removeEventListener('visibilitychange',clear);};
 },[]);
 const alive=useRef(true),busy=useRef(false),readId=useRef(0);
 const refresh=async()=>{
  const id=++readId.current;
  try{
   const catalog=await controlCatalog();
   if(alive.current&&id===readId.current){setState(catalog);setError('');}
  }catch(e){
   if(alive.current&&id===readId.current){setState(null);setError(errorText(e));setNotice('');setSecret('');setPassphrase('');setResult('');setEditing(false);}
  }
 };
 const trusted=state?.device?.status==='trusted',manager=trusted&&state?.device?.role==='manager';
 useEffect(()=>{
  alive.current=true;void refresh();
  return()=>{alive.current=false;readId.current++;};
 },[]);
 useEffect(()=>{
  if(history||!state)return;
  const timer=setInterval(()=>{if(document.visibilityState==='visible'&&!busy.current)void refresh();},10000);
  return()=>clearInterval(timer);
 },[history,!!state]);
 useEffect(()=>{
  if(!trusted||history){setDirectory(null);setPassphrase('');setSecret('');setResult('');setEditing(false);return;}
  let live=true;
  void readWorkspaceDirectory(path=>apiGet(path)).then(v=>{if(live)setDirectory(v);}).catch(()=>{if(live)setError('项目列表暂时无法读取，请重新打开授权与设备。');});
  return()=>{live=false;};
 },[trusted,history,state?.device?.id]);
 const run=async(work:()=>Promise<void>)=>{if(busy.current)return;busy.current=true;setPending(true);setError('');setNotice('');try{await work();if(alive.current){await refresh();await onChanged();}}catch(e){if(alive.current){await refresh();if(alive.current)setError(errorText(e));}}finally{busy.current=false;if(alive.current)setPending(false);}};
 const withKey=async(work:(key:CryptoKey)=>Promise<void>)=>{const password=passphrase;setPassphrase('');await run(async()=>{const key=await unlockCredentialTerminal(password);await work(key);});};
 const mutate=(action:ControlAction,body:unknown)=>void withKey(async key=>{await credentialMutate(action,body,key);if(alive.current)setNotice('操作已确认。');});
 const approve=(request:ControlRequest,form:HTMLFormElement)=>{
  const value=String(new FormData(form).get('phrase')??'');form.reset();
  const generation=epoch.current;
  void withKey(async key=>{
   const check=()=>{if(!alive.current||generation!==epoch.current||document.hidden)throw Error('请返回原窗口重新核对。');};
   check();
   const shown=records.find(record=>record.id===request.credentialId);
   if(!shown||!personalIds.includes(shown.id))throw Error('请刷新并核对代用目标。');
   await approvePersonalCredential(request,shown,value,key,check);
   if(alive.current)setNotice('已批准本次操作，仅可执行一次。');
  });
 };
 const save=()=>{if(!editId||personalIds.includes(editId))return;const value=secret;setSecret('');void withKey(async key=>{const common={...(editId?{id:editId}:{}),name:label,purpose,agentEnabled,projectIds:projects};const metadata=credentialMetadata.parse(kind==='ssh'?{...common,kind,host,port,account}:{...common,kind,provider,...(provider==='github'?{resource}:{})});await provisionCredential(metadata,value,key);if(alive.current){setEditing(false);setNotice('已加密保存到本账号的主机。');}});};
 const edit=(r?:CredentialSummary)=>{setEditId(r?.id);setKind(r?.kind??'api');setLabel(r?.name??'');setPurpose(r?.purpose??'');setProjects(r?.projectIds??[]);setAgentEnabled(r?.agentEnabled??false);setSecret('');if(r?.kind==='ssh'){setHost(r.host);setAccount(r.account);setPort(r.port);}if(r?.kind==='api'){setProvider(r.provider);setResource(r.resource??'');}setEditing(true);};
 const selected=records.find(r=>r.id===credentialId);
 const request=():DelegationRequest=>({credentialId,projectId,sessionId,operation:selected?.kind==='ssh'?{kind:'ssh',command}:{kind:'api',operation:selected?.kind==='api'&&selected.provider==='deepseek'?'deepseek-models':'github-issues'}});

 const available=(r:ControlRequest)=>records.some(c=>c.id===r.credentialId&&c.agentEnabled&&c.kind===r.operation.kind&&personalIds.includes(c.id)===!!r.personal);
 const describe=(r:ControlRequest)=>r.operation.kind==='ssh'?'SSH 命令：'+r.operation.command:r.operation.operation==='github-issues'?'读取指定 GitHub 仓库的 Issue':'读取 DeepSeek 模型列表';
 if(history)return <section className="credential-usage">
  <h3>{uiText('跨设备使用记录')}</h3>
  {error&&<p role="alert">{uiText(error)}</p>}
  {state&&(!state.local&&!manager?<p>{uiText('仅主机或已信任的管理终端可以查看。')}</p>:!state.audit.length?<p>{uiText('暂无跨设备记录。')}</p>:state.audit.map(a=>
    <div key={a.id}><time>{new Date(a.at).toLocaleString(interfaceLanguage())}</time>
      <span>{state.devices.find(d=>d.id===a.deviceId)?.name??uiText('主机')} · {labels[a.action]??a.action}
        {a.credentialId&&' · '+(records.find(r=>r.id===a.credentialId)?.name??uiText('原凭据'))}
        {a.projectId&&uiText(' · 项目 ')+a.projectId.slice(0,8)}{a.sessionId&&uiText(' · 会话 ')+a.sessionId.slice(0,8)}</span>
      <span>{labels[a.outcome]??a.outcome}</span>
    </div>))}
 </section>;
 const pause=()=>{
  if(!state)return;
  const paused=!state.paused;
  if(!window.confirm(paused?'暂停本机 SSH、服务凭据代用和助手解锁？待审批和已授权的请求都会失效。已开始的操作可能继续。':'恢复主机代用？之前的逐次和限时授权仍然失效，旧版直接调用权限会恢复。'))return;
  if(state.local)void run(async()=>{await controlRequest('/pause-local',{paused});});
  else mutate('pause',{paused});
 };
 return <section className="credential-control"  aria-label={uiText('跨设备凭据管理')}>
 <div className="credential-section-heading"><h3>{uiText('跨设备凭据管理')}</h3><button className="button" disabled={pending} onClick={()=>void run(async()=>{})}>{uiText('刷新授权')}</button></div>
 {!state&&error&&<p className="credential-explanation">{uiText('请切换到本账号的主机后刷新授权。设备原有的系统登录和外部 SSH 配置保持不变。')}</p>}
 {state&&<article className="credential-card">
  <p>{uiText('从个人密码串选择 SSH 或服务账号。每次使用前，由你核对目标和操作。')}</p>
  <div className="credential-card-heading"><strong>{uiText('主机已确认')}</strong><span>{state.paused?uiText('已暂停代用'):state.paused===false?uiText('按授权代用'):uiText('旧版主机')}</span></div>
  <p>{state.requests.filter(r=>r.status==='pending').length}{uiText(' 项待审批 · ')}{state.requests.filter(r=>r.status==='approved').length}{uiText(' 项使用授权')}{(state.local||manager)&&' · '+state.devices.filter(d=>d.status==='pending').length+uiText(' 台终端待批准')}</p>
  {(state.local||manager)&&state.paused!==undefined&&<>
   <button className="button" disabled={pending||(!state.local&&!passphrase)} onClick={pause}>{state.paused?uiText('恢复主机代用'):uiText('暂停主机代用')}</button>
   <p>{uiText('范围包括主机的 SSH、服务凭据和助手解锁。模型连接请在「云舱模型」中管理。网站登录与第三方密钥本身不受影响。')}</p>
  </>}
 </article>}
 {state&&<p className="credential-fingerprint">{uiText('主机核对码：')}<code>{state.hostFingerprint}</code></p>}
 {state?.device?.status==='revoked'&&<p>{uiText('旧终端已撤销，重新登记将生成新身份，需再次批准。')}</p>}
 {state&&(!state.device||state.device.status==='revoked')&&<form className="credential-form" onSubmit={e=>{e.preventDefault();const password=passphrase;setPassphrase('');void run(async()=>{await enrollCredentialTerminal(name,password,state,role);setNotice('已提交终端登记。请在主机核对两端的核对码后批准。');});}}>
 <label>{uiText('终端名称')}<input aria-label={uiText('终端名称')} value={name} maxLength={80} onChange={e=>setName(e.target.value)} disabled={pending}/></label>
 <label>{uiText('终端权限')}<select aria-label={uiText('终端权限')} value={role} onChange={e=>setRole(e.target.value as 'manager'|'executor')}><option value="manager">{uiText('管理与审批终端')}</option><option value="executor">{uiText('仅执行终端')}</option></select></label>
 <label>{uiText('设置本终端管理口令')}<input aria-label={uiText('设置本终端管理口令')} type="password" autoComplete="new-password" minLength={12} maxLength={128} value={passphrase} onChange={e=>setPassphrase(e.target.value)} disabled={pending}/></label>
 <label className="credential-check"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>{uiText('我将对照主机核对码，并由已信任终端批准登记')}</label>
 <button className="button primary" disabled={pending||!confirmed||!name||passphrase.length<12}>{uiText('登记本终端')}</button>
 </form>}
 {state?.device&&<><p>{uiText('当前终端：')}{state.device.name} · {statusNames[state.device.status]}</p><p className="credential-fingerprint">{uiText('终端核对码：')}<code>{state.device.fingerprint}</code></p>{state.device.status==='pending'&&<p>{uiText('请在主机或已信任终端批准此登记。普通登录不会获得凭据管理权。')}</p>}</>}
 {trusted&&<label>{uiText('本次操作的终端管理口令')}<input aria-label={uiText('本次操作的终端管理口令')} type="password" autoComplete="off" value={passphrase} maxLength={128} onChange={e=>setPassphrase(e.target.value)} disabled={pending}/></label>}
 {!!state?.devices.length&&<details><summary>{uiText('终端登记与撤销')}</summary>{state.devices.map(d=><article className="credential-card" key={d.id}><strong>{d.name}</strong><p>{statusNames[d.status]} · {d.role==='manager'?uiText('管理与审批'):uiText('仅执行')}</p><code className="credential-fingerprint">{d.fingerprint}</code>{d.status==='pending'&&<><p>{uiText('请对照申请终端显示的核对码后批准。')}</p>{state.local?<button className="button" disabled={pending} onClick={()=>void run(async()=>{await controlRequest('/approve-local',{deviceId:d.id});})}>{uiText('核对后在主机批准 ')}{d.name}</button>:manager&&<button className="button" disabled={pending||!passphrase} onClick={()=>mutate('approve-device',{deviceId:d.id})}>{uiText('核对后批准 ')}{d.name}</button>}</>}{manager&&d.status!=='revoked'&&<button className="button" disabled={pending||!passphrase} onClick={()=>{if(window.confirm('撤销 '+d.name+' 及其签发的代用授权？重新使用需要再次登记。'))mutate('revoke-device',{deviceId:d.id});}}>{uiText('撤销终端 ')}{d.name}</button>}</article>)}</details>}
 {manager&&<>

 {editing&&<form className="credential-form" onSubmit={e=>{e.preventDefault();save();}}>
 <label>{uiText('凭据类型')}<select value={kind} onChange={e=>setKind(e.target.value as 'api'|'ssh')} disabled={pending}><option value="api">{uiText('API Key / 访问 Token')}</option><option value="ssh">{uiText('SSH 密码')}</option></select></label>
 <label>{uiText('凭据显示名称')}<input aria-label={uiText('凭据显示名称')} value={label} maxLength={100} onChange={e=>setLabel(e.target.value)} disabled={pending}/></label>
 <label>{uiText('凭据用途')}<input value={purpose} maxLength={200} onChange={e=>setPurpose(e.target.value)} disabled={pending}/></label>
 {kind==='api'?<><label>{uiText('服务连接器')}<select aria-label={uiText('服务连接器')} value={provider} onChange={e=>setProvider(e.target.value as 'github'|'deepseek')} disabled={pending}><option value="github">{uiText('GitHub：读取仓库 Issue')}</option><option value="deepseek">{uiText('DeepSeek：读取模型列表')}</option></select></label>{provider==='github'&&<label>{uiText('GitHub 仓库')}<input aria-label={uiText('GitHub 仓库')} placeholder="owner/repository" value={resource} onChange={e=>setResource(e.target.value)} disabled={pending}/></label>}</>:<><label>{uiText('远程 SSH 主机')}<input value={host} onChange={e=>setHost(e.target.value)} disabled={pending}/></label><label>{uiText('远程 SSH 端口')}<input type="number" value={port} min={1} max={65535} onChange={e=>setPort(Number(e.target.value))} disabled={pending}/></label><label>{uiText('远程 SSH 用户名')}<input value={account} onChange={e=>setAccount(e.target.value)} disabled={pending}/></label></>}
 <label>{uiText('新凭据原文')}<input aria-label={uiText('新凭据原文')} type="password" autoComplete="off" autoCapitalize="none" spellCheck={false} value={secret} onChange={e=>setSecret(e.target.value)} disabled={pending}/></label>
 <fieldset><legend>{uiText('允许的项目（不勾选时逐次审批项目）')}</legend>{directory?.projects.map(p=><label key={p.id} className="credential-check"><input type="checkbox" checked={projects.includes(p.id)} onChange={e=>setProjects(v=>e.target.checked?[...v,p.id]:v.filter(id=>id!==p.id))}/>{p.name}</label>)}</fieldset>
 <label className="credential-check"><input type="checkbox" checked={agentEnabled} onChange={e=>setAgentEnabled(e.target.checked)}/>{uiText('启用代用能力（仍需单独授权）')}</label>
 <div className="credential-form-actions"><button className="button primary" disabled={pending||!secret||!label||!passphrase}>{uiText('加密保存到主机')}</button><button className="button" type="button" disabled={pending} onClick={()=>{setSecret('');setEditing(false);}}>{uiText('取消录入')}</button></div>
 </form>}
 {records.filter(r=>personalIds.includes(r.id)).map(r=><article className="credential-card" key={r.id}>
  <strong>{r.name}</strong><p>{uiText('个人密码串 · ')}{r.kind==='ssh'?r.account+'@'+r.host+':'+r.port:r.resource??r.provider}{uiText(' · 逐次审批')}</p>
  <button className="button" disabled={pending||!passphrase} onClick={()=>{if(window.confirm('撤销 '+r.name+' 的代用授权？个人记录会保留。'))mutate('personal-unlink',{id:r.id});}}>{uiText('撤销代用 ')}{r.name}</button>
 </article>)}
 {records.filter(r=>!personalIds.includes(r.id)).map(r=><article className="credential-card" key={r.id}><strong>{r.name}</strong><p>{r.kind==='api'?(r.provider==='github'?'GitHub · '+r.resource:uiText('DeepSeek · 模型列表')):'SSH · '+r.host} · {r.agentEnabled?uiText('已启用'):uiText('已停用')}</p><p>{r.purpose}</p><div className="credential-actions"><button className="button" disabled={pending} onClick={()=>edit(r)}>{uiText('替换 ')}{r.name}</button><button className="button" disabled={pending||!passphrase} onClick={()=>mutate('agent',{id:r.id,agentEnabled:!r.agentEnabled})}>{r.agentEnabled?uiText('停用'):uiText('启用')} {r.name}</button><button className="button" disabled={pending||!passphrase} onClick={()=>{if(window.confirm('删除 '+r.name+'？关联授权也会失效。'))mutate('remove',{id:r.id});}}>{uiText('删除 ')}{r.name}</button></div></article>)}
 </>}
 {trusted&&<>
 <form className="credential-form" onSubmit={e=>{e.preventDefault();void withKey(async key=>{await credentialMutate('request',request(),key);setNotice('已提交使用请求，请在审批终端批准后执行。');});}}>
 <label>{uiText('申请使用的凭据')}<select aria-label={uiText('申请使用的凭据')} value={credentialId} onChange={e=>setCredentialId(e.target.value)}><option value="">{uiText('请选择')}</option>{records.filter(r=>r.agentEnabled).map(r=><option value={r.id} key={r.id}>{r.name}</option>)}</select></label>
 <label>{uiText('所属项目')}<select aria-label={uiText('所属项目')} value={projectId} onChange={e=>{setProjectId(e.target.value);setSessionId('');}}><option value="">{uiText('请选择')}</option>{directory?.projects.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
 <label>{uiText('所属会话')}<select aria-label={uiText('所属会话')} value={sessionId} onChange={e=>setSessionId(e.target.value)}><option value="">{uiText('请选择')}</option>{directory?.sessions.filter(s=>s.projectId===projectId&&!s.archived).map(s=><option key={s.id} value={s.id}>{s.title}</option>)}</select></label>
 {selected?.kind==='ssh'&&<label>{uiText('本次 SSH 命令')}<textarea aria-label={uiText('本次 SSH 命令')} value={command} maxLength={8192} onChange={e=>setCommand(e.target.value)}/></label>}
 <button className="button" disabled={pending||state?.paused||!credentialId||!projectId||!sessionId||!passphrase||(selected?.kind==='ssh'&&!command)}>{uiText('申请限时使用')}</button>
 </form>
 </>}
 {!!state?.requests.length&&<div aria-label={uiText('凭据审批与授权')}>{state.requests.map(r=><article className="credential-card" key={r.id}><strong>{r.deviceName} → {r.credentialName}</strong><pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{describe(r)}</pre><p>{uiText('目标：')}{(()=>{const c=records.find(v=>v.id===r.credentialId);return c?.kind==='ssh'?c.account+'@'+c.host+':'+c.port:c?.kind==='api'?(c.provider==='github'?'api.github.com / '+c.resource:'api.deepseek.com / models'):r.personal?'请刷新并重新关联个人记录':'请加载旧主机凭据后核对';})()}</p><p>{uiText('项目：')}{directory?.projects.find(p=>p.id===r.projectId)?.name??r.projectId}{uiText(' · 会话：')}{directory?.sessions.find(s=>s.id===r.sessionId)?.title??r.sessionId}</p><p>{statusNames[r.status]}{r.grantExpiresAt?uiText(' · 截止 ')+new Date(r.grantExpiresAt).toLocaleTimeString(interfaceLanguage()):''}</p>{manager&&r.status==='pending'&&<div className="credential-actions">{r.personal?<form className="credential-form" onSubmit={e=>{e.preventDefault();approve(r,e.currentTarget);}}>
 <label>{uiText('个人密码串口令')}<input type="password" data-vault-approval name="phrase" required autoComplete="off" maxLength={256} disabled={pending}/></label>
 <button className="button primary" disabled={pending||!passphrase||state.paused||!personalIds.includes(r.credentialId)}>{uiText('解锁并仅允许本次')}</button>
 </form>:<><button className="button" disabled={pending||!passphrase||!available(r)} onClick={()=>mutate('decide',{requestId:r.id,decision:'once'})}>{uiText('仅本次请求允许')}</button><button className="button" disabled={pending||!passphrase||!available(r)} onClick={()=>mutate('decide',{requestId:r.id,decision:'session',minutes:10})}>{uiText('本会话 10 分钟内允许')}</button></>}<button className="button" disabled={pending||!passphrase} onClick={()=>mutate('decide',{requestId:r.id,decision:'deny'})}>{uiText('拒绝请求')}</button></div>}{trusted&&r.status==='approved'&&<div className="credential-actions">{r.deviceId===state.device?.id&&<button className="button primary" disabled={pending||!passphrase||!available(r)} onClick={()=>void withKey(async key=>{const operation:DelegationRequest={credentialId:r.credentialId,projectId:r.projectId,sessionId:r.sessionId,operation:r.operation};const value=await credentialMutate('execute',{requestId:r.id,request:operation},key);setResult(JSON.stringify(value,null,2));})}>{uiText('执行已授权操作')}</button>}<button className="button" disabled={pending||!passphrase||!manager} onClick={()=>mutate('revoke',{requestId:r.id})}>{uiText('撤销授权')}</button></div>}</article>)}</div>}
 {result&&<details open><summary>{uiText('最近一次代用结果')}</summary><pre className="credential-result">{result}</pre></details>}
 {pending&&<p role="status">{uiText('正在核对终端与凭据授权…')}</p>}{notice&&<p role="status">{uiText(notice)}</p>}{error&&<p role="alert">{uiText(error)}</p>}
 </section>;
}
