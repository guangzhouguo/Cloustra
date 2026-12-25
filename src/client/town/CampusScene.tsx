import {uiText} from '../language';
import {type TownRemoval,TownMapViewport,TownMapLabel} from './TownMapViewport';
import {useTownMapEditor} from './useTownMapEditor';
import {campusHeight} from './town-building-geometry';
import {TownMapBuilding} from './TownMapBuilding';
import './campus.css';
import {ApplicationSwitchContext} from '../MobileApplicationSwitcher';
import {useContext,type ReactNode} from 'react';
import {type BuildingId} from './town-state';
import {type TownBuilding} from '../../shared/town-buildings';
import {Icon} from '../icons';
import {useTownScenery} from '../ThemeToggle';
import {TownStreet,streetLayout,useStreetPositions,useStreetSize} from './TownStreet';
import {buildingArt,withTownMarket,type TownMapPoint} from './building-art';

export function CampusScene({onEnter,management,buildings,editable=false,postOfficeEditable=true,marketPosition,marketEditable=false,onMove,onCreate,onRename,removal}:{removal?:TownRemoval;counts:Record<BuildingId,number>;onEnter:(id:BuildingId)=>void;management?:ReactNode;buildings:readonly TownBuilding[];editable?:boolean;postOfficeEditable?:boolean;marketPosition?:TownMapPoint;marketEditable?:boolean;onMove?:(id:string,position:TownMapPoint)=>void;onCreate?:()=>void;onRename?:(id:string,name:string)=>void}){
 const openMarket=useContext(ApplicationSwitchContext)?.center;
 const items=openMarket?withTownMarket(buildings,marketPosition):buildings;
 const enter=(id:BuildingId)=>id==='market'?openMarket?.():onEnter(id);
 const positions=useStreetPositions(useTownScenery(),onMove);
 const editor=useTownMapEditor(items,{editable,postOfficeEditable,marketEditable,onMove:positions.move,onRename});
 return <section className="building-navigator" aria-label={uiText('城镇建筑')}>
  <section className="town-map campus-map" aria-label={uiText('城镇地图')}>
   <TownMapViewport editor={editor} removal={removal} navigation={<h2>{uiText('建筑')}</h2>} tools={<>
    {onCreate&&<button type="button" data-ui="create-building" aria-label={uiText('新建建筑')} disabled={!editable} onClick={onCreate}><Icon name="plus" size={14}/><span>{uiText('新建建筑')}</span></button>}
    {management}
   </>}>
    <StreetCanvas editor={editor} positions={positions} enter={enter}/>
   </TownMapViewport>
  </section>
 </section>;
}

function StreetCanvas({editor,positions,enter}:{
 editor:ReturnType<typeof useTownMapEditor>;positions:ReturnType<typeof useStreetPositions>;enter:(id:BuildingId)=>void;
}){
 const {width,height}=useStreetSize(editor.svg);
 const scenery=useTownScenery();
 const layout=streetLayout(editor.buildings,width,height,positions.saved,scenery,editor.sizeOf);
 return <svg ref={editor.svg} className="town-scene" style={{minHeight:layout.minHeight}} viewBox={`0 0 ${width} ${height}`} aria-label={editor.editing?uiText('编辑建筑位置、大小和名称'):uiText('点击建筑进入工作空间')}>
  <TownStreet width={width} height={height} scenery={scenery}/>
  {editor.buildings.map(item=><TownMapBuilding key={item.id} item={item} style="campus" editor={editor}
   street={layout.slot(item)}
   enter={()=>enter(item.id)} label={<TownMapLabel name={item.name} office={item.kind==='office'}/>}>
   <image className="town-building-art" href={buildingArt(item)} x={item.kind==='office'?-148:-123} y={47-campusHeight(item)} width={item.kind==='office'?296:246} height={campusHeight(item)} preserveAspectRatio="xMidYMax"/>
  </TownMapBuilding>)}
 </svg>;
}
