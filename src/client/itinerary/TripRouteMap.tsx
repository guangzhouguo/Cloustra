import {uiText} from '../language';
import {useEffect,useRef,useState} from 'react';
import {Icon} from '../icons';
import terrain from './route-terrain.json';
import {fitRoute,mapLinks,routePlace} from './route-places';
import './trip-route-map.css';

interface Props {
  places:string[];
  variant:'mini'|'side'|'full';
  initialSegment?:number;
  onExpand:(segment:number)=>void;
  onClose:()=>void;
}

type Point={x:number;y:number};
type Box=Point&{w:number;h:number};
const modes=['transit','driving','walking'] as const;
const modeNames={transit:'公交',driving:'驾车',walking:'步行'};

function Preview({labels,height,mini}:{labels:string[];height:number;mini:boolean}){
  const ref=useRef<HTMLDivElement>(null);
  const [width,resize]=useState(320);
  const stops=labels.map(routePlace);
  const layout=fitRoute(stops,width,height);
  const visible=!!layout;
  useEffect(()=>{
    if(!ref.current||typeof ResizeObserver==='undefined')return;
    const observer=new ResizeObserver(([entry])=>{
      if(entry.contentRect.width>0)resize(Math.max(120,Math.floor(entry.contentRect.width)));
    });
    observer.observe(ref.current);
    return ()=>observer.disconnect();
  },[visible]);
  if(!layout)return <p className="trm-fallback">{uiText('本地地图未收录这些地点。')}{mini?uiText('全屏后可打开外部地图。'):uiText('可在下方选择路段，打开外部地图查找路线。')}</p>;

  // Reserve space for all pins first. Nearby stops use a shared pin instead of
  // stacked numbers. Never bridge an unknown stop with an invented route.
  const pins:(Point&{label:string;indices:number[]})[]=[];
  const segments:Point[][]=[];
  layout.points.forEach((point,index)=>{
    if(!point)return;
    const previous=layout.points[index-1];
    if(previous&&Math.hypot(previous.x-point.x,previous.y-point.y)>=24)segments.push([previous,point]);
    const nearby=pins.find(pin=>Math.hypot(point.x-pin.x,point.y-pin.y)<24);
    if(nearby)nearby.indices.push(index+1);
    else pins.push({...point,label:stops[index]!.label,indices:[index+1]});
  });
  const boxes:Box[]=pins.map(pin=>({...pin,w:24,h:24}));
  const available=(box:Box)=>box.x>=box.w/2&&box.y>=box.h/2&&box.x<=width-box.w/2&&box.y<=height-box.h/2
    &&boxes.every(b=>Math.abs(b.x-box.x)>=(b.w+box.w)/2||Math.abs(b.y-box.y)>=(b.h+box.h)/2);
  const tags=pins.map(pin=>{
    const w=pin.label.length*13+10;
    for(const [dx,dy] of [[0,-23],[0,23],[w/2+12,0],[-w/2-12,0]]){
      const box={x:Math.max(w/2,Math.min(width-w/2,pin.x+dx)),y:pin.y+dy,w,h:20};
      if(available(box)){boxes.push(box);return {...box,label:pin.label};}
    }
  });
  const towns=layout.nearby.filter(town=>{
    const box={...town,w:Math.max(66,town.label.length*12+8),h:36};
    if(!available(box)||stops.some(item=>item?.label.startsWith(town.label)))return false;
    boxes.push(box);
    return true;
  });
  return <div ref={ref} className="trm-preview">
    <svg width="100%" height={height} viewBox={'0 0 '+width+' '+height} role="img" aria-label={uiText('行程区位示意，按顺序经过 ')+labels.join('、')}>
      <g transform={'translate('+layout.tx+' '+layout.ty+') scale('+layout.scale+')'}>
        <path d={terrain.land} fill="var(--trm-land)"/>
        {layout.scale>.8&&<g transform="scale(.2)">
          <path d={terrain.urban_areas} fill="var(--trm-urban)"/>
          <path d={terrain.roads} stroke="var(--trm-road)" strokeWidth="1.6" fill="none" vectorEffect="non-scaling-stroke"/>
        </g>}
        <path d={terrain.admin_1_states_provinces_lines} stroke="var(--trm-line)" strokeWidth=".85" fill="none" vectorEffect="non-scaling-stroke"/>
        <path d={terrain.lakes} fill="var(--trm-water)"/>
        <path d={terrain.rivers_lake_centerlines} stroke="var(--trm-river)" strokeWidth="1.1" fill="none" vectorEffect="non-scaling-stroke"/>
      </g>
      {towns.map(town=><text className="trm-town" key={town.label} x={town.x} y={town.y}>{town.label}</text>)}
      {segments.map(([a,b],i)=><line key={i} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="var(--trm-route)" strokeDasharray="5 4" strokeWidth="2.5"/>)}
      {pins.map(({x,y,indices},i)=><g key={i} transform={'translate('+x+' '+y+')'}>
        <circle r="11" fill="var(--trm-route)" stroke="var(--theme-surface)" strokeWidth="2"/>
        <text className="trm-index" y=".5">{indices.length===1?indices[0]:'×'+indices.length}</text>
      </g>)}
      {tags.map((tag,i)=>tag&&<text className="trm-place" key={i} x={tag.x} y={tag.y}>{tag.label}</text>)}
    </svg>
    <small>{uiText('区位示意 · 连线仅表示顺序')}{pins.length<stops.filter(Boolean).length?uiText(' · 邻近点合并显示'):''}</small>
  </div>;
}

