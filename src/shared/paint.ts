export const PAINT_ACCEPT='.png,.jpg,.jpeg,.webp,.gif,.bmp,.tif,.tiff,.psd,.psb,.pcraft,.ora,.svg';
export const MAX_PAINT_BYTES=50*1024*1024;
export function isPaintFilename(name:string):boolean{return PAINT_ACCEPT.split(',').includes('.'+name.split('.').pop()?.toLowerCase());}
export interface PaintComputerEntry {name:string;path:string;directory:boolean;size:number|null}
export interface PaintComputerPage {path:string;parent:string|null;items:PaintComputerEntry[];nextOffset:number|null}
export type PaintSource={path:string}|{paintId:string}|{threadId:string;documentId:string;revision:number};
export interface PaintLibraryEntry {id:string;name:string;width?:number;height?:number;revision:string;updatedAt:string;source:{paintId:string};format:string;size:number;downloadUrl:string;thumbnailUrl?:string;sourcePath?:string;syncsOriginal:boolean;member?:boolean;note?:string;unavailable?:boolean;layered?:boolean}
export interface PaintRect {x:number;y:number;width:number;height:number}
export type PaintFormat='png'|'jpeg'|'webp';
export interface PaintOverview {name:string;width:number;height:number;revision:string;overviewUrl:string;source?:PaintSource;syncsOriginal?:boolean;format?:PaintFormat;note?:string;layered?:boolean}
export type PaintRegionScale=0.25|0.5|1;
export type PaintOverviewSize=256|512|1024;
export interface PaintRegion {id:string;name:string;imageUrl:string;rect:PaintRect;syncsOriginal?:boolean;scale?:PaintRegionScale;pixelWidth?:number;pixelHeight?:number;layered?:boolean}
export interface PaintComposite {name:string;path:string;document?:import('./uw-documents.js').UwDocument;entry?:PaintLibraryEntry;note?:string;source?:PaintSource;revision?:string;syncsOriginal?:boolean;format?:PaintFormat;backupPath?:string;unchanged?:boolean}
export function isRegionFilename(name:string):boolean{return /\.(png|jpe?g|webp)$/i.test(name);}

export type PaintOverviewScale=.1|.2|.3|.4|.5|.6|.7|.8|.9|1;
export const PAINT_OVERVIEW_SCALES:readonly PaintOverviewScale[]=[.1,.2,.3,.4,.5,.6,.7,.8,.9,1];
export const MAX_PAINT_OVERVIEW_SIDE=2048;
/** Display-only texture, independently bounded from the original and edit region. */
export function paintOverviewDimensions(original:{width:number;height:number},scale:PaintOverviewScale){
 const ratio=Math.min(scale,MAX_PAINT_OVERVIEW_SIDE/Math.max(original.width,original.height));
 return {width:Math.max(1,Math.round(original.width*ratio)),height:Math.max(1,Math.round(original.height*ratio)),ratio,limited:ratio<scale};
}
