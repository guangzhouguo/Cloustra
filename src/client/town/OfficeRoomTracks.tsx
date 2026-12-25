import type {OfficeLink,OfficeMetrics} from './office-room-layout';

/** Repeat a single period rather than generating a path proportional to the
 * height of a potentially very tall or sparsely populated building. */
export function OfficeRoomTracks({prefix,metrics,links,head}:{
 prefix:string;metrics:OfficeMetrics;links:Map<string,OfficeLink>;head:number;
}){
 const {gap,axes,step,width}=metrics;
 const amplitude=gap*.302;
 const wave=(a:number)=>'M'+a+' 0 c0 '+step*.73+' '+(-2*a)+' '+step*1.27+' '+(-2*a)+' '+step*2+' s'+2*a+' '+step*1.27+' '+2*a+' '+step*2;
 return <svg className="town-room-trails" width="100%" height="100%" aria-hidden="true">
  <defs><pattern id={prefix+'-trail'} y={(head+step/2)%(4*step)} width={width} height={step*4} patternUnits="userSpaceOnUse">
   {axes.map(axis=><g key={axis} transform={'translate('+axis+')'}>
    <path d={wave(-amplitude)}/><path d={wave(amplitude)}/>
   </g>)}
  </pattern></defs>
  <rect width="100%" height="100%" fill={'url(#'+prefix+'-trail)'}/>
  {Array.from(links,([id,{axis,side,edge,center}])=>{
   const x=axis+side*amplitude*Math.abs(Math.cos(Math.PI*((center-head)/step-.5)/2));
   return <g key={id}>
    <line x1={edge} y1={center} x2={x} y2={center}/>
    <circle cx={x} cy={center} r={gap<50?2.65:3.35}/>
   </g>;
  })}
 </svg>;
}
