import {uiText,interfaceLanguage} from '../language';
import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {useVirtualizer} from '@tanstack/react-virtual';
import {webmailPageSize as batch} from '../../../native/desktop/webmail-history.mjs';
import type {WebmailAccount,WebmailRequest,WebmailRow} from '../webmail-bridge';
import {Icon} from '../icons';
import {PreparedList} from './PreparedList';
import {WebmailText} from './WebmailText';
import {isMailGroup} from './webmail-save';
import {webmailNames,webmailStatus,type WebRequest} from './useMailAccounts';

type Action=Exclude<WebmailRequest['action'],'list'|'connect'|'open'>;

function listDate(date:string){
 const match=/^\d{4}年(\d{1,2})月(\d{1,2})日(?:星期.|周.)?(?:\s+(\d{1,2}:\d{2}))?$/.exec(date);
 return match?match[1]+'/'+match[2]+(match[3]?' '+match[3]:''):date;
}

function MailList({account,busy,host,run,saved,backfilling}:{backfilling?:boolean;saved?:string[];account:WebmailAccount;busy:boolean;host?:boolean;run:(input:WebmailRequest)=>Promise<boolean>}){
 const {rows,id,state,note,total,updatedAt}=account;
 const message=state==='message'?account.message:undefined;
 const syncing=state==='syncing',collecting=!!account.collecting;
 const known=total!==undefined&&Number.isSafeInteger(total)&&total>=rows.length;

 // Reopened rooms and older clients may already hold several batches.
 // Reveal those first, and only ask a capable provider at the local boundary.
 const [limit,setLimit]=useState<number>(batch),count=Math.min(rows.length,limit);
 const [failed,setFailed]=useState(false);
 const cached=count<rows.length,more=cached||!!account.hasMore;
 const retry=!cached&&(failed||(!!note&&state==='list')||state==='error');
 const blocked=busy||syncing||collecting;
 const viewport=useRef<HTMLElement>(null),heading=useRef<HTMLDivElement>(null);
 const scroll=useRef({top:0,requested:0});
 const action=(action:Action)=>{
  if(action==='previous'||action==='next'||action==='refresh'){
   viewport.current?.scrollTo(0,0);
   setLimit(batch);setFailed(false);
   scroll.current={top:0,requested:0};
  }
  void run({action,id});
 };
 const extend=async()=>{
  if(!more||blocked)return;
  // A partially collected batch can be retried without increasing its target.
  const target=count<limit?limit:count+batch;
  scroll.current.requested=target;
  setLimit(target);
  setFailed(false);
  if(!cached){
   const ok=await run({action:'older',id});
   setFailed(!ok);
  }
 };
 const recent=saved&&rows.slice(0,20).filter(row=>!isMailGroup(row));
 const status=collecting?'正在加载':count&&state==='unknown'?'上次同步':
  count&&(state==='list'||message)?'已显示':webmailStatus[state];
 const [margin,setMargin]=useState(0),windowed=count>=batch;
 useLayoutEffect(()=>{
  if(!windowed||!heading.current)return;
  const header=heading.current,measure=()=>setMargin(header.offsetHeight);
  measure();
  const observer=new ResizeObserver(measure);observer.observe(header);
  return ()=>observer.disconnect();
 },[windowed]);
 const virtual=useVirtualizer({
  enabled:windowed,count,getScrollElement:()=>viewport.current,scrollMargin:margin,
  getItemKey:index=>rows[index].key,estimateSize:()=>108,overscan:6,
 });
 const item=(index:number,start?:number)=>{
  const row=rows[index],group=isMailGroup(row);
  return <li key={row.key} aria-posinset={index+1} aria-setsize={known?total:rows.length}
   data-index={index} ref={windowed?virtual.measureElement:undefined}
   style={start===undefined?undefined:{position:'absolute',top:0,left:0,width:'100%',transform:'translateY('+(start-margin)+'px)'}}>
   <button type="button" className={(message?.key===row.key?'selected ':'')+(row.unread?'unread':'')}
     disabled={busy||syncing} onClick={()=>void run({action:'open',id,key:row.key})}>
    <span className="mail-message-from"><span>{row.from||uiText('未知发件人')}</span><span title={row.date}>{listDate(row.date)}</span></span>
    <strong>{row.subject||uiText('（无主题）')}</strong>
    <small>{group?uiText('邮件分组 · 在 QQ 邮箱展开'):saved&&(saved.includes(row.key)?uiText('正文已存 · '):uiText('仅摘要 · '))}{row.hasAttachments?uiText('含附件 · '):''}{row.preview}</small>
   </button>
  </li>;
 };
 return <section className="mail-list" aria-label={uiText('邮件列表')} style={{maxHeight:"100dvh"}} ref={viewport} onScroll={event=>{
  const el=event.currentTarget,gate=scroll.current,down=el.scrollTop>gate.top;
  gate.top=el.scrollTop;
  if(el.scrollHeight-el.scrollTop-el.clientHeight>=200){gate.requested=0;return;}
  if(down&&el.clientHeight&&el.scrollTop>0&&count>=gate.requested&&!retry)void extend();
 }}>
  <div ref={heading} style={{display:'flow-root'}}>
   <div className="mail-list-meta"><strong>{account.folder==='收件箱'?uiText('收件箱'):account.folder||uiText('邮件')}</strong>
    <button type="button" disabled={busy} onClick={()=>action('refresh')} aria-label={uiText('刷新邮件')}><Icon name="refresh" size={15}/></button>
   </div>
   <small className="mail-sync" role="status">
    {uiText(status)}{known?uiText(' · {0} / {1} 封',count,total):count?uiText(' · {0} 封',count):''}
    {saved&&recent&&recent.length>0&&<span>{uiText('主机已存正文 {0}/{1}',recent.filter(row=>saved.includes(row.key)).length,recent.length)}</span>}
    {backfilling&&<span>{uiText('正在补齐已读邮件正文…')}</span>}
    {collecting?<progress aria-label={uiText('邮件加载进度')} max={known&&total>0?total:undefined} value={known&&total>0?count:undefined}/>:
     updatedAt>0&&<span>{new Date(updatedAt).toLocaleString(interfaceLanguage())}</span>}
   </small>
   {!more&&!collecting&&known&&rows.length<total&&state==='list'&&!account.next&&!note&&<p className="mail-muted" style={{margin:12}}>
    {rows.length>=3000?uiText('已显示最近 3,000 封，更多历史邮件可在官网查看。'):uiText('官网暂时只加载了这些邮件。可刷新重试或打开官网查看。')}
   </p>}
   {note&&!message&&!(retry&&more)&&<p className="mail-muted" style={{margin:12}}>{count&&state==='unknown'?uiText('暂时无法更新，已保留上次同步的邮件。'):note}</p>}
  </div>
  <ul className="mail-messages" style={windowed?{height:virtual.getTotalSize(),position:'relative'}:undefined}>
   {windowed?virtual.getVirtualItems().map(row=>item(row.index,row.start)):rows.map((_,index)=>item(index))}
  </ul>
  {more&&<div className="mail-web-older">
   {retry&&!blocked&&<small role="alert">{!failed&&note?note:uiText('旧邮件加载失败，请重试。')}</small>}
   <button type="button" disabled={blocked} onClick={()=>void extend()}>{collecting?uiText('正在加载旧邮件…'):retry?uiText('重试加载旧邮件'):uiText('加载旧邮件')}</button>
  </div>}
  {host&&message&&!rows.length&&<button type="button" disabled={busy} onClick={()=>action('inbox')}>{uiText('回到收件箱')}</button>}
  {!rows.length&&state==='list'&&!collecting&&<p className="mail-muted">{uiText('当前页面没有邮件。')}</p>}
  {(account.previous||account.next)&&<nav aria-label={uiText('邮件分页')} className="mail-web-pages">
   <button type="button" disabled={!account.previous||busy||syncing} onClick={()=>action('previous')}>{uiText('上一页')}</button>
   <button type="button" disabled={!account.next||busy||syncing} onClick={()=>action('next')}>{uiText('下一页')}</button>
  </nav>}
 </section>;
}

