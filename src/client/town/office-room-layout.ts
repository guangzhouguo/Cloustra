import {helixX,ROOM_STEP,type RoomLayout} from '../../shared/town-room-layout';

const clamp=(value:number,min:number,max:number)=>Math.max(min,Math.min(max,value));
export const officeTop=18;
export const roomGap=6;
// Give the two tracks a small vertical offset. Even the second room in a row
// is visibly below a newly prepended room, without reflowing existing rows.
const stagger=4;

export function officeMetrics(width:number){
 const slim=width<448,pairs=width>=582?2:1;
 const gap=pairs===2?clamp(Math.round(width*.094-29),34,90):clamp(Math.round(width*.125-11),44,74);
 const margin=clamp(Math.floor(width*.017),12,24);
 const gutter=pairs===2?clamp(Math.round(width*.071-24),24,68):0;
 const cardWidth=slim?clamp(width-30,1,291):Math.min(228,Math.floor((width-margin*2-gutter-gap*pairs)/(2*pairs)));
 const span=2*cardWidth+gap+gutter;
 const axes=pairs===2?[Math.round((width-span)/2),Math.round((width+span)/2)]:[Math.round(width/2)];
 const shape=cardWidth<174?'portrait':cardWidth<216?'compact':'regular';
 const height=shape==='portrait'?114:shape==='compact'?76:82;
 const step=slim?height+14:shape==='portrait'?69:52;
 return {width,slim,pairs,axes,gap,shape,cardWidth,height,step,travel:Math.max(1,width-cardWidth-14)};
}
export type OfficeMetrics=ReturnType<typeof officeMetrics>;
export type OfficePoint={left:number;top:number};
export type OfficeLink={axis:number;side:number;edge:number;center:number};

/** Map consecutive positions to the two tracks, interpolating between them for
 * free placements. Shared coordinates stay in host units across all breakpoints. */
function project(phase:number,{pairs,step}:OfficeMetrics){
 if(pairs===1)return Math.round(phase*step);
 const row=Math.floor(phase/2),within=phase-row*2;
 return Math.round(row*step+(within<=1?within*stagger:stagger+(within-1)*(step-stagger)));
}

function worldPhase(y:number,m:OfficeMetrics){
 // The original room starts near the middle even when it stands alone.
 return y/ROOM_STEP-(m.pairs-1);
}

export function officeDrop(point:OfficePoint,m:OfficeMetrics,origin:number,shift:number){
 const pixels=point.top-officeTop-shift+project(worldPhase(origin,m),m);
 const row=Math.floor(pixels/m.step),within=pixels-row*m.step;
 const phase=m.pairs===1?pixels/m.step:row*2+(within<=stagger?within/stagger:1+(within-stagger)/(m.step-stagger));
 return {
  x:clamp((point.left-7)/m.travel,0,1),
  y:clamp(Math.round((phase+m.pairs-1)*ROOM_STEP),origin,100000000),
 };
}

/** Side, track and curve phase belong to a world coordinate, never to an
 * index in a growing list. Resolve overlaps from the bottom upwards so a new
 * room can only add space above existing rooms, including manual placements. */
export function officeRoomPoints(ids:string[],positions:RoomLayout,origin:number,m:OfficeMetrics,filtering:boolean){
 const {width,slim,pairs,axes,gap,cardWidth,height,travel}=m;
 const ordered=ids.slice().sort((a,b)=>positions[a].y-positions[b].y);
 const points=new Map<string,OfficePoint>(),links=new Map<string,OfficeLink>();
 const lower:OfficePoint[]=[];
 const start=filtering?0:project(worldPhase(origin,m),m);
 let bottom=0,shift=0,highest=Infinity;
 for(let i=ordered.length-1;i>=0;i--){
  const id=ordered[i],pos=positions[id];
  const automatic=filtering||Math.abs(pos.x-helixX(pos.y))<1e-8;
  const phase=filtering?i:worldPhase(pos.y,m);
  const slot=Math.floor(Math.round(phase)/pairs);
  // Read alternate rows in opposite directions so four consecutive rooms
  // trace a loop. The first room stays on an inner column as the map grows.
  const pair=Math.round(phase)-slot*pairs,side=slot%2===0?-1:1;
  const axis=axes[side===-1?pair:pairs-1-pair];
  const indent=gap/2+Math.round(Math.cos(Math.PI*(slot-.5)/2)*gap*.092);
  const center=(width-cardWidth)/2;
  const lane=slim?center+side*4:axis+side*indent-(side===-1?cardWidth:0);
  const left=Math.round(!automatic?7+pos.x*travel:filtering&&ordered.length===1?center:lane);
  let top=Math.min(officeTop+project(phase,m)-start,highest-(automatic?1:0));
  while(lower.length&&lower[0].top>=top+height+roomGap)lower.shift();
  for(const other of lower){
   if(Math.abs(left-other.left)<cardWidth+roomGap)top=Math.min(top,other.top-height-roomGap);
  }
  const point={left,top};
  points.set(id,point);
  lower.push(point);
  if(automatic&&!slim)links.set(id,{axis,side,edge:left+(side<0?cardWidth:0),center:top+height/2});
  highest=top;
  shift=Math.max(shift,officeTop-top);
  bottom=Math.max(bottom,top+height);
 }
 if(shift){
  for(const point of points.values())point.top+=shift;
  for(const link of links.values())link.center+=shift;
 }
 return {ordered,points,links,bottom:bottom+shift+28,shift,head:officeTop+height/2-start+shift};
}
