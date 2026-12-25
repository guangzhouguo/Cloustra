import type {UwDocumentEdit,UwDocumentPoint} from '../shared/uw-documents';
export interface DocumentPen {width:number;style:'uniform'|'pressure';smoothing?:number}
export const defaultDocumentPen:DocumentPen={width:2,style:'pressure',smoothing:.45};
/** Causal smoothing: suppress tiny hand jitter, but follow fast movement closely.
 * Page-space distances keep the result independent of document zoom. */
export function smoothInkPoint(previous:UwDocumentPoint,point:UwDocumentPoint,size:{width:number;height:number},pen:DocumentPen):UwDocumentPoint {
  const amount=Math.max(0,Math.min(.8,pen.smoothing??0));
  if(!amount)return {...point};
  const distance=Math.hypot((point.x-previous.x)*size.width,(point.y-previous.y)*size.height);
  const alpha=1-amount+amount*.8*Math.min(1,distance/Math.max(2,pen.width*4));
  const blend=(a:number,b:number)=>a+(b-a)*alpha;
  return {x:blend(previous.x,point.x),y:blend(previous.y,point.y),
    ...(point.width===undefined?{}:{width:blend(previous.width??point.width,point.width)})};
}
/** Pressure-less devices report 0.5 while down; retain a useful width on release. */
export function inkPoint(point:UwDocumentPoint,pen:DocumentPen,pressure:number,pointerType:string):UwDocumentPoint {
  const force=pointerType==='pen'&&Number.isFinite(pressure)&&pressure>0?Math.min(1,pressure):.5;
  return {...point,width:pen.width*(pen.style==='pressure'?.25+.75*force:1)};
}
/** Apply short entry/exit tapers in page units, independent of screen zoom. */
export function taperedInk(points:UwDocumentPoint[],width:number,height:number,pen:DocumentPen):UwDocumentPoint[] {
  if(pen.style==='uniform'||points.length<2)return points.map(p=>({...p}));
  const distances=[0];for(let i=1;i<points.length;i++)distances.push(distances[i-1]+Math.hypot((points[i].x-points[i-1].x)*width,(points[i].y-points[i-1].y)*height));
  const length=distances.at(-1)!;
  return points.map((p,i)=>({...p,width:Math.max(.1,(p.width??pen.width)*Math.min(1,.35+distances[i]/(pen.width*2),.35+(length-distances[i])/(pen.width*2)))}));
}
/** Filled disks and connecting quads match the PDF worker; all geometry is in page units. */
export function inkPath(edit:UwDocumentEdit,width:number,height:number):string {
  const points=(edit.points??[]).map(p=>({x:p.x*width,y:p.y*height,r:(p.width??edit.strokeWidth??2)/2}));
  return points.map((p,i)=>{
    let d=`M${p.x-p.r},${p.y}a${p.r},${p.r} 0 1 0 ${p.r*2},0a${p.r},${p.r} 0 1 0 ${-p.r*2},0Z`;
    const q=points[i+1];if(!q)return d;
    const length=Math.hypot(q.x-p.x,q.y-p.y);if(!length)return d;
    const nx=-(q.y-p.y)/length,ny=(q.x-p.x)/length;
    d+=`M${p.x+nx*p.r},${p.y+ny*p.r}L${q.x+nx*q.r},${q.y+ny*q.r}L${q.x-nx*q.r},${q.y-ny*q.r}L${p.x-nx*p.r},${p.y-ny*p.r}Z`;
    return d;
  }).join('');
}

/** Time-based 1€ filter in PDF points (Casiez et al., https://gery.casiez.net/1euro/).
 * Coordinates are filtered once on input; pressure has its own bounded response. */
export class DocumentInkFilter {
  private previous:UwDocumentPoint;private raw:UwDocumentPoint;private velocity={x:0,y:0};
  constructor(start:UwDocumentPoint,private size:{width:number;height:number},private pen:DocumentPen,private time:number){this.previous={...start};this.raw={...start};}
  sample(point:UwDocumentPoint,time:number):UwDocumentPoint {
    const dt=Math.max(1/240,Math.min(1/30,(time-this.time)/1000));this.time=time;
    const amount=Math.max(0,Math.min(.8,this.pen.smoothing??0));
    const alpha=(cutoff:number)=>1/(1+1/(2*Math.PI*cutoff*dt));
    const derivativeAlpha=alpha(1);
    for(const axis of ['x','y'] as const){const scale=axis==='x'?this.size.width:this.size.height;const speed=(point[axis]-this.raw[axis])*scale/dt;this.velocity[axis]+=derivativeAlpha*(speed-this.velocity[axis]);}
    const cutoff=1+(1-amount)*10+.04*Math.hypot(this.velocity.x,this.velocity.y);
    const a=amount?alpha(cutoff):1;
    const result:UwDocumentPoint={x:this.previous.x+a*(point.x-this.previous.x),y:this.previous.y+a*(point.y-this.previous.y)};
    if(point.width!==undefined){
      const previous=this.previous.width??point.width,delta=point.width-previous;
      const change=Math.abs(delta)<=this.pen.width*.02?0:Math.max(-this.pen.width*.08*dt*120,Math.min(this.pen.width*.08*dt*120,delta*(1-Math.exp(-35*dt))));
      result.width=this.pen.style==='uniform'?point.width:previous+change;
    }
    this.raw={...point};this.previous=result;return {...result};
  }
}

/** Simplify only at commit, preserving pressure extrema, endpoints and short spans. */
export function simplifyInk(points:UwDocumentPoint[],size:{width:number;height:number},width:number):UwDocumentPoint[] {
  if(points.length<100)return points;
  const keep=new Set([0,points.length-1]),stack=[[0,points.length-1]];
  while(stack.length){
    const [a,b]=stack.pop()!;if(b-a<2)continue;
    const p=points[a],q=points[b],dx=(q.x-p.x)*size.width,dy=(q.y-p.y)*size.height,length=dx*dx+dy*dy;
    let worst=1,index=-1;
    for(let i=a+1;i<b;i++){
      const r=points[i],x=(r.x-p.x)*size.width,y=(r.y-p.y)*size.height,t=length?Math.max(0,Math.min(1,(x*dx+y*dy)/length)):0;
      const error=Math.max(Math.hypot(x-t*dx,y-t*dy)/.15,Math.abs((r.width??width)-((p.width??width)+t*((q.width??width)-(p.width??width))))/Math.max(.02,width*.02));
      if(error>worst){worst=error;index=i;}
    }
    if(index<0&&length>16)index=Math.floor((a+b)/2);
    if(index>=0){keep.add(index);stack.push([a,index],[index,b]);}
  }
  return [...keep].sort((a,b)=>a-b).map(i=>points[i]);
}
