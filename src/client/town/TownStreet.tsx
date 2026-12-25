import {useLayoutEffect,useMemo,useState,type RefObject} from 'react';
import {computerStorageKey} from '../computer-scope';
import type {MapBuilding,TownMapPoint} from './building-art';
import {buildingFrame,maxBuildingSize} from './town-building-geometry';
import {compactImages,sceneryImages,scenerySite} from './town-sceneries';
import type {TownScenery} from '../theme';

const clamp=(n:number,min:number,max:number)=>Math.min(max,Math.max(min,n));
type Placements=Record<string,TownMapPoint>;

// A shared host position does not identify a street. Keep pre-theme coordinates
// intact for older clients, but start every new street with its own landmarks.
function readPlacements(key:string):Placements{
 try{
  const data=JSON.parse(localStorage.getItem(key)??'{}');
  return Object.fromEntries(Object.entries<TownMapPoint>(data).filter(([,p])=>
   Number.isFinite(p?.x)&&p.x>=115&&p.x<=985&&Number.isFinite(p.y)&&p.y>=200&&p.y<=1000));
 }catch{return {};}
}

export function useStreetPositions(scenery:TownScenery,onMove?:(id:string,point:TownMapPoint)=>void){
 const key=computerStorageKey('cloustra:town-street:'+scenery);
 const [changes,setChanges]=useState<Record<string,Placements>>({});
 const stored=useMemo(()=>readPlacements(key),[key]);
 const saved=changes[key]??stored;
 function move(id:string,position:TownMapPoint){
  if(!onMove)return;
  const next={...saved,[id]:position};
  setChanges(current=>({...current,[key]:next}));
  try{localStorage.setItem(key,JSON.stringify(next));}catch{/* Keep the placement for this visit. */}
  onMove(id,position);
 }
 return {saved,move:onMove?move:undefined};
}

export function useStreetSize(svg:RefObject<SVGSVGElement|null>){
 const [size,setSize]=useState({width:1100,height:440});
 useLayoutEffect(()=>{
  const scene=svg.current;
  if(!scene)return;
  function measure(){
   const {clientWidth:width,clientHeight:height}=scene!;
   if(width&&height)setSize(old=>old.width===width&&old.height===height?old:{width,height});
  }
  measure();
  const observer=new ResizeObserver(measure);
  observer.observe(scene);
  return ()=>observer.disconnect();
 },[svg]);
 return size;
}

const portrait=(width:number,height:number)=>width<height*1.55;

type Plot={left:number;right:number;top:number;bottom:number};

// Test roofs, signs and touch areas together. If a larger building or a move
// takes a neighbour's spot, slide the neighbour to the nearest free edge.
// This correction is only for the current viewport and never writes a layout.
function fitPlot(point:TownMapPoint,radius:number,roof:number,sign:number,width:number,height:number,used:Plot[]){
 const boundX=(x:number)=>clamp(x,radius+3,width-radius-3);
 const boundY=(y:number)=>clamp(y,roof+8,height-sign-4);
 const xs=[boundX(point.x)],ys=[boundY(point.y)];
 let best:TownMapPoint|undefined,distance=Infinity;
 function tryPlace(x:number,y:number){
  const d=(x-point.x)**2+(y-point.y)**2;
  if(d>=distance||used.some(b=>x+radius+4>b.left&&x-radius-4<b.right&&y+sign+4>b.top&&y-roof-4<b.bottom))return;
  best={x,y};distance=d;
 }
 tryPlace(xs[0],ys[0]);
 if(!best){
  for(const box of used){
   xs.push(boundX(box.right+radius+5),boundX(box.left-radius-5));
   ys.push(boundY(box.bottom+roof+5),boundY(box.top-sign-5));
  }
  for(const x of xs)for(const y of ys)tryPlace(x,y);
 }
 const center=best??{x:xs[0],y:ys[0]};
 used.push({left:center.x-radius,right:center.x+radius,top:center.y-roof,bottom:center.y+sign});
 return center;
}

