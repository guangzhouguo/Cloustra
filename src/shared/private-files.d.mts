import type {Stats} from 'node:fs';
export const powershell:string;
export function windowsScript(script:string,options?:{input?:string|Buffer;env?:Record<string,string>;timeout?:number}):string;
export function primePrivatePaths(paths:string[]):void;
export function secureDirectory(path:string):void;
export function privatePath(path:string,info?:Stats):boolean;
export function syncDirectory(path:string):void;
export function windowsScriptAsync(script:string,options?:{env?:Record<string,string>;timeout?:number}):Promise<string>;
