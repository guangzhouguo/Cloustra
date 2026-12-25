import type {UwDocumentPoint} from '../shared/uw-documents';
/** Draw only new segments. The saved SVG/PDF uses the same disks and quads. */
export class LiveDocumentInk {
  private context:CanvasRenderingContext2D|null=null;
  private previous:UwDocumentPoint|null=null;
  constructor(private canvas:HTMLCanvasElement,private size:{width:number;height:number}){}
  begin(rect:{width:number;height:number},color:string){
    const ratio=Math.min(this.canvas.ownerDocument?.defaultView?.devicePixelRatio||window.devicePixelRatio||1,2,Math.sqrt(4_000_000/Math.max(1,rect.width*rect.height)));
    this.canvas.width=Math.max(1,Math.round(rect.width*ratio));this.canvas.height=Math.max(1,Math.round(rect.height*ratio));
    this.context=this.canvas.getContext('2d');this.previous=null;
    this.context?.setTransform(this.canvas.width/this.size.width,0,0,this.canvas.height/this.size.height,0,0);
    if(this.context)this.context.fillStyle=color;
  }
  append(points:readonly UwDocumentPoint[],fallbackWidth:number){
    const c=this.context;if(!c)return;
    for(const point of points){
      const p={x:point.x*this.size.width,y:point.y*this.size.height,r:(point.width??fallbackWidth)/2};
      c.beginPath();c.arc(p.x,p.y,p.r,0,Math.PI*2);c.fill();
      if(this.previous){
        const q={x:this.previous.x*this.size.width,y:this.previous.y*this.size.height,r:(this.previous.width??fallbackWidth)/2};
        const length=Math.hypot(p.x-q.x,p.y-q.y);
        if(length){const nx=-(p.y-q.y)/length,ny=(p.x-q.x)/length;c.beginPath();c.moveTo(q.x+nx*q.r,q.y+ny*q.r);c.lineTo(p.x+nx*p.r,p.y+ny*p.r);c.lineTo(p.x-nx*p.r,p.y-ny*p.r);c.lineTo(q.x-nx*q.r,q.y-ny*q.r);c.closePath();c.fill();}
      }
      this.previous=point;
    }
  }
  clear(){this.canvas.width=0;this.canvas.height=0;this.context=null;this.previous=null;}
}