export function streetLayout(items:readonly MapBuilding[],width:number,height:number,saved:Placements,scenery:TownScenery,sizeOf:(id:string)=>number){
 const site=(item:MapBuilding)=>scenerySite(item.id,scenery);
 const arranged=width>=760&&!portrait(width,height)&&items.every(site);
 const columns=portrait(width,height)?4:Math.max(2,Math.floor(width/(width<355?71:88)));
 const rows=Math.max(2,Math.ceil(items.length/columns));
 const cell=width/Math.max(1,Math.ceil(items.length/rows)),block=height/rows;
 const slots=new Map<string,{x:number;y:number}>();
 // Reflow on narrow screens or with extra buildings. Vary the setbacks, but
 // keep an entire tap target and nameplate inside each plot even on phones.
 if(!arranged){
  const order=(item:MapBuilding,axis:0|1)=>site(item)?.[axis]??(axis?item.y:item.x);
  const sorted=[...items].sort((a,b)=>order(a,1)-order(b,1));
  for(let r=0;r<rows;r++){
   const row=sorted.slice(Math.round(r*items.length/rows),Math.round((r+1)*items.length/rows));
   row.sort((a,b)=>order(a,0)-order(b,0));
   row.forEach((item,i)=>{
    const wave=Math.sin(i*2.7+r*1.6);
    slots.set(item.id,{x:width*(i+.5+wave*.035)/row.length,y:block*(r+.76)+wave*Math.max(0,block-90)*.12});
   });
  }
 }
 const used:Plot[]=[];
 const maxScale=maxBuildingSize/100;
 // Reserve room for zoom on compact maps, so a larger roof or sign does not
 // displace other buildings or change the width of the scene.
 const room=(cell*.93-6)/maxScale;
 function placeBuilding(item:MapBuilding){
  const size=sizeOf(item.id);
  const frame=buildingFrame(item,size,'campus');
  const [x,y,artWidth]=site(item)??[0,0,140];
  const artScale=artWidth/(item.kind==='office'?262:246);
  const labelWidth=Math.min(174,Array.from(item.name).length*20+20);
  const sign=arranged?clamp(width/1590,.65,.93):Math.min(room/labelWidth,clamp(cell/248,.60,.82),block*.24/(26*maxScale));
  const normal=arranged?artScale*Math.min(width/1360,height/450,1.55)
   :Math.max(.1,Math.min(room/(item.kind==='office'?296:246),(block*.76-10)/maxScale/frame.height,.84));
  const scale=normal*size/100,labelScale=frame.labelScale*sign;
  const plotScale=arranged||saved[item.id]?size/100:maxScale;
  const radius=Math.max(22,(item.kind==='office'?148:123)*normal*plotScale,labelWidth/2*sign*plotScale);
  const roof=Math.max(44,frame.height*normal*plotScale);
  const left=Math.max(22,(item.kind==='office'?148:123)*scale,labelWidth/2*labelScale)+3,top=Math.max(44,frame.height*scale+8);
  const right=width-left,bottom=height-26*sign*maxScale-4;
  const place=(p:TownMapPoint)=>({x:left+(p.x-115)*(right-left)/870,y:top+(p.y-200)*(bottom-top)/800});
  const automatic=arranged?{x:x*width/1360,y:y*height/520}:slots.get(item.id)!;
  const preferred=saved[item.id]?place(saved[item.id]):{x:automatic.x,y:Math.min(automatic.y,bottom)};
  const center=fitPlot(preferred,radius,roof,26*sign*plotScale,width,height,used);
  function shift(dx:number,dy:number){
   return {
    x:clamp(Math.round(115+(center.x+dx-left)*870/(right-left)),115,985),
    y:clamp(Math.round(200+(center.y+dy-top)*800/(bottom-top)),200,1000),
   };
  }
  return {scale,labelScale,center,place,shift};
 }
 // Explicit edits take priority. The remaining sites keep their drawing order.
 const order=[...items].sort((a,b)=>Number(!!saved[b.id])-Number(!!saved[a.id]));
 const byId=new Map(order.map(item=>[item.id,placeBuilding(item)]));
 return {slot:(item:MapBuilding)=>byId.get(item.id)!,minHeight:rows*66+16*(rows-1)};
}
export type StreetSlot=ReturnType<ReturnType<typeof streetLayout>['slot']>;

export function TownStreet({width,height,scenery}:{width:number;height:number;scenery:TownScenery}){
 return <>
  <rect width={width} height={height} className="street-lawn"/>
  <image width={width} height={height} className="street-landscape" aria-hidden="true"
   pointerEvents="none" preserveAspectRatio="none" href={(portrait(width,height)?compactImages:sceneryImages)[scenery]}/>
 </>;
}
