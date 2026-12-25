import {useLayoutEffect,useRef,useState} from 'react';
import type {WebmailAccount,WebmailRequest} from '../webmail-bridge';
import {uiText} from '../language';
import {Icon} from '../icons';
import {isMailGroup} from './webmail-save';

type Props={account:WebmailAccount;busy:boolean;offline?:boolean;saved:string[];
 run:(request:WebmailRequest)=>Promise<boolean>};
const shortDate=(date:string)=>date.replace(/^\d{4}年(\d{1,2})月(\d{1,2})日(?:星期.|周.)?/,'$1/$2');

export function PreparedList({account,busy,offline,run,saved}:Props){
 const {id,rows,total}=account;
 const [search,setSearch]=useState('');
 const [failed,setFailed]=useState(false);
 const [arrived,setArrived]=useState(false);
 const viewport=useRef<HTMLElement>(null);
 const anchor=useRef<{key:string;top:number}|undefined>(undefined);
 const olderPending=useRef(false);
 const query=search.trim().toLowerCase();
 const visible=query?rows.filter(row=>[row.subject,row.from,row.preview].some(s=>s.toLowerCase().includes(query))):rows;
 const recent=rows.filter(row=>!isMailGroup(row)).slice(0,20);
 const received=new Set(saved);
 const count=recent.filter(row=>received.has(row.key)).length;
 const head=rows[0]?.key;
 const prior=useRef(head);
 const remember=(el:HTMLElement)=>{
  if(!el.scrollTop){anchor.current=undefined;setArrived(false);return;}
  const top=el.getBoundingClientRect().top;
  const items=el.querySelector('.mail-messages')?.children;
  if(!items)return;
  let low=0,high=items.length;
  while(low<high){
   const mid=(low+high)>>>1;
   if(items[mid].getBoundingClientRect().bottom<=top)low=mid+1;
   else high=mid;
  }
  const first=items.item(low) as HTMLElement|null;
  if(first)anchor.current={key:first.dataset.letter!,top:first.getBoundingClientRect().top-top};
 };
 useLayoutEffect(()=>{
  const el=viewport.current;
  if(!el)return;
  el.scrollTop=0;anchor.current=undefined;setArrived(false);
 },[query]);
 useLayoutEffect(()=>{
  const el=viewport.current,old=anchor.current;
  if(el&&old){
   const node=Array.from(el.querySelectorAll<HTMLElement>('[data-letter]')).find(n=>n.dataset.letter===old.key);
   if(node)el.scrollTop+=node.getBoundingClientRect().top-el.getBoundingClientRect().top-old.top;
   if(head&&head!==prior.current)setArrived(true);
  }
  prior.current=head;
 },[rows,head]);
 const more=async()=>{
  if(!account.hasMore||busy||offline||olderPending.current)return;
  olderPending.current=true;
  try{setFailed(!await run({action:'older',id}));}finally{olderPending.current=false;}
 };
 return <div className="prepared-inbox">
  <div className="prepared-tools">
   <label className="prepared-search"><Icon name="search" size={17}/>
    <input type="search" value={search} onChange={e=>setSearch(e.target.value)}
     aria-label={uiText('搜索已加载的邮件')} placeholder={uiText('搜索已加载的邮件')}/>
   </label>
   {arrived&&<button type="button" className="prepared-arrivals" onClick={()=>{setSearch('');viewport.current?.scrollTo(0,0);setArrived(false);}}>{uiText('有新邮件')}</button>}
  </div>
  <section aria-label={uiText('邮件列表')} className="mail-list" ref={viewport} onScroll={e=>{
   const el=e.currentTarget;
   remember(el);
   if(!failed&&!query&&el.scrollTop>0&&el.scrollHeight-el.scrollTop-el.clientHeight<180)void more();
  }}>
   <div className="prepared-meta" role="status">
    <strong>{uiText('收件箱')}</strong>
    <small>{total!==undefined&&total>=rows.length?uiText(' · {0} / {1} 封',rows.length,total):uiText(' · {0} 封',rows.length)}</small>
    {recent.length>0&&<small>{uiText('主机已存正文 {0}/{1}',count,recent.length)}</small>}
    <time title={new Date(account.updatedAt).toLocaleString()}>{new Date(account.updatedAt).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})}</time>
   </div>
   <ul className="mail-messages">{visible.map(row=>{
    const group=isMailGroup(row);
    return <li key={row.key} data-letter={row.key}>
     <button type="button" className={row.unread?'unread':''} disabled={busy} onClick={()=>void run({action:'open',id,key:row.key})}>
      <span className="prepared-from">{row.from||uiText('未知发件人')}</span>
      <span className="prepared-title"><strong>{row.subject||uiText('（无主题）')}</strong>
       <small>{group?uiText('邮件分组 · 在 QQ 邮箱展开'):row.preview}</small></span>
      {row.hasAttachments&&<Icon name="attach" size={15}/>}
      <time title={row.date}>{shortDate(row.date)}</time>
     </button>
    </li>;
   })}</ul>
   {!visible.length&&<p className="mail-muted">{query?uiText('此文件夹没有匹配的邮件。'):uiText('当前页面没有邮件。')}</p>}
   {account.hasMore&&<div className="mail-web-older"><button type="button" onClick={()=>void more()} disabled={busy||offline}>
    {failed?uiText('重试加载旧邮件'):uiText('加载旧邮件')}</button></div>}
  </section>
 </div>;
}
