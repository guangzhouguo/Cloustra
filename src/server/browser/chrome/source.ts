import type {ChromeBrowserService} from './service.js';
import type {DailyChromeCommand,DailyChromeEvent} from '../../../shared/daily-chrome.js';
/** The HTTP/direct domain consumes this surface, never a Playwright Page. */
export type ChromeBrowserBackend=Pick<ChromeBrowserService,'restore'|'list'|'open'|'closeTab'|'takeover'|'command'|'commandBatch'|'snapshot'|'updates'|'resource'|'renderMode'|'renderNext'|'renderFrame'|'renderPresented'|'renderInput'|'renderPause'|'close'>&{websiteFill?:(owner:import('../../../shared/chrome-browser.js').BrowserOwner,input:import('../../../shared/website-fill.js').FillRequest,guard:()=>void)=>Promise<unknown>;selectSource?:(owner:import('../../../shared/chrome-browser.js').BrowserOwner,input:{source:'default'|'standalone';requestId:string},guard?:()=>void)=>Promise<{source:'default'|'standalone'}>;stream?:(owner:import('../../../shared/chrome-browser.js').BrowserOwner,scope:import('../../../shared/browser-stream.js').BrowserStreamScope,guard:()=>void)=>import('../stream/session.js').BrowserStreamReader;media?:(owner:import('../../../shared/chrome-browser.js').BrowserOwner,input:import('../../../shared/remote/chrome-media.js').ChromeMediaRequest,signal:AbortSignal,guard:()=>void)=>Promise<unknown>;network?:(owner:import('../../../shared/chrome-browser.js').BrowserOwner,input:{tabId:string;documentId:string;leaseId:string;cursor:number;waitMs:number},signal:AbortSignal,guard:()=>void)=>Promise<import('../../../shared/daily-chrome-preview.js').DailyPreviewPage>}&Partial<HostInteractionPort>;
/** Desktop-only source port. Raw protocol commands never reach the remote API. */
export interface ChromeSourcePort {
 readonly state:{connected:boolean;epoch?:string;capabilities?:import('../../../shared/daily-chrome.js').DailyChromeHello['capabilities']};
 create(owner:string,input?:{url?:string;viewport?:{width:number;height:number}}):Promise<{sourceId:string;value:unknown}>;
 call(owner:string,id:string,command:DailyChromeCommand,options?:{signal?:AbortSignal;timeoutMs?:number;requestId?:string;beforeDispatch?:()=>void}):Promise<unknown>;
 onEvent(listener:(id:string,event:DailyChromeEvent)=>void):()=>void;
 onConnection(listener:()=>void):()=>void;
 releasePending(owner:string,parentId:string,sourceId:string):Promise<void>;
 adopt(owner:string,parentId:string,sourceId:string):void;
 recover(owner:string,sourceId:string,epoch:string):void;
}
export function chromeOwnerKey(owner:import('../../../shared/chrome-browser.js').BrowserOwner){return owner.kind==='local'?'local':JSON.stringify(['paired',owner.computerId,owner.sessionId,owner.origin]);}

export interface HostInteractionPort {
 interactionOpen(owner:import('../../../shared/chrome-browser.js').BrowserOwner,input:Parameters<ChromeBrowserBackend['open']>[1]&{windowId?:string},guard?:()=>void):Promise<import('../../../shared/chrome-browser.js').ChromeTabView>;
 interactionCloseWindow(owner:import('../../../shared/chrome-browser.js').BrowserOwner,input:{windowId:string;requestId:string},guard?:()=>void):Promise<{closed:boolean;matched:boolean}>;
 interactionRelease(owner:import('../../../shared/chrome-browser.js').BrowserOwner,input:{tabId:string;requestId:string;force?:boolean},guard?:()=>void):Promise<{released:true}>;
}
