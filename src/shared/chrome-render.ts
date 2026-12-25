export const CHROME_RENDER_LIMITS={frameBytes:1024*1024,chunkBytes:128*1024,minSide:240,maxWidth:1280,maxHeight:1920,frames:2,fps:10,idleMs:45000,reads:4,gesturePoints:512,gestureMs:15000} as const;
export type ChromeRenderMode='local'|'full';
export interface ChromeRenderScope {tabId:string;documentId:string;leaseId:string;viewId:string}
export interface ChromeViewState {mode:ChromeRenderMode;viewId:string;documentId:string;leaseId:string;lastSeq:number}
export interface ChromeRenderFrame {frameId:string;viewportId:string;width:number;height:number;scrollX:number;scrollY:number;size:number;mime:'image/jpeg'}
export interface ChromeRenderChunk {frameId:string;offset:number;data:string;nextOffset?:number}
export const CHROME_RENDER_KEYS=['Enter','Tab','Shift+Tab','Space','Backspace','Delete','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Escape','Home','End','PageUp','PageDown','ControlOrMeta+A'] as const;
export type ChromeRenderAction={kind:'gesture';points:{x:number;y:number}[]}|{kind:'click'|'pointerDown'|'pointerMove'|'pointerUp';x:number;y:number}|{kind:'pointerCancel'}|{kind:'wheel';deltaX:number;deltaY:number}|{kind:'text';value:string}|{kind:'key';key:typeof CHROME_RENDER_KEYS[number]}|{kind:'navigate';url:string}|{kind:'back'|'forward'|'reload'}|{kind:'viewport';width:number;height:number};
export interface ChromeRenderCommand extends ChromeRenderScope {requestId:string;seq:number;viewportId?:string;frameId?:string;action:ChromeRenderAction}
export type ChromeRenderInput=ChromeRenderCommand|{requestId:string;commands:ChromeRenderCommand[]};
export interface ChromeRenderModeRequest {tabId:string;documentId:string;leaseId:string;viewId?:string;requestId:string;mode:ChromeRenderMode;width:number;height:number}
