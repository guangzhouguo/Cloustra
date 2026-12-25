export interface ChromeEvent {addListener(listener:(...args:any[])=>void):unknown;removeListener(listener:(...args:any[])=>void):unknown}
export interface NativePort {postMessage(value:unknown):void;disconnect():void;onMessage:ChromeEvent;onDisconnect:ChromeEvent}
/** Intentionally has no tabs.query or active-tab routing primitive. */
export interface DailyChromeApi {
 runtime:{id:string;lastError?:{message?:string};connectNative(name:string):NativePort;getManifest():{version?:string};onMessage:ChromeEvent};
 storage:{session:{get(keys:unknown):Promise<Record<string,unknown>>;set(values:Record<string,unknown>):Promise<void>}};
 tabs:{create(options:{url:string;active:boolean}):Promise<{id?:number;url?:string;title?:string;status?:string}>;get(id:number):Promise<{id?:number;url?:string;title?:string;status?:string;mutedInfo?:{muted:boolean}}>;update(id:number,options:{url?:string;muted?:boolean}):Promise<unknown>;remove(id:number):Promise<unknown>;onCreated:ChromeEvent;onRemoved:ChromeEvent;onUpdated:ChromeEvent};
 debugger:{attach(target:{tabId:number},version:string):Promise<unknown>;detach(target:{tabId:number}):Promise<unknown>;sendCommand(target:{tabId:number},method:string,params?:Record<string,unknown>):Promise<any>;onEvent:ChromeEvent;onDetach:ChromeEvent};
 search:{query(value:{tabId:number;text:string}):Promise<void>};
 webNavigation:{onCreatedNavigationTarget:ChromeEvent};
}