export function WebmailMailbox({account,request,host,onHostLogin,qqImap,archived,saved,summaryOnly,opening,backfilling,retryBody,prepared,storedPage,offline}:{qqImap?:{linked:boolean;open:()=>void};storedPage?:boolean;opening?:'loading'|'failed';prepared?:boolean;offline?:boolean;retryBody?:WebRequest;backfilling?:boolean;summaryOnly?:WebmailRow;archived?:boolean;saved?:string[];onHostLogin?:()=>Promise<void>;host?:boolean;account:WebmailAccount;request:WebRequest}){
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[manage,setManage]=useState(false);
 const {id,state,note}=account;
 const entered=useRef('');
 useEffect(()=>{
  // Restored desktop rooms are offline even when no summaries were cached.
  // A later close or failed reconnect must not cause another automatic attempt.
  if(host||entered.current===id)return;
  entered.current=id;
  if(state==='offline')void request({action:'resume',id}).catch(()=>setError('暂时无法恢复邮箱连接，请刷新邮件重试。'));
 },[host,id,state,request]);
 const login=state==='login',syncing=state==='syncing';
 const name=uiText(webmailNames[account.provider]);
 const message=state==='message'?account.message:undefined;
 const [reading,setReading]=useState<WebmailRow>();
 const [problem,setProblem]=useState('');
 useEffect(()=>{
  if(state==='list'||state==='message')setError('');
 },[state,account.updatedAt]);
 useEffect(()=>{setReading(undefined);setProblem('');},[account.address]);
 const run=async(input:WebmailRequest,execute:WebRequest=request)=>{
  if(busy)return false;
  // PreparedList serializes cursor reads. Don't disable the current page or
  // reset a reader opened during the fetch. Website navigation stays exclusive.
  if(prepared&&storedPage&&input.action==='older'){
   try{await execute(input);return true;}catch{return false;}
  }
  setBusy(true);setError('');setProblem('');
  if(input.action==='open')setReading(account.rows.find(r=>r.key===input.key&&!isMailGroup(r)));
  else setReading(undefined);
  try{await execute(input);setReading(undefined);return true;}
  catch{
   if(input.action==='open'&&account.rows.some(row=>row.key===input.key&&isMailGroup(row)))setError('暂时无法展开分组，请打开 QQ 邮箱查看。');
   else if(input.action==='open')setProblem(archived?'主机正文暂时无法读取。':'网页暂时未返回这封邮件的正文。请重试或查看原文。');
   else if(prepared&&(input.action==='resume'||input.action==='compose'))setError('主机未能打开邮箱网页。已保存的邮件仍可查看，请稍后重试。');
   else if(input.action!=='older')setError(host?'主机暂时未完成这项操作，请检查连接后重试。':'操作未完成，请打开邮箱官网查看当前状态。');
   return false;
  }
  finally{setBusy(false);}
 };
 const action=(action:Action)=>void run({action,id});
 const remove=()=>{
  if(!window.confirm(archived?uiText('从主机删除这个网页邮箱的归档和已存正文？官网邮件不受影响。'):host?uiText('移除邮局入口并关闭关联标签？如需退出账号，请先在主机浏览器的邮箱官网退出登录。'):uiText('移除 {0} 的网页登录？此操作会清除此邮箱在当前桌面的登录状态和本地缓存，官网邮件不受影响。',(account.address||name))))return;
  setManage(false);
  action('remove');
 };
 return <>
  {error&&<p role="alert">{uiText(error)}</p>}
  <div data-prepared={prepared?account.provider:undefined} className={'mail-panels mail-web'+(message||reading?' mail-reading':'')}>
   <aside className="mail-folders">
    <button type="button" className="mail-primary mail-write" disabled={busy||offline} onClick={()=>action(login?'show':'compose')}>
     <Icon name={login?'book':prepared?'edit':'plus'}/>{login?uiText('继续网页登录'):archived&&!prepared?uiText('前往主机网页'):uiText('写邮件')}
    </button>
    {onHostLogin&&!prepared&&<button type="button" disabled={busy} onClick={()=>void onHostLogin().catch(()=>setError('未能连接所选主机，请稍后重试。'))}>{uiText('在所选主机登录')}</button>}
    {!login&&<nav aria-label={uiText('邮箱文件夹')}>
     <button type="button" disabled={busy} aria-current={prepared?'page':undefined} onClick={()=>action('inbox')}><Icon name={prepared?'inbox':'folder'} size={16}/>{uiText('收件箱')}</button>
     <button type="button" disabled={busy||offline} onClick={()=>action(prepared?'resume':'show')}><Icon name="external" size={16}/>{uiText('打开官网')}</button>
    </nav>}
    <button type="button" className="mail-manage" onClick={()=>setManage(true)}><Icon name="settings" size={16}/>{uiText('账号设置')}</button>
   </aside>
   {login?<section className="mail-empty mail-login-state" role="status">
    <Icon name="book" size={36}/><h2>{uiText('请在 {0} 官网完成登录',name)}</h2>
    <p>{note||uiText('完成登录后，邮件会自动显示在这里。')}</p>
   </section>:<>
    {prepared?<PreparedList account={account} busy={busy} offline={offline} run={run} saved={saved??[]}/>:<MailList backfilling={backfilling} saved={saved} key={account.folder} account={account} busy={busy} host={host} run={run}/>}
    <section className="mail-reader" aria-label={uiText('邮件阅读')} key={message?.key}>
     {reading?<><button className="mail-back" disabled={busy} onClick={()=>{setReading(undefined);setProblem('');}}>{uiText('← 返回列表')}</button>
      <header className="mail-reader-heading"><h2>{reading.subject||uiText('（无主题）')}</h2><div className="mail-sender"><span>{reading.from}</span><small>{reading.date}</small></div></header>
      {reading.preview&&<p className="mail-notice">{uiText('摘要 · ')}{reading.preview}</p>}
      {problem?<div role="status"><p>{uiText(problem)}</p><button onClick={()=>void run({action:'open',id,key:reading.key})}>{uiText('重试读取正文')}</button></div>:<p role="status">{uiText('正在取回正文…')}</p>}
     </>:message?<><div className="mail-reader-toolbar">
       <button type="button" disabled={busy} className="mail-back" aria-label={uiText('返回邮件列表')} onClick={()=>action('inbox')}>{uiText('← 返回列表')}</button>
       <button type="button" disabled={busy||offline} onClick={()=>action('show')} aria-label={uiText('在网页查看原文、回复或下载附件')} title={uiText('在网页查看原文、回复或下载附件')}>
        <Icon name="external" size={14}/>{uiText('查看原文')}
       </button>
      </div>
      <header className="mail-reader-heading">
       <h2>{message.subject||uiText('（无主题）')}</h2>
       <div className="mail-sender"><span>{message.from}</span><small>{message.date}</small></div>
      </header>
      {note&&<p role="status">{uiText(note)}</p>}
      {summaryOnly?<>
       {summaryOnly.preview&&<p className="mail-notice">{uiText('摘要 · ')}{summaryOnly.preview}</p>}
       {(opening==='failed'||!opening&&!summaryOnly.unread&&!backfilling)&&<button type="button" disabled={busy||offline} onClick={()=>void run({action:'open',id,key:message.key},retryBody)}>{uiText('重试读取正文')}</button>}
      </>:<WebmailText text={message.text} rich={message.rich}/>}
      {!!message.attachments.length&&<section className="mail-attachments" aria-label={uiText('邮件附件')}>
       <h3>{uiText('附件')}</h3>{message.attachments.map((file,i)=><div key={i}><Icon name="file"/><span>{file}</span></div>)}
      </section>}
     </>:<div className="mail-empty">
      <Icon name="book" size={36}/><h2>{syncing?uiText('正在同步邮件…'):uiText('选择一封邮件阅读')}</h2>
      <p>{archived?uiText('已存正文可直接阅读。'):host?uiText('同步所选主机上打开的邮件。'):uiText('邮件仅同步到当前桌面。')}{uiText('写信、回复和下载附件请在 {0} 官网完成。',name)}</p>
     </div>}
    </section>
   </>}
  </div>
  {manage&&<div className="mail-overlay"><section className="mail-dialog" role="dialog" aria-modal="true" aria-label={uiText('邮箱账号设置')}>
   <header><h2>{account.address||name}</h2><button type="button" aria-label={uiText('关闭账号设置')} onClick={()=>setManage(false)}><Icon name="close"/></button></header>
   <p>{name}{uiText(' · 网页登录')}</p>
   {qqImap&&<button type="button" disabled={busy||offline} onClick={()=>{setManage(false);qqImap.open();}}>
    {qqImap.linked?uiText('打开 IMAP 收件箱'):uiText('配置 QQ 邮箱 IMAP')}
   </button>}
   {prepared&&onHostLogin&&<button type="button" onClick={()=>{setManage(false);void onHostLogin().catch(()=>setError('未能连接所选主机，请稍后重试。'));}}>{uiText('在所选主机登录')}</button>}
   <p>{archived?uiText('移除后会删除主机中保存的网页邮件和摘要，官网邮件不受影响。'):host?uiText('移除邮局入口不会退出主机浏览器的登录状态。请先在邮箱官网退出账号。'):uiText('移除后会清除这个邮箱在当前桌面的登录状态和缓存，官网邮件不受影响。')}</p>
   <button type="button" disabled={busy||backfilling||offline} onClick={remove}>{uiText('移除邮箱连接')}</button>
  </section></div>}
 </>;
}
