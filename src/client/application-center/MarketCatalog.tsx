import {uiText} from '../language';
import {OfficeComponents,officeMatch} from './OfficeComponents';
import {useState,type ReactNode} from 'react';
import {MarketAppIcon} from './MarketAppIcon';
import {Icon} from '../icons';
import type {ApplicationPins} from './plugin-preferences';
import type {ApplicationManagerState} from './use-application-manager';
import type {ApplicationPlugin} from './plugin';

const categories=['全部','个人','办公','沟通','工具'] as const;
type Category=typeof categories[number];
const personal=new Set(['itinerary','collections','ledger','reminders','claims','yearbook','douyin']);
const office=new Set(['word','excel','pdf','spaces','onlyoffice']);
const communication=new Set(['mail','conference']);
const catalogOrder=new Map(['word','excel','pdf','files','browser','itinerary','collections','ledger','reminders','claims','yearbook','douyin','mail','conference','spaces','script','onlyoffice','paint'].map((id,index)=>[id,index]));

function categoryOf(id:string):Category {
 if(personal.has(id))return '个人';
 if(office.has(id))return '办公';
 return communication.has(id)?'沟通':'工具';
}

type PinButton=(app:ApplicationPlugin,pending:boolean)=>ReactNode;
function ToolCard({plugin,featured=false,ready,manager,pinButton,onLaunch}:{plugin:ApplicationPlugin;featured?:boolean;ready:boolean;manager:ApplicationManagerState;pinButton:PinButton;onLaunch:(plugin:ApplicationPlugin)=>void}){
 const installed=manager.installed(plugin.id);
 const pending=manager.operation?.id===plugin.id?manager.operation:null;
 const action=pending?uiText(pending.label)+(pending.percent===undefined?'':' '+pending.percent+'%'):installed?'打开':manager.installLabel(plugin.id);
 return <article data-tool={plugin.id} aria-label={uiText(plugin.name)} className={featured?'market-pin':'market-row'} data-pinnable={installed||undefined}>
  <h3 aria-label={uiText(plugin.name)}><button type="button" className="market-launch" aria-label={uiText('{0}{1}',uiText(action),uiText(plugin.name))} disabled={!!pending||(!installed&&manager.busy)||(installed&&!plugin.worksOffline&&!ready)} onClick={()=>onLaunch(plugin)}>
   {featured&&['word','excel','pdf'].includes(plugin.id)?<span className="market-folio" aria-hidden="true"><i/><b>{plugin.mark}</b></span>:
    <MarketAppIcon app={plugin}/>}
   <strong className="market-app-name">{uiText(plugin.name)}</strong>
   {featured&&<span className="market-open" aria-hidden="true"><Icon name="external" size={14}/></span>}
   {!installed&&<span className="market-install" aria-hidden="true">{uiText(action)}</span>}
  </button></h3>
  {installed&&pinButton(plugin,!!pending)}
 </article>;
}

export function MarketCatalog({query,cards,pins,pinButton,ready,manager,onLaunch,recent,launchers}:{
 query:string;cards:ApplicationPlugin[];pins:ApplicationPins;pinButton:PinButton;ready:boolean;manager:ApplicationManagerState;
 onLaunch:(plugin:ApplicationPlugin)=>void;recent:ReactNode;launchers?:(query:string,empty:ReactNode)=>ReactNode;
}){
 const [category,setCategory]=useState<Category>('全部'),[pane,setPane]=useState<'catalog'|'recent'>('catalog');
 const searching=Boolean(query.trim());
 const showPins=!searching&&category==='全部';
 const pinned=showPins?[...pins.ids].map(id=>cards.find(p=>p.id===id)).filter((p):p is ApplicationPlugin=>!!p&&manager.installed(p.id)):[];
 const components=!!query.trim()&&(officeMatch(query,'office')||officeMatch(query,'kit'));
 const visible=cards.filter(p=>searching||(showPins?!pinned.includes(p):categoryOf(p.id)===category))
  .sort((a,b)=>(catalogOrder.get(a.id)??catalogOrder.size)-(catalogOrder.get(b.id)??catalogOrder.size));
 const emptySearch=searching&&!components&&!visible.length&&<p role="status" className="market-empty">{uiText('没有找到匹配的应用。')}</p>;
 return <>
  {showPins&&<section className="market-pins" aria-label={uiText('已固定')}>
   <header className="market-section-head"><h2>{pinned.length?uiText('已固定'):uiText('还没有固定应用')}</h2><span className="market-pin-hint">{uiText('点图钉可固定到应用中心')}</span></header>
   {pinned.length>0&&<div className="market-pin-grid">{pinned.map(p=><ToolCard key={p.id} plugin={p} featured ready={ready} manager={manager} pinButton={pinButton} onLaunch={onLaunch}/>)}</div>}
  </section>}
  <div className="market-browse" data-pane={pane} data-searching={searching}>
   {!searching&&<div className="market-pane-choice" role="group" aria-label={uiText('浏览内容')}>
    <button type="button" aria-pressed={pane==='catalog'} onClick={()=>setPane('catalog')}>{uiText('更多应用')}</button>
    <button type="button" aria-pressed={pane==='recent'} onClick={()=>setPane('recent')}>{uiText('最近文件')}</button>
   </div>}
   <section className="market-catalog" aria-label={searching?uiText('搜索结果'):uiText('更多应用')}>
    <header className="market-section-head"><h2>{searching?uiText('搜索结果'):uiText('更多应用')}</h2>
     {!searching&&<div className="market-categories" role="group" aria-label={uiText('应用分类')}>{categories.map(item=><button type="button" key={item} aria-pressed={item===category} onClick={()=>setCategory(item)}>{uiText(item)}</button>)}</div>}
    </header>
    {components&&<OfficeComponents query={query}/>}
    <div className="market-app-grid">{visible.map(p=><ToolCard key={p.id} plugin={p} ready={ready} manager={manager} pinButton={pinButton} onLaunch={onLaunch}/>)}</div>
    {!searching&&!visible.length&&<p role="status" className="market-empty">{category==='全部'?uiText('其他应用会显示在这里。'):uiText('这个分类暂无应用。')}</p>}
    {(searching||category==='全部')&&(launchers?launchers(query,emptySearch):emptySearch)}
   </section>
   <aside className="market-files" hidden={searching}>{recent}</aside>
  </div>
 </>;
}
