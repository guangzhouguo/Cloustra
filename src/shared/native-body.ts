import type {NativeActivity,SessionItem,SessionTurn} from './types.js';

export interface NativeCursor {epoch:string;seq:number}
export type NativeChange =
 | {kind:'reset';items:SessionItem[];status?:SessionTurn['status'];phase?:NativeActivity['phase']}
 | {kind:'activity';phase:NativeActivity['phase']}
 | {kind:'turn';status:SessionTurn['status']}
 | {kind:'item';item:SessionItem}
 | {kind:'append';id:string;from:number;text:string;timestamp?:string};

export type NativeFrame=NativeCursor & NativeChange & {threadId:string;turnId:string};
export interface NativeWatch {after?:NativeCursor;receive:(frame:NativeFrame)=>void}