export default function TripRouteMap({places,variant,onExpand,onClose,initialSegment=-1}:Props){
  const mini=variant==='mini';
  const [selection,select]=useState(initialSegment);
  const [mode,setMode]=useState<typeof modes[number]>('transit');
  const index=Math.max(0,Math.min(selection,places.length-2));
  const all=selection<0||selection>=places.length-1;
  const shown=all?places:places.slice(index,index+2);
  const leg=places.slice(index,index+2);
  const links=leg.length===2&&leg.every(label=>label.trim())?mapLinks(leg[0],leg[1],mode):undefined;
  const missing=shown.filter(label=>!routePlace(label));
  const approximate=shown.filter(label=>routePlace(label)?.approximate);
  return <section className={'trm trm-'+variant} aria-label={uiText('行程地图')}>
    <header>
      {!mini&&places.length>2?<div className="trm-options">
        <button type="button" aria-pressed={all} onClick={()=>select(-1)}>{uiText('全程')}</button>
        <button type="button" aria-pressed={!all} onClick={()=>select(index)}>{uiText('分段')}</button>
      </div>:<span>{mini?uiText('附近行程'):uiText('路线概览')}</span>}
      {variant!=='full'&&<button type="button" onClick={()=>onExpand(selection)}><Icon name="expand" size={14}/>{uiText('全屏')}</button>}
      <button type="button" onClick={onClose} aria-label={variant==='full'?uiText('返回行程'):uiText('收起地图')}>{variant==='full'?uiText('返回行程'):<Icon name="close" size={15}/>}</button>
    </header>
    <Preview labels={shown} height={mini?134:variant==='side'?255:Math.max(200,Math.min(800,window.innerHeight-280))} mini={mini}/>
    {mini?(!!(missing.length||approximate.length)&&<p className="trm-hint">{uiText('部分地点未收录或仅定位到所在城市')}</p>):<div className="trm-bottom">
      {!!missing.length&&<p>{uiText('未定位 · ')}{missing.join('、')}</p>}
      {!!approximate.length&&<p>{uiText('仅显示所在城市 · ')}{approximate.join('、')}</p>}
      {places.length>1&&<div className="trm-picker">
        <select aria-label={uiText('导航路段')} value={index} onChange={e=>select(Number(e.target.value))}>
          {places.slice(1).map((to,i)=><option key={i} value={i}>{i+1}. {places[i]} → {to}</option>)}
        </select>
        <select aria-label={uiText('接驳方式')} value={mode} onChange={e=>setMode(e.target.value as typeof mode)}>
          {modes.map(key=><option value={key} key={key}>{modeNames[key]}</option>)}
        </select>
      </div>}
      {links&&<>
        <div className="trm-links">
          <a href={links.primary} target="_blank" rel="noopener noreferrer">{uiText(links.provider)}<Icon name="external" size={13}/></a>
          <a href={links.google} target="_blank" rel="noopener noreferrer">{uiText('Google 地图')}<Icon name="external" size={13}/></a>
        </div>
        <small>{uiText('点开外部地图后，会传递所选路段的两个地点。请核对实际位置和用时。')}</small>
      </>}
      <small>{uiText('底图 Natural Earth · 机场 OurAirports')}</small>
    </div>}
  </section>;
}
