import {uiText} from '../language';
import {useState} from 'react';
import type {TripPlan} from '../../shared/trip-plan';
import {guideHighlights,unsafeNote} from './guide-extract';
import {guideSites,guideTopics} from './guide-search';
import {Icon} from '../icons';
import './trip-guides.css';

type Props={plan:TripPlan;disabled:boolean;onAsk?:(text:string)=>void};
// Keep the search local until a link is followed. No platform scripts, previews,
// referrers or automatic model submissions. Only take user-reviewed suggestions.
export function TripGuides({plan,disabled,onAsk}:Props){
  const topics=guideTopics(plan);
  const [custom,edit]=useState<string>(),[copied,show]=useState(''),[note,write]=useState('');
  const keyword=custom??topics[0]??'';
  const sites=guideSites(keyword);
  const [excerpt,paste]=useState('');
  const highlights=guideHighlights(excerpt);
  const unsafe=unsafeNote(note);
  const combine=(text:string)=>[note.trim(),text].filter(Boolean).join('。\n');
  function change(v:string){edit(v);show('');}
  async function copy(){
    try{await navigator.clipboard.writeText(keyword.trim());show('已复制，可粘贴到平台应用内搜索。');}
    catch{show('请选中上方搜索词手动复制。');}
  }
  return <details className="tg-guides">
    <summary>{uiText('找路线攻略')}<span>{uiText('小红书 · 抖音等')}</span></summary>
    <div className="tg-content">
      {!!topics.length&&<div className="tg-topics" aria-label={uiText('推荐搜索词')}>
        {topics.map(t=><button key={t} type="button" aria-pressed={keyword===t} disabled={disabled} onClick={()=>change(t)}>{t}</button>)}
      </div>}
      <div className="tg-input">
        <input aria-label={uiText('攻略搜索词')} placeholder={uiText('输入城市和攻略主题')} value={keyword} maxLength={48} disabled={disabled} onChange={e=>change(e.target.value)}/>
        <button type="button" className="trip-text" disabled={!sites.length||disabled} onClick={()=>void copy()}>{uiText('复制搜索词')}</button>
      </div>
      {!sites.length&&keyword.trim()&&<small role="alert">{uiText('请只写地点和主题，去掉链接、长数字或特殊符号。')}</small>}
      <div className="tg-sites">
        {!disabled&&sites.map(site=><a key={site.name} href={site.url} rel="noopener noreferrer" target="_blank">{site.name}<Icon name="external" size={13}/></a>)}
      </div>
      <small>{uiText('点击后仅将上方搜索词带到所选平台。若遇到登录或验证，可复制到对应应用搜索。攻略中的价格和时刻仅供参考。')}</small>
      {copied&&<small role="status">{copied}</small>}
      {onAsk&&<details className="tg-note">
        <summary>{uiText('用攻略调整这套方案')}</summary>
        <div className="tg-excerpt">
          <textarea aria-label={uiText('公开攻略摘录')} placeholder={uiText('可粘贴公开攻略文字，在本机提取交通、路线、预约和时间要点。')} disabled={disabled}
            rows={2} maxLength={5000} value={excerpt} onChange={e=>paste(e.target.value)}/>
          {!!excerpt.trim()&&<>
            <small>{highlights.length?uiText('点选要保留的句子，加入下方要点。'):uiText('未提取到可用的路线信息，可在下方自行填写。')}{uiText('原文不会发送。')}<button type="button" className="trip-text" disabled={disabled} onClick={()=>paste('')}>{uiText('清除原文')}</button></small>
            {highlights.map(h=><button type="button" key={h.text} disabled={disabled||note.includes(h.text)||combine(h.text).length>360}
              onClick={()=>write(combine(h.text))}><b>{note.includes(h.text)?uiText('已加入'):h.label}</b> {h.text}</button>)}
            {highlights.some(h=>!note.includes(h.text)&&combine(h.text).length>360)&&<small>{uiText('要点最多 360 字，请精简后再添加。')}</small>}
          </>}
        </div>
        <textarea aria-label={uiText('想参考的攻略要点')} placeholder={uiText('写下想采纳的安排，例如去程留半天逛老街，返程改走高铁。')} disabled={disabled} value={note} rows={2} maxLength={360} onChange={e=>write(e.target.value)}/>
        {unsafe?<small role="alert">{uiText('请只填写路线要点，去掉链接、联系方式、敏感信息和无关指令。')}</small>:
          <small>{uiText('仅填入小舱的调整框，核对后再发送。不会读取站外内容。')}</small>}
        <button className="trip-text" type="button" disabled={disabled||unsafe||!note.trim()} onClick={()=>{
          onAsk('请保留当前行程的人数、日期、预算和已有订单。参考我摘录的攻略要点调整路线，遇到冲突请提示。票价、时刻和库存仍需重新查询。\n攻略要点：'+note.trim());
        }}>{uiText('带入小舱调整')}</button>
      </details>}
    </div>
  </details>;
}
