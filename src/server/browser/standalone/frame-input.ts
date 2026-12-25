import type {Frame} from 'playwright-core';
import {browserError} from '../network.js';
type Point={x:number;y:number};
/** Resolve through every owner frame before sending native input. Positive
 * axis-aligned scaling is supported; ambiguous transforms must not misclick. */
export function framePointMapper(frame:Frame){
 let transform:Promise<{x:number;y:number;sx:number;sy:number}>|undefined;
 return async(point:Point)=>{
  transform??=(async()=>{
   let current:Frame|null=frame,p=point,x=0,y=0,sx=1,sy=1;
   while(current?.parentFrame()){
    const element=await current.frameElement();
    try{
     await element.scrollIntoViewIfNeeded();
     const box=await element.evaluate((node:HTMLElement,p)=>{
      for(let ancestor:Element|null=node;ancestor;){const style=getComputedStyle(ancestor);if(style.rotate&&style.rotate!=='none'&&!/^0(?:deg|rad|turn)?$/.test(style.rotate))throw Error('unsupported frame rotation');if(style.scale&&style.scale!=='none'&&style.scale.split(/\s+/).some(v=>!(Number(v)>0)))throw Error('unsupported frame scale');if(style.transform!=='none'){const matrix=new DOMMatrixReadOnly(style.transform);if(!matrix.is2D||matrix.a<=0||matrix.d<=0||Math.abs(matrix.b)>1e-6||Math.abs(matrix.c)>1e-6)throw Error('unsupported frame transform');}const root=ancestor.getRootNode();ancestor=ancestor.parentElement??(root instanceof ShadowRoot?root.host:null);}
      const r=node.getBoundingClientRect();if(!r.width||!r.height||!node.offsetWidth||!node.offsetHeight)throw Error('hidden frame');
      const sx=r.width/node.offsetWidth,sy=r.height/node.offsetHeight,x=r.x+node.clientLeft*sx,y=r.y+node.clientTop*sy;
      let hit=document.elementFromPoint(x+p.x*sx,y+p.y*sy);for(const root of (()=>{const roots:ShadowRoot[]=[];for(let r=node.getRootNode();r instanceof ShadowRoot;r=r.host.getRootNode())roots.unshift(r);return roots;})()){if(hit!==root.host)break;hit=root.elementFromPoint(x+p.x*sx,y+p.y*sy);}if(hit!==node)throw Error('covered frame');
      return {x,y,sx,sy};
     },p);
     p={x:box.x+p.x*box.sx,y:box.y+p.y*box.sy};x=box.x+x*box.sx;y=box.y+y*box.sy;sx*=box.sx;sy*=box.sy;
    }catch{throw browserError('嵌入区域被遮挡或带有暂不支持的旋转，请先恢复页面后操作。',409);}finally{await element.dispose();}
    current=current.parentFrame();
   }
   return {x,y,sx,sy};
  })();
  const t=await transform;return {x:t.x+point.x*t.sx,y:t.y+point.y*t.sy};
 };
}
