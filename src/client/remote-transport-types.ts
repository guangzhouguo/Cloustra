export interface TransferOptions {
 /** Local presentation only; never added to the wire request. */
 displayThreadId?:string;
 signal?:AbortSignal;
 resumeId?:string;
 /** Retain verified download ranges in the bounded, revocable disk cache. */
 retainDownload?:boolean;
 onUploadProgress?:import('./upload-transport').UploadProgressListener;
 onProgress?:(confirmedBytes:number,totalBytes:number)=>void;
 onTransport?:(transport:'websocket'|'https'|'direct')=>void;
}
export interface RemoteFile {
 name:string;
 mime:string;
 size:number;
 version:string;
 stream:ReadableStream<Uint8Array>;
 cancel(reason?:unknown):Promise<void>;
}

export interface VerificationSocket {
 readyState:number;
 send(value:string):void;
 close():void;
 onopen:(()=>void)|null;
 onmessage:((event:{data:string|Record<string,unknown>})=>void)|null;
 onclose:((event:{code:number})=>void)|null;
 onerror:(()=>void)|null;
}
export interface BrowserDataSocket {
 readyState:number;
 send(value:string):void;
 close():void;
 onopen:(()=>void)|null;
 onmessage:((event:{data:Uint8Array|string})=>void)|null;
 onclose:((event:{code:number})=>void)|null;
 onerror:(()=>void)|null;
}
