export interface WordProjectionBlock {id:string;text:string;editable:boolean;align:string;heading:boolean;spans:Array<{text:string;bold?:boolean;italic?:boolean;color?:string}>}
export type WordProjectionLayout={type:'paragraph';id:string}|{type:'table';rows:string[][][]};
export interface WordProjection {fileId:string;name:string;revision:string;blocks:WordProjectionBlock[];layout:WordProjectionLayout[];responseDelayMs?:number}
export interface WordProjectionUnchanged {unchanged:true;revision:string}
export interface WordProjectionEdit {targetId:string;beforeHash:string;start:number;deleteCount:number;insertText:string}
export interface WordProjectionRequest {requestId:string;operations:WordProjectionEdit[]}
