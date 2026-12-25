import type {UwDocumentObject as Object,UwDocumentPoint as Point,UwDocumentRect as Rect} from '../shared/uw-documents';
type Size={width:number;height:number};
const clamp=(value:number,min:number,max:number)=>Math.max(min,Math.min(max,value));
export function objectBounds(object:Object,size:Size):Rect {
  if(object.rect)return object.rect;
  const points=object.points??[],pad=Math.max(object.strokeWidth??2,...points.map(point=>point.width??2))/2;
  const xs=points.map(point=>point.x),ys=points.map(point=>point.y);
  const x=clamp(Math.min(...xs)-pad/size.width,0,1),y=clamp(Math.min(...ys)-pad/size.height,0,1);
  return {x,y,width:clamp(Math.max(...xs)+pad/size.width,0,1)-x,height:clamp(Math.max(...ys)+pad/size.height,0,1)-y};
}
export function groupBounds(objects:Object[],size:Size):Rect|null {
  if(!objects.length)return null;
  const bounds=objects.map(object=>objectBounds(object,size)),x=Math.min(...bounds.map(rect=>rect.x)),y=Math.min(...bounds.map(rect=>rect.y));
  return {x,y,width:Math.max(...bounds.map(rect=>rect.x+rect.width))-x,height:Math.max(...bounds.map(rect=>rect.y+rect.height))-y};
}
export function moveObjects(objects:Object[],dx:number,dy:number,size:Size):Object[] {
  const bounds=groupBounds(objects,size);if(!bounds)return objects;
  dx=clamp(dx,-bounds.x,1-bounds.x-bounds.width);dy=clamp(dy,-bounds.y,1-bounds.y-bounds.height);
  return objects.map(object=>({...object,...(object.rect?{rect:{...object.rect,x:clamp(object.rect.x+dx,0,1-object.rect.width),y:clamp(object.rect.y+dy,0,1-object.rect.height)}}:{}),...(object.points?{points:object.points.map(point=>({...point,x:clamp(point.x+dx,0,1),y:clamp(point.y+dy,0,1)}))}:{})}));
}
export const inside=(point:Point,rect:Rect)=>point.x>=rect.x&&point.x<=rect.x+rect.width&&point.y>=rect.y&&point.y<=rect.y+rect.height;
const cross=(a:Point,b:Point,c:Point)=>(b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x);
function crosses(a:Point,b:Point,c:Point,d:Point):boolean {
  const ab=[cross(a,b,c),cross(a,b,d)],cd=[cross(c,d,a),cross(c,d,b)];
  return ab[0]*ab[1]<=0&&cd[0]*cd[1]<=0&&Math.max(a.x,b.x)>=Math.min(c.x,d.x)&&Math.max(c.x,d.x)>=Math.min(a.x,b.x)&&Math.max(a.y,b.y)>=Math.min(c.y,d.y)&&Math.max(c.y,d.y)>=Math.min(a.y,b.y);
}
function polygonContains(point:Point,polygon:Point[]):boolean {
  let contained=false;
  for(let i=0,j=polygon.length-1;i<polygon.length;j=i++){
    const a=polygon[i],b=polygon[j];
    if((a.y>point.y)!==(b.y>point.y)&&point.x<(b.x-a.x)*(point.y-a.y)/(b.y-a.y)+a.x)contained=!contained;
  }
  return contained;
}
export function rectanglePolygon(rect:Rect):Point[]{return [{x:rect.x,y:rect.y},{x:rect.x+rect.width,y:rect.y},{x:rect.x+rect.width,y:rect.y+rect.height},{x:rect.x,y:rect.y+rect.height}];}
export function objectInPolygon(object:Object,polygon:Point[],size:Size):boolean {
  if(polygon.length<3)return false;
  const points=object.points??rectanglePolygon(objectBounds(object,size));
  if(points.some(point=>polygonContains(point,polygon)))return true;
  if(object.rect&&polygon.some(point=>inside(point,object.rect!)))return true;
  const count=object.points?points.length-1:points.length;
  for(let i=0;i<count;i++)for(let j=0;j<polygon.length;j++)if(crosses(points[i],points[(i+1)%points.length],polygon[j],polygon[(j+1)%polygon.length]))return true;
  return false;
}
function distanceToSegment(point:Point,a:Point,b:Point):number {
  const dx=b.x-a.x,dy=b.y-a.y,length=dx*dx+dy*dy,t=length?clamp(((point.x-a.x)*dx+(point.y-a.y)*dy)/length,0,1):0;
  return Math.hypot(point.x-a.x-t*dx,point.y-a.y-t*dy);
}
function segmentsNear(a:Point,b:Point,c:Point,d:Point,radius:number):boolean {
  return crosses(a,b,c,d)||Math.min(distanceToSegment(a,c,d),distanceToSegment(b,c,d),distanceToSegment(c,a,b),distanceToSegment(d,a,b))<=radius;
}
export function eraseHits(object:Object,a:Point,b:Point,size:Size,radius:number,bounds=objectBounds(object,size)):boolean {
  const left=Math.min(a.x,b.x)-radius/size.width,top=Math.min(a.y,b.y)-radius/size.height;
  if(bounds.x>Math.max(a.x,b.x)+radius/size.width||bounds.x+bounds.width<left||bounds.y>Math.max(a.y,b.y)+radius/size.height||bounds.y+bounds.height<top)return false;
  const pixels=(point:Point)=>({x:point.x*size.width,y:point.y*size.height});
  const points=(object.points??rectanglePolygon(bounds)).map(pixels),start=pixels(a),end=pixels(b);
  if(object.rect&&(inside(a,bounds)||inside(b,bounds)))return true;
  const count=object.points?points.length-1:points.length;
  for(let i=0;i<count;i++){
    const width=object.points?Math.max(object.points[i].width??object.strokeWidth??2,object.points[i+1].width??object.strokeWidth??2)/2:0;
    if(segmentsNear(start,end,points[i],points[(i+1)%points.length],radius+width))return true;
  }
  return false;
}
