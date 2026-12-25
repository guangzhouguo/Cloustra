import {interfaceLanguage, uiText} from '../language';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {hotelLocation} from '../../shared/trip-hotel-cities';
import type {Lodging} from '../../shared/trip-hotels';
import type {TripPlan} from '../../shared/trip-plan';
import {LiveQuotes} from './LiveQuotes';
import type {Itinerary,TripSource} from '../../shared/itinerary';
import {bestQuoteTotal,quoteExpired,quoteGroup,quoteLifetime,quoteOrigin,quotePrice,quoteIssues,tripQuote,type TripQuote} from '../../shared/trip-quotes';
import {errorText} from '../api';
import {Icon} from '../icons';
import {draftPrice,quoteSites} from './quote-sources';
import {queryFor} from './service-plans';
import {TicketInfo} from './TripChoices';
import type {TicketChoice} from '../../shared/trip-services';
import './trip-quotes.css';

type Props={
  lodging?:Lodging;ticket?:TicketChoice;data:Itinerary;plan:TripPlan;index:number;active:boolean;
  from:string;to:string;date:string;people:number;mode:string;bag:boolean;quotes:TripQuote[];sources:TripSource[];disabled:boolean;
  onSplit:(next:TripPlan)=>Promise<void>;onSave:(quotes:TripQuote[],bag:boolean)=>Promise<void>;onBack:()=>void;onOrders:()=>void;
};
type Editor={issue?:TripQuote['issue'];id:string;seller:string;url:string;product:string;policy:string;base:string;extra:string;baggage:string;checked:boolean};
const money=(amount:number)=>'¥'+amount.toLocaleString(interfaceLanguage(),{maximumFractionDigits:2});
const number=(value:string)=>value.trim()?Number(value):null;
const time=(value:string)=>new Date(value).toLocaleString(interfaceLanguage(),{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
const unknownTerms=/^(?:待核对|不详|未知|待确认|不清楚|不确定|待核价)$/;
const hints:Record<string,string>={飞机:'航班号、机场和票价舱等',高铁:'车次、区间和席别',火车:'车次、区间和席别',住宿:'酒店、房型、间夜及早餐',门票:'景区、场次和票种'};

export default function TripQuotes({lodging,ticket,data,plan,index,active,from,to,date,people,mode,bag,quotes,sources,disabled,onSplit,onSave,onBack,onOrders}:Props){
  const [editor,setEditor]=useState<Editor>(),[message,setMessage]=useState(''),[error,setError]=useState('');
  const version=useRef('');
  const [busy,setBusy]=useState(false),lock=useRef(false);
  const [tick,setTick]=useState(0),now=Date.now();
  const flight=mode==='飞机',rail=mode==='高铁'||mode==='火车',withBag=flight&&bag;
  const blocked=disabled||busy;
  const [replacement,setReplacement]=useState(''),[invalid,setInvalid]=useState(false);
  const stay=mode==='住宿'&&lodging&&(replacement?{...lodging,city:replacement}:lodging);
  const sites=quoteSites(mode,from,to,date,sources,stay?{...stay,people}:undefined);
  const comparison=stay&&replacement?{...plan,legs:plan.legs.map((leg,i)=>i===index?{...leg,to:replacement,lodging:stay,hotel:undefined}:leg)}:plan;
  const live=!!(data.serviceSearch&&(rail||flight)||data.hotelSearch&&stay);
  const criteria=stay?[stay.city,stay.checkIn+' 至 '+stay.checkOut,people+' 人',stay.rooms+' 间',stay.maxNight&&'每间每晚 ≤ '+money(stay.maxNight)].filter(Boolean).join(' · '):
    [date||'日期待确认',mode,from+' → '+to,people+' 人'].join(' · ');
  // Expire exactly at the next boundary, even when the quote view stays open.
  useEffect(()=>{
    const next=Math.min(...[...quotes.map(q=>Date.parse(q.at)+quoteLifetime),...(ticket?[Date.parse(ticket.checkedAt)+900000]:[])].filter(ms=>ms>now));
    if(!Number.isFinite(next))return;
    const timer=setTimeout(()=>setTick(n=>n+1),Math.max(0,Math.min(quoteLifetime,next-Date.now()+10)));
    return ()=>clearTimeout(timer);
  },[quotes,tick,ticket]);

  const groups=new Map<string,TripQuote[]>();
  for(const q of quotes){
    const key=quoteGroup(q);
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key)!.push(q);
  }
  const total=(q:TripQuote)=>q.checked&&!quoteExpired(q,now)&&q.people===people?quotePrice(q,withBag):undefined;
  const editing=editor&&quotes.some(q=>q.id===editor.id);
  const primary=quotes[0];
  function open(entry?:TripQuote){
    const source=sites.find(site=>!quotes.some(q=>quoteOrigin(site.url)===q.origin&&quoteGroup(q)===quoteGroup(primary)))??sites[0];
    version.current=JSON.stringify([quotes,bag]);
    setEditor({issue:entry?.issue,id:entry?.id??crypto.randomUUID(),seller:entry?.seller??source.name,url:entry?entry.origin??'':quoteOrigin(source.url)??'',
      product:entry?.product??primary?.product??'',policy:entry?.policy??primary?.policy??'',
      base:String(entry?.base??''),extra:String(entry?.extra??''),baggage:String(entry?.baggage??''),checked:false});
    setError('');setMessage('');
  }
  async function save(next:TripQuote[],nextBag=withBag,notice=''){
    if(blocked||lock.current)return;
    lock.current=true;setBusy(true);setError('');setMessage('');
    try{
      await onSave(next,nextBag);
      setEditor(undefined);setMessage(notice);
    }catch(reason){setError(errorText(reason));}
    finally{lock.current=false;setBusy(false);}
  }
  function submit(event:FormEvent){
    event.preventDefault();
    if(!editor||blocked)return;
    if(version.current!==JSON.stringify([quotes,bag])){
      setError('本段报价或行李条件已在其他设备更新，请取消后按最新信息重新核对。');return;
    }
    const {url,base,extra,baggage,...fields}=editor;
    const origin=quoteOrigin(url);
    if(url.trim()&&!origin){setError('请填写有效的 HTTPS 网站，或留空。');return;}
    if(!editing&&quotes.length>=20){setError('当前行程段最多保留 20 条报价，请先移除旧报价。');return;}
    const parsed=tripQuote.safeParse({...fields,people,origin,base:number(base),extra:number(extra),baggage:flight?number(baggage):0,at:new Date().toISOString()});
    if(!parsed.success){setError('请核对商品、退改和金额，勿填写证件、账号、订单号或链接等私人信息。');return;}
    const q=parsed.data;
    if(q.checked&&(!date||quotePrice(q,withBag)===undefined||unknownTerms.test(q.product)||unknownTerms.test(q.policy))){
      setError('缺少日期、价格或条款时，请取消勾选核对，先存为待核对。没有附加费请明确填 0。');return;
    }
    if(quotes.some(item=>item.id!==q.id&&quoteGroup(item)===quoteGroup(q)&&
      (item.seller===q.seller||(item.origin&&item.origin===q.origin)))){
      setError('同一来源已有这一组报价，请在原记录上更新价格。');return;
    }
    const next=editing?quotes.map(item=>item.id===q.id?q:item):[...quotes,q];
    void save(next,withBag,q.issue?'已记录'+q.issue+'，暂不计入预算。':q.checked?'已保存原站核对结果。':'已保存为待核对，暂不计入预算。');
  }
  async function copy(){
    try{await navigator.clipboard.writeText(criteria+(flight?(withBag?' · 托运 1 件 20 kg':' · 无托运'):''));setMessage('已复制本段查询条件。');}
    catch{setMessage('请直接选取上方查询条件复制。');}
  }
  function handoff(q:TripQuote){
    if(rail)return sites[0].url;
    if(!q.origin||quoteOrigin(q.origin)!==q.origin)return;
    return sites.find(site=>quoteOrigin(site.url)===q.origin)?.url??q.origin;
  }
  function link(url:string,label:string){
    return <a className="tq-link" href={url} target="_blank" rel="noopener noreferrer" onClick={()=>setMessage('请在原站确认价格和余量。购票后请导入或关联原订单。')}>{uiText(label)}<Icon name="external" size={14}/></a>;
  }
  function patch(fields:Partial<Editor>){
    setEditor(old=>old&&{...old,checked:false,...fields});setError('');setMessage('');
  }
  function price(field:'base'|'extra'|'baggage',label:string,placeholder:string){
    return <label>{uiText(label)}<input type="number" min="0" max="10000000" step=".01" inputMode="decimal" placeholder={uiText(placeholder)} value={editor?.[field]??''} onChange={e=>patch({[field]:e.target.value})}/></label>;
  }

  return <section className="trip-paper tq-box" aria-label={uiText('比价购票')}>
    <header className="tq-row"><h2>{uiText('比价购票')}</h2><button className="trip-text" type="button" onClick={onBack} disabled={busy}>{uiText('返回行程')}</button></header>
    <div className="tq-row"><span className="tq-query">{criteria}
      {flight&&<label className="tq-check"><input type="checkbox" checked={bag} disabled={blocked||!!editor}
        onChange={e=>void save(quotes,e.target.checked)}/>{uiText('托运一件 20 kg')}</label>}</span>
      <button type="button" className="trip-text" onClick={()=>void copy()}><Icon name="copy" size={14}/>{uiText('复制条件')}</button></div>
    {live&&stay&&!hotelLocation(stay.city)?<form className="tq-editor" onSubmit={e=>{
      e.preventDefault();
      if(!active||blocked||editor)return;
      const city=String(new FormData(e.currentTarget).get('city')??'').trim();
      if(!hotelLocation(city))return setInvalid(true);
      setInvalid(false);setReplacement(city);
    }}>
      <p role="status">{uiText('未识别住宿城市。此处仅调整本次查价，保留日期、人数和房间数。')}</p>
      <div className="tq-actions">
        <label>{uiText('入住城市')}<input name="city" required maxLength={64} placeholder={uiText('例如京都或京都四条')} disabled={blocked||!!editor}/></label>
        <button type="submit" className="button tq-primary" disabled={blocked||!!editor}>{uiText('查酒店与房价')}</button>
      </div>
      {invalid&&<p role="alert">{uiText('请填写支持的城市名，可在城市后加商圈。')}</p>}
    </form>:live?<LiveQuotes key={JSON.stringify([queryFor(plan,index),plan.preferences?.direct,stay,people])} plan={comparison} index={index} data={data} active={active} disabled={blocked||!!editor} onSplit={onSplit}/>:
      ticket&&<TicketInfo ticket={ticket}/>}
    {replacement&&<button type="button" className="trip-text" disabled={blocked||!!editor} onClick={()=>setReplacement('')}>{uiText('重新填写本次查价城市')}</button>}
    <details className="tq-links" open={!live||undefined}>
      <summary>{live?uiText('其他查价与购票网站'):uiText('在平台查询')}</summary>
      <div className="tq-sites">
        {sites.map(site=><div className="tq-site" key={site.url}>
          {link(site.url,site.name)}
          <small>{site.prefill?uiText('带入')+site.prefill:new URL(site.url).hostname}</small>
        </div>)}
      </div>
      <p className="tq-note">{rail?uiText('铁路购票和候补请使用 12306。'):uiText('仅提供跳转的网站不计入自动比价。')}{uiText('打开网站不会下单，请在原站核对日期、余量和退改条件。')}</p>
    </details>
    <div className="tq-row">
      <span className="tq-note">{uiText('手动报价按全员人民币总额比较')}</span>
      {!editor&&<button type="button" className="button tq-primary" disabled={blocked||quotes.length>=20} onClick={()=>open()}><Icon name="plus" size={14}/>{uiText('添加报价')}</button>}
    </div>
    {editor&&<form className="tq-editor" onSubmit={submit}>
      <fieldset disabled={blocked}>
        <legend>{editing?uiText('重新核对报价'):uiText('添加报价')} · {people}{uiText(' 人合计')}</legend>
        <label>{uiText('粘贴单条报价辅助识别')}<input value="" onChange={()=>setMessage('可在此粘贴内容，或直接在下方填写金额。')} placeholder={uiText('粘贴人民币含税总价，原文不会保存')} onPaste={e=>{
            e.preventDefault();
            const raw=e.clipboardData.getData('text/plain');
            const base=raw.length<=4096?draftPrice(raw):undefined;
            patch({base:base??''});setMessage(base?'已填入候选金额，请检查是否为全员含税总价。':'未识别出单一总价，请手工填写。');
          }}/>
        </label>
        <div className="tq-fields">
          <label>{uiText('报价来源')}<select value={sites.some(site=>quoteOrigin(site.url)===editor.url)?editor.url:''} onChange={e=>{
            const site=sites.find(s=>quoteOrigin(s.url)===e.target.value);
            patch({issue:undefined,seller:site?.name??'',url:e.target.value,base:'',extra:'',baggage:''});
          }}>{sites.map(site=><option key={site.url} value={quoteOrigin(site.url)}>{site.name}</option>)}<option value="">{uiText('其他网站')}</option></select></label>
          <label>{uiText('卖家名称')}<input required maxLength={80} value={editor.seller} placeholder={uiText('按原站名称填写')} onChange={e=>patch({seller:e.target.value})}/></label>
          {!rail&&<label>{uiText('网址（仅保留域名）')}<input value={editor.url} inputMode="url" maxLength={2048} placeholder={uiText('可选 · https://')} onChange={e=>patch({url:e.target.value})}/></label>}
        </div>
        <div className="tq-fields">
          <label>{uiText('商品及规格')}<input required value={editor.product} maxLength={100} placeholder={hints[mode]??uiText('服务项目和规格')} onChange={e=>patch({product:e.target.value})}/></label>
          <label>{uiText('退改条件')}<input required value={editor.policy} maxLength={100} placeholder={uiText('如不可退改、免费取消截止时间')} onChange={e=>patch({policy:e.target.value})}/></label>
        </div>
        <div className="tq-fields">
          {price('base','全员含税价（元）','只填数字')}
          {price('extra','另付必要费用（元）','没有填 0')}
          {flight&&price('baggage','一件托运增价（元）','已含填 0')}
        </div>
        <small>{uiText('按全员总价填，已含费用不重复计算。商品和退改文字完全一致才同组，未知金额留空待核对。')}</small>
        <label>{uiText('原站情况')}<select value={editor.issue??''} onChange={e=>patch({issue:quoteIssues.find(v=>v===e.target.value)})}>
          <option value="">{uiText('可以核对或暂不确定')}</option>{quoteIssues.map(v=><option key={v}>{v}</option>)}
        </select></label>
        <label className="tq-check"><input type="checkbox" disabled={!!editor.issue} checked={editor.checked} onChange={e=>patch({checked:e.target.checked})}/>{uiText('刚在原站核对过上述条款、费用和足够余量')}</label>
        <div className="tq-row">
          <button type="button" className="trip-text" onClick={()=>{setEditor(undefined);setError('');setMessage('');}}>{uiText('取消')}</button>
          <button type="submit" className="button tq-primary">{editor.issue?uiText('保存原站情况'):editor.checked?uiText('保存已核对报价'):uiText('保存待核对')}</button>
        </div>
      </fieldset>
    </form>}
    {error&&<p role="alert">{uiText(error)}</p>}
    {message&&<p className="tq-message" role="status">{uiText(message)}</p>}
    {[...groups.values()].map((items,index)=>{
      const first=items[0];
      const best=first.people===people?bestQuoteTotal(items,withBag):undefined;
      const ordered=[...items].sort((a,b)=>(total(a)??Infinity)-(total(b)??Infinity));
      const runnerUp=ordered[1]&&total(ordered[1]);
      return <section className="tq-group" key={quoteGroup(first)}>
        <header className="tq-row">
          <h3>{first.product} · {first.people}{uiText(' 人')}</h3>
          {!index?<small>{uiText('当前预算组')}</small>:<button type="button" className="trip-text" disabled={blocked||!!editor} onClick={()=>void save([...items,...quotes.filter(q=>!items.includes(q))])}>{uiText('按这组计入预算')}</button>}
        </header>
        <p className="tq-note">{first.policy}</p>
        <p className="tq-message">{best===undefined?uiText('暂无完整且已核对的报价。'):runnerUp===undefined?uiText('仅一份已核对的完整报价。'):runnerUp===best?uiText('多个来源同价，最低 ')+money(best)+'。':
          ordered[0].seller+uiText(' 在本组已核对报价中最低，比第二家省 ')+money(Math.round((runnerUp-best)*100)/100)+'。'}</p>
        {ordered.map(q=>{
          const url=handoff(q),amount=quotePrice(q,withBag),verified=total(q)!==undefined;
          return <article key={q.id} className="tq-offer">
            <div className="tq-row"><strong>{q.seller}</strong><strong className={verified&&amount===best?'tq-best':''}>{q.issue??(amount===undefined?uiText('待核价'):money(amount))}</strong></div>
            <p className="tq-note">{q.base!==null?uiText('含税 ')+money(q.base):uiText('含税价未知')} · {q.extra===null?uiText('附加费待核对'):uiText('附加费 ')+money(q.extra)}{withBag&&(' · '+(q.baggage===null?uiText('托运待核对'):q.baggage===0?uiText('含托运'):uiText('托运 ')+money(q.baggage)))}</p>
            <p className="tq-note">{time(q.at)} · {quoteExpired(q,now)?uiText('已过期，请重新核价'):verified?uiText('本人已核对'):q.issue?uiText('当前不能计入比价'):uiText('待核对')}{url&&' · '+new URL(url).hostname}</p>
            <div className="tq-actions">
              {url&&link(url,rail?'去 12306':verified?'去原站购买':'去原站核价')}
              <button type="button" className="trip-text" disabled={blocked||!!editor} onClick={()=>open(q)}>{uiText('更新核价')}</button>
              <button type="button" className="trip-text" disabled={blocked||!!editor} onClick={()=>{if(window.confirm(uiText('移除「{0}」这条报价？',q.seller)))void save(quotes.filter(item=>item.id!==q.id));}}>{uiText('移除')}</button>
            </div>
          </article>;
        })}
      </section>;
    })}
    <footer className="tq-row">
      <span className="tq-note">{uiText('手填报价保留 30 分钟，过期需重新核价。')}{quotes.length>=20?uiText('报价已满 20 条。'):''}</span>
      <button type="button" className="trip-text" onClick={onOrders} disabled={busy}>{uiText('查看订单')}<Icon name="chevron" size={14}/></button>
    </footer>
  </section>;
}
