import {isManagedSessionAgent,sessionAgents,type SessionAgent} from '../shared/agent-workspace';
import {SessionLogo} from './SessionLogo';
import {agentNotice,uiText,useInterfaceLanguage} from './language';
import {useRef,useState,type ReactNode} from 'react';
import {portableProductGuide} from '../shared/product-guide';
import {expandActivityItems} from '../shared/conversation';
import type {SessionDetail} from '../shared/types';
import {getAccessMode} from './api';
import {coverageNames,dateTime} from './formatting';
import {FriendRemotePanel} from './FriendRemotePanel';
import {ApplicationMark,Icon} from './icons';

export function ProductGuideDetails(){
 const field=useRef<HTMLTextAreaElement>(null);
 const [status,setStatus]=useState<'copied'|'manual'>();
 const [basicsOnly,setBasicsOnly]=useState(true);
 const language=useInterfaceLanguage();
 const guide=portableProductGuide(basicsOnly,language);
 const copy=async()=>{
  try{await navigator.clipboard.writeText(guide);setStatus('copied');}
  catch{field.current?.focus();field.current?.select();setStatus('manual');}
 };
 return <details className="session-identifiers" onToggle={()=>setStatus(undefined)}>
  <summary>{uiText('云舱产品词表')}</summary>
  <p>{uiText('基础说明包括账号与密钥、主机解锁、M 空间、云舱浏览器与网页接管。复制不会发送消息或授予权限。')}</p>
  <label><input type="checkbox" checked={!basicsOnly} onChange={event=>{setBasicsOnly(!event.currentTarget.checked);setStatus(undefined);}}/> {uiText('包含全部词条')}</label>
  <textarea ref={field} aria-label={uiText('云舱产品词表')} readOnly rows={6} style={{width:'100%',boxSizing:'border-box'}} value={guide}/>
  <button type="button" className="button" onClick={()=>void copy()}>{uiText('复制全文')}</button>
  {status&&<span role="status">{status==='copied'?uiText('已复制'):uiText('请手动复制选中的词表')}</span>}
 </details>;
}

const sessionStates:Record<string,string>={
 idle:'空闲',running:'运行中',needs_attention:'等待确认','permission-required':'等待确认',
 completed:'已完成',failed:'失败',stopped:'已停止',unknown:'状态未知'
};
function DesktopIndexInfo({detail}:{detail:SessionDetail}){
 const [copied,setCopied]=useState<boolean>();
 if(!detail.desktopIndex||detail.session.provider!=='zcode')return null;
 const folder=detail.session.cwd;
 return <div className="session-identity">
  <strong>{uiText(detail.desktopIndex==='indexed'?'ZCode 桌面版已收录':'已保存，ZCode 桌面版尚未收录')}</strong>
  {detail.desktopIndex==='pending'&&<p>{uiText('在运行 ZCode 的电脑上重新打开下方项目，查看会话列表。')}</p>}
  <p>{uiText('工作目录')}</p>
  <code style={{overflowWrap:'anywhere',userSelect:'text'}}>{folder}</code>
  {folder&&<button type="button" className="button" onClick={async()=>{
   try{await navigator.clipboard.writeText(folder);setCopied(true);}catch{setCopied(false);}
  }}>{uiText('复制项目路径')}</button>}
  {copied!==undefined&&<span role="status">{uiText(copied?'已复制':'请手动复制选中的内容')}</span>}
 </div>;
}
export function SessionInfo({app,name,detail,children}:{app:SessionAgent;name:string;detail:SessionDetail;children?:ReactNode}){
 const running=(detail.latestTurn??detail.session.latestTurn)?.status==='inProgress';
 const state=running?'运行中':detail.session.state||'unknown';
 return <><div className="page-intro"><div className="source-heading">{app==='codex'?<ApplicationMark app={app} small/>:<SessionLogo agent={app}/>}<span>{name}{uiText(' 原会话')}</span></div>
   <h2>{detail.session.title || uiText('未命名会话')}</h2><div className="session-meta"><span className="pill muted">{Object.hasOwn(sessionStates,state)?uiText(sessionStates[state]):state}</span>{detail.session.archived && <span className="pill muted">{uiText('已归档')}</span>}<span>{detail.session.model || uiText('模型未提供')}</span><span>{uiText('更新 ')}{dateTime(detail.session.updatedAt)}</span></div>
   {children}
   <p className="capability-note">{app === 'codex' ? uiText('会话输入框沿用 Codex 原会话的模型和设置，回复自动同步。') : uiText('消息和回复保存在 {0}。',name)}{uiText(' 复制到云舱只生成草稿，查看并发送后才交给 DeepSeek。')}</p>
   <DesktopIndexInfo key={detail.session.id} detail={detail}/>
   <ProductGuideDetails/>
   <details className="session-identifiers"><summary>{uiText('查看会话来源')}</summary><div className="session-identity">{uiText('项目：')}{detail.session.cwd || uiText('未提供')}<br/>{uiText('会话 ID：')}{detail.session.id}<br/>{uiText('状态来源：')}{detail.session.stateSource || uiText('未提供')}</div></details></div>
  <div className="coverage-banner"><Icon name="file" size={17}/><div><strong>{uiText(coverageNames[detail.coverage])}</strong><p>{agentNotice(detail.coverageNote)}</p></div></div>
  {getAccessMode()==='local'&&<FriendRemotePanel key={app+':'+detail.session.id} source={{kind:'session',id:app+':'+detail.session.id,title:detail.session.title||'未命名会话'}}/>}
 </>;
}

export function UwSessionDetails({detail,children}:{detail:SessionDetail;children?:ReactNode}){
 const app=isManagedSessionAgent(detail.session.provider)?detail.session.provider:'codex';
 const [expanded,setExpanded]=useState(false);
 return <details className="session-details" onToggle={event=>setExpanded(event.currentTarget.open)}>
  <summary>{uiText('会话详情')}</summary>
  {expanded&&<>
   <SessionInfo app={app} name={sessionAgents[app].name} detail={detail}>{children}</SessionInfo>
   <p>{uiText('已读取 ')}{expandActivityItems(detail.items).length}{uiText(' 条')}{detail.totalItems!==null?uiText(' / 共 ')+detail.totalItems+uiText(' 条记录'):uiText(' · 总量未提供')} · {dateTime(detail.observedAt)} · {uiText(coverageNames[detail.coverage])}</p>
  </>}
 </details>;
}
