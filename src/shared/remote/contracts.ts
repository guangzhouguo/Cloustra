import {z} from 'zod';

/** Transport data only. Authentication and headers never belong to a call. */
export interface RemoteCall {operation:string;params:Record<string,string>;query:Record<string,string>;body?:unknown;requestId?:string}
export interface RemoteJsonResult {status:number;body:unknown}
export interface RemoteContract {
 operation:string;method:'GET'|'POST'|'PUT'|'DELETE';path:string;
 params:z.ZodType;query:z.ZodType;body:z.ZodType;
 bodyKind:'none'|'json'|'binary';bodyLimit:number;responseKind:'json'|'file';
 mutation:'read'|'idempotent'|'receipt'|'non-replayable';
 /** Domain receipts preserve their business IDs; ledger writes use envelope requestId. */
 receiptOwner:'none'|'domain'|'ledger';timeoutMs:number;
}
export const noFields=z.object({}).strict();
export const noBody=z.undefined();
export const routeId=z.string().min(1).max(4096).regex(/^[^/\\%\u0000-\u001f\u007f]+$/u);
export const idParams=z.object({id:routeId}).strict();
export const uuidParams=z.object({id:z.string().uuid()}).strict();
export function contract(operation:string,method:RemoteContract['method'],path:string,options:Partial<Omit<RemoteContract,'operation'|'method'|'path'>>={}):RemoteContract {
 const mutation=options.mutation??(method==='GET'?'read':'non-replayable');
 return {receiptOwner:mutation==='read'?'none':'ledger',operation,method,path,params:noFields,query:noFields,body:noBody,bodyKind:method==='GET'?'none':'json',bodyLimit:method==='GET'?0:512*1024,responseKind:'json',mutation:method==='GET'?'read':'non-replayable',timeoutMs:30_000,...options};
}
