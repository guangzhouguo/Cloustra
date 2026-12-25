import type {PaintOverview,PaintSource,PaintRegionScale,PaintOverviewScale} from '../shared/paint';
import {MAX_PAINT_OVERVIEW_SIDE} from '../shared/paint';
import {apiGet,apiImage} from './api';
import {isPaintEnginePath} from './paint-package';

export interface RegionPreview {source:PaintSource;meta:PaintOverview;rgba:Uint8Array;width:number;height:number}
export interface RegionView {version:1;toolKey?:string;cursorVisible?:boolean;seq:number;error:string|null;marker:string|null;selection:[number,number,number,number]|null;camera:[number,number,number]|null;screen:[number,number,number,number]|null}
type RegionWindow=Window & typeof globalThis & {macButlerRegionVersion?:number;macButlerRegionInput?:{seq:number;json:string;rgba?:Uint8Array};macButlerRegionOutput?:string};
const viewScales=new WeakMap<HTMLIFrameElement,{marker:string;scale:PaintRegionScale}>();
function windowFor(frame:HTMLIFrameElement):RegionWindow {
 const win=frame.contentWindow as RegionWindow|null;
 if(!win||win.location.origin!==location.origin||!isPaintEnginePath(win.location.pathname)||win.macButlerRegionVersion!==1)throw Error('请刷新后打开新版画布。');
 return win;
}
export function readRegionView(frame:HTMLIFrameElement):RegionView|null {
 const raw=windowFor(frame).macButlerRegionOutput;if(!raw||raw.length>8192)return null;
 try{const value=JSON.parse(raw) as RegionView;if(value.version!==1||!Number.isSafeInteger(value.seq))return null;
  const applied=viewScales.get(frame),scale=applied&&applied.marker===value.marker?applied.scale:1;
  if(scale!==1){if(value.camera)value.camera=[value.camera[0]/scale,value.camera[1]/scale,value.camera[2]*scale];if(value.selection)value.selection=value.selection.map(n=>Math.round(n/scale)) as RegionView['selection'];}
  return value;
 }catch{return null;}
}
async function sendInput(frame:HTMLIFrameElement,data:object,rgba?:Uint8Array,signal?:AbortSignal):Promise<void>{
 const win=windowFor(frame),seq=(win.macButlerRegionInput?.seq??0)+1;
 win.macButlerRegionInput={seq,json:JSON.stringify(data),rgba:rgba?new win.Uint8Array(rgba):undefined};
 win.dispatchEvent(new win.Event('mac-butler-region'));
 const end=Date.now()+5000;
 while(Date.now()<end){
  signal?.throwIfAborted();const result=readRegionView(frame);
  if(result?.seq===seq){if(result.error)throw Error(result.error);return;}
  await new Promise(resolve=>setTimeout(resolve,30));
 }
 throw Error('画布暂未响应，请重试。');
}
// Layout, region and tool transitions share one acknowledged native channel.
const requests=new WeakMap<HTMLIFrameElement,Promise<void>>();
function input(frame:HTMLIFrameElement,data:object,rgba?:Uint8Array,signal?:AbortSignal):Promise<void>{
 const previous=requests.get(frame)??Promise.resolve();
 const next=previous.catch(()=>{}).then(()=>{signal?.throwIfAborted();return sendInput(frame,data,rgba,signal);});
 requests.set(frame,next);return next;
}
export const selectPaintTool=(frame:HTMLIFrameElement,tool:'brush'|'eraser'|'hand',settings=false)=>input(frame,{kind:'tool',tool,settings});
export const setPaintCursor=(frame:HTMLIFrameElement,visible:boolean)=>input(frame,{kind:'cursor',visible});
export const setPaintPanels=(frame:HTMLIFrameElement,panels:boolean)=>input(frame,{kind:'layout',panels});
export const clearRegionView=async(frame:HTMLIFrameElement)=>{await input(frame,{kind:'clear'});viewScales.delete(frame);};
export const regionSelectMode=(frame:HTMLIFrameElement,marker:string,selecting:boolean)=>input(frame,{kind:'mode',marker,selecting});
export async function configureRegionView(frame:HTMLIFrameElement,preview:RegionPreview,marker:string,origin:[number,number],overviewOnly:boolean,selecting:boolean,camera:RegionView['camera'],signal?:AbortSignal,scale:PaintRegionScale=1){
 await input(frame,{kind:'configure',marker,size:[Math.ceil(preview.meta.width*scale),Math.ceil(preview.meta.height*scale)],origin:origin.map(n=>Math.floor(n*scale)),preview:[preview.width,preview.height],overview_only:overviewOnly,selecting,camera:camera?[camera[0]*scale,camera[1]*scale,Math.min(128,camera[2]/scale)]:null},preview.rgba,signal);
 viewScales.set(frame,{marker,scale});
 // The engine reports screen geometry only once the named document is active.
 const end=Date.now()+15000;
 while(Date.now()<end){signal?.throwIfAborted();const v=readRegionView(frame);if(v?.marker===marker&&v.screen)return;await new Promise(resolve=>setTimeout(resolve,40));}
 throw Error('图像尚未打开，请稍后重试。');
}
export async function loadRegionPreview(source:PaintSource,signal?:AbortSignal,overviewScale:PaintOverviewScale=.1):Promise<RegionPreview>{
 const meta=await apiGet<PaintOverview>('/api/paint/source?live=1&source='+encodeURIComponent(JSON.stringify(source))+'&overviewScale='+overviewScale,signal,30000),blob=await apiImage(meta.overviewUrl,signal,60000),url=URL.createObjectURL(blob);
 try{
  const image=new Image();image.src=url;await image.decode();signal?.throwIfAborted();
  if(!image.naturalWidth||!image.naturalHeight||image.naturalWidth>MAX_PAINT_OVERVIEW_SIDE||image.naturalHeight>MAX_PAINT_OVERVIEW_SIDE)throw Error('总览尺寸不正确。');
  const canvas=document.createElement('canvas');canvas.width=image.naturalWidth;canvas.height=image.naturalHeight;
  const ctx=canvas.getContext('2d');if(!ctx)throw Error('无法打开总览。');ctx.drawImage(image,0,0);
  return {source:meta.source??source,meta,width:canvas.width,height:canvas.height,rgba:new Uint8Array(ctx.getImageData(0,0,canvas.width,canvas.height).data)};
 }finally{URL.revokeObjectURL(url);}
}
export async function overviewPlaceholder(marker:string):Promise<File>{
 const canvas=document.createElement('canvas');canvas.width=canvas.height=1;
 const blob=await new Promise<Blob>((resolve,reject)=>canvas.toBlob(value=>value?resolve(value):reject(Error('无法打开总览。')),'image/png'));
 return new File([blob],`总览--${marker}.png`,{type:'image/png'});
}

/** The active PSD contains its own reference pixels. Cut a transparent hole in
 * its backdrop so semi-transparent original/paint pixels are not drawn twice. */
export function layeredRegionBackdrop(preview:RegionPreview,rect:import('../shared/paint').PaintRect):RegionPreview {
 if(!preview.meta.layered)return preview;
 const rgba=new Uint8Array(preview.rgba),sx=preview.width/preview.meta.width,sy=preview.height/preview.meta.height;
 const left=Math.max(0,Math.floor(rect.x*sx)),right=Math.min(preview.width,Math.ceil((rect.x+rect.width)*sx));
 const top=Math.max(0,Math.floor(rect.y*sy)),bottom=Math.min(preview.height,Math.ceil((rect.y+rect.height)*sy));
 for(let y=top;y<bottom;y++)rgba.fill(0,(y*preview.width+left)*4,(y*preview.width+right)*4);
 return {...preview,rgba};
}
