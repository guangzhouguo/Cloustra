import {PAINT_OVERVIEW_SCALES} from '../shared/paint';
import type {PaintOverviewScale,PaintRect,PaintRegionScale} from '../shared/paint';
export interface PaintQuality {overviewScale:PaintOverviewScale;scale:PaintRegionScale}
const key='mac-butler.paint-quality.v2';
export function readPaintQuality():PaintQuality {
 const touch=typeof window!=='undefined'&&typeof window.matchMedia==='function'&&window.matchMedia('(any-pointer:coarse)').matches;
 const defaults:PaintQuality=touch?{overviewScale:.1,scale:.5}:{overviewScale:.2,scale:1};
 try{const value=JSON.parse(localStorage.getItem(key)??localStorage.getItem('mac-butler.paint-quality.v1')??'null');return {overviewScale:PAINT_OVERVIEW_SCALES.includes(value?.overviewScale)?value.overviewScale:defaults.overviewScale,scale:[.25,.5,1].includes(value?.scale)?value.scale:defaults.scale};}
 catch{return defaults;}
}
export function savePaintQuality(value:PaintQuality){try{localStorage.setItem(key,JSON.stringify(value));}catch{/* Device preferences are optional. */}}
/** Engine documents use reduced pixels; all source rectangles stay in original pixels. */
export function paintSelection(selection:[number,number,number,number],size:{width:number;height:number},wanted:PaintRegionScale):{rect:PaintRect;scale:PaintRegionScale}{
 const clippedWidth=Math.max(1,Math.min(selection[2],size.width-Math.max(0,selection[0]))),clippedHeight=Math.max(1,Math.min(selection[3],size.height-Math.max(0,selection[1])));
 const scale=Math.min(clippedWidth,clippedHeight)<1/wanted?1:wanted,step=1/scale;
 const x=Math.max(0,Math.min(size.width-1,Math.floor(selection[0]/step)*step)),y=Math.max(0,Math.min(size.height-1,Math.floor(selection[1]/step)*step));
 const width=Math.max(1,Math.floor(Math.min(2048,selection[2],size.width-x)/step)*step),height=Math.max(1,Math.floor(Math.min(2048,selection[3],size.height-y)/step)*step);
 return {rect:{x,y,width,height},scale};
}
