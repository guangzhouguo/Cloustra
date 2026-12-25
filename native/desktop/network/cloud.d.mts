import type {Duplex} from 'node:stream';
export function openCloudStream(connection:{url:string;headers:Record<string,string>},host:string,port:number,signal?:AbortSignal):Promise<Duplex>;
export function connectCloud(connection:{url:string;headers:Record<string,string>},signal:AbortSignal,onFailure:(error:Error)=>void):Promise<{
 open(host:string,port:number,signal?:AbortSignal):Promise<Duplex>;check():void;close():void;
}>;
export function openOnlyOfficeCloudStream(connection:{url:string;headers:Record<string,string>},signal?:AbortSignal):Promise<Duplex>;
