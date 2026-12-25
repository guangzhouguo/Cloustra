import {uiText} from '../language';
import {type TownRemoval,TownMapViewport} from './TownMapViewport';
import {useTownMapEditor} from './useTownMapEditor';
import {TownMapBuilding} from './TownMapBuilding';
import {useInterfaceTheme} from '../ThemeToggle';
import {COMMUNITY_HALL_ID} from './workspace-buildings';
import {CampusScene} from './CampusScene';
import {useContext,useId} from 'react';
import {ApplicationSwitchContext} from '../MobileApplicationSwitcher';
import {buildingArt,withTownMarket} from './building-art';
import {type BuildingId} from './town-state';
import {isSystemBuilding,type TownBuilding,type TownBuildingKind} from '../../shared/town-buildings';
function Tree({x,y,small=false}:{x:number;y:number;small?:boolean}){return <g transform={`translate(${x} ${y}) scale(${small?0.7:1})`}><ellipse cy="8" rx="19" ry="8" fill="#527c5320"/><path d="M0 2v-25" stroke="#a58a60" strokeWidth="5"/><circle cy="-27" r="18" fill="#9dbf93"/><circle cx="-7" cy="-32" r="12" fill="#b5cda0"/></g>;}
function Building({kind,color}:{kind:TownBuildingKind;color:string}){
 const tall=kind==='office',h=tall?130:75;
 return <g className="town-building-art">
  <ellipse cx="12" cy="40" rx="105" ry="30" fill="#536c6420"/>
  <path d={`M-70 0L15 35L90 0V${-h}L15 ${-h+35}L-70 ${-h}Z`} fill="#f7f4e9"/>
  <path d={`M15 35L90 0V${-h}L15 ${-h+35}Z`} fill="#d4dfd7"/>
  <path d={`M-70 ${-h}L5 ${-h-35}L90 ${-h}L15 ${-h+35}Z`} fill={color}/>
  <path d={`M-60 ${-h-1}L5 ${-h-26}L80 ${-h-1}L15 ${-h+26}Z`} fill="#ffffff26"/>
  {Array.from({length:tall?4:2},(_,row)=>[0,1,2].map(col=><g key={`${row}-${col}`}><path d={`M${-57+col*22} ${-h+19+row*27+col*9}l13 5v17l-13-5Z`} fill={row===1&&col===1?'#edd396':'#93b9b7'}/><path d={`M${27+col*20} ${-h+44+row*27-col*9}l12-5v17l-12 5Z`} fill="#87aaa6"/></g>))}
  <path d="M-13 24V-7L3 0v31Z" fill="#657b76"/>
  {kind==='research'&&<><path d={`M-15 ${-h-3}a25 25 0 0 1 50 0Z`} fill="#dbe7ee"/><path d={`M10 ${-h-30}v-13`} stroke="#6f8da4" strokeWidth="3"/><circle cx="10" cy={-h-44} r="4" fill="#e8c078"/></>}
  {kind==='school'&&<><path d={`M5 ${-h-20}v-50`} stroke="#90745e" strokeWidth="3"/><path d={`M7 ${-h-70}l25 9-25 8Z`} fill="#daac73"/></>}
  {kind==='library'&&<path d={`M-35 ${-h-4}l22-10 28 11-22 9Z M-35 ${-h-4}v7l28 11v-8 M15 ${-h-3}v7l-22 10`} fill="#efe2bf" stroke="#dbcba7" strokeWidth="2"/>}
  {kind==='post-office'&&<g aria-hidden="true"><path d="M-38 -106l43-17 47 19-43 18Z" fill="#fff4df" stroke="#815c4c" strokeWidth="2"/><path d="M-38 -106l45 3 45-1M-38 -106l47 20 43-18" fill="none" stroke="#b47b68" strokeWidth="2"/><rect x="28" y="-27" width="44" height="20" rx="4" fill="#f8edcf"/><text x="50" y="-13" textAnchor="middle" fontSize="11" fontWeight="700" fill="#805b48">POST</text></g>}
  {kind==='office'&&<path d={`M-15 ${-h-11}l20-8 36 15-20 8Z`} fill="#c4dacf"/>}
 </g>;
}
export function TownScene(props:Parameters<typeof OriginalTownScene>[0]){
 const design=useInterfaceTheme();
 return design==='guo'?<OriginalTownScene {...props}/>:<CampusScene key={design} {...props}/>;
}
function OriginalTownScene({counts,onEnter,buildings,editable=false,postOfficeEditable=true,marketEditable=false,marketPosition,onMove,onCreate,onRename,removal}:{management?:React.ReactNode;removal?:TownRemoval;counts:Record<BuildingId,number>;onEnter:(id:BuildingId)=>void;buildings:readonly TownBuilding[];editable?:boolean;postOfficeEditable?:boolean;marketPosition?:{x:number;y:number};marketEditable?:boolean;onMove?:(id:string,position:{x:number;y:number})=>void;onCreate?:()=>void;onRename?:(id:string,name:string)=>void}){
 const pattern=useId().replace(/:/g,'');
 const openMarket=useContext(ApplicationSwitchContext)?.center;
 const items=openMarket?withTownMarket(buildings,marketPosition):buildings;
 const editor=useTownMapEditor(items,{editable,postOfficeEditable,marketEditable,onMove,onRename});
 const {svg,height}=editor;
 return <section className="town-map" aria-label={uiText('城镇地图')}>
  <TownMapViewport editor={editor} removal={removal} tools={onCreate&&<button type="button" data-ui="create-building" aria-label={uiText('新建建筑')} disabled={!editable} onClick={onCreate}>{uiText('＋ 新建建筑')}</button>}>
   <svg ref={svg} className="town-scene" viewBox={`0 0 1100 ${height}`} style={{aspectRatio:`1100/${height}`}} aria-label={editor.editing?uiText('编辑建筑位置、大小和名称'):uiText('点击建筑进入工作空间')}>
   <defs><pattern id={pattern} width="32" height="32" patternUnits="userSpaceOnUse"><circle cx="1" cy="1" r="1" fill="#b9c9b63d"/></pattern></defs>
   <rect width="1100" height={height} fill="#f0f3e9"/><rect width="1100" height={height} fill={`url(#${pattern})`}/>
   <path d="M-60 340L440 140Q480 122 520 140L1150 390M380-40L360 195Q355 220 385 240L640 365Q670 385 650 415L510 730" fill="none" stroke="#d7ded2" strokeWidth="62" strokeLinejoin="round"/>
   <path d="M-60 340L440 140Q480 122 520 140L1150 390M380-40L360 195Q355 220 385 240L640 365Q670 385 650 415L510 730" fill="none" stroke="#fbfbf3" strokeWidth="47" strokeLinejoin="round"/>
   <path d="M-60 340L440 140Q480 122 520 140L1150 390M380-40L360 195Q355 220 385 240L640 365Q670 385 650 415L510 730" fill="none" stroke="#d8ded2" strokeWidth="2" strokeDasharray="6 12"/>
   <path d="M62 72Q120 28 202 60T250 126Q187 171 107 145T62 72" fill="#c8dfd7"/><path d="M84 81Q144 50 214 82M119 111l40 9" fill="none" stroke="#e1efea" strokeWidth="4" strokeLinecap="round"/>
   <path d="M710 524q65-46 145-4t92 90q-19 49-128 20t-109-106" fill="#dfe6c8"/>
   <ellipse cx="548" cy="311" rx="80" ry="44" fill="#dfe7d5"/><ellipse cx="548" cy="311" rx="50" ry="27" fill="#f9f8eb"/><ellipse cx="548" cy="307" rx="29" ry="16" fill="#bdd8d4"/><ellipse cx="548" cy="303" rx="23" ry="12" fill="#d5e8e2"/>
   {[[80,215],[128,190],[220,65],[247,72],[564,92],[593,78],[865,110],[907,129],[1020,245],[1050,267],[1007,476],[1008,518],[941,592],[710,589],[747,610],[325,551],[291,575],[200,557],[83,523],[56,480],[125,340],[570,491],[617,524]].map(([x,y],i)=><Tree key={i} x={x} y={y} small={i%3===0}/>)}
   <g aria-hidden="true" fill="#9cab95" fontSize="13" letterSpacing="4"><text x="433" y="290" transform="rotate(26 433 290)">{uiText('云 舱 大 道')}</text><text x="774" y="587">{uiText('慢下来，想清楚，再出发')}</text></g>
   {editor.buildings.map(item=><TownMapBuilding key={item.id} item={item} style="original" editor={editor}
     enter={()=>item.kind==='market'?openMarket?.():onEnter(item.id)} label={
      <g className="map-pin">
       <path className="town-name-hit" d="M-88 78h176"/>
       <rect x="-88" y="52" width="176" height="53" rx="14" fill="#ffffffed" stroke="#dce3d5"/>
       <text x="0" y="75" textAnchor="middle" fontWeight="650" fontSize={isSystemBuilding(item.id)&&item.name.length>12?15:17} fill="#30483d">{!isSystemBuilding(item.id)&&item.name.length>9?item.name.slice(0,9)+'…':item.name}</text>
       <text x="0" y="94" textAnchor="middle" fontSize="11" fill="#778579">{item.kind==='market'?uiText('应用中心'):item.id===COMMUNITY_HALL_ID?uiText('消息与好友'):item.kind==='post-office'?uiText('邮箱账号房间'):item.id==='archive'?uiText('{0} 条已归档会话',counts[item.id]):uiText('{0} 个主题房间', counts[item.id])}{!editor.editing?uiText(' · 点击进入'):editor.canRename(item)?uiText(' · 点此改名'):null}</text>
      </g>
     }>
      {item.kind==='market'?<image className="town-building-art" href={buildingArt(item)} x="-100" y="-123" width="200" height="158"/>:<Building kind={item.kind} color={item.color}/>}
   </TownMapBuilding>)}
  </svg>
  </TownMapViewport>
  <footer className="town-map-legend"><span><i/>{uiText(' 项目与文件来自当前主机')}</span><span>{editor.editing?uiText('点选调整大小 · 方向键微调位置'):uiText('点击建筑进入')}</span></footer>
 </section>;
}
