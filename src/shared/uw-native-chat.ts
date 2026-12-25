export type NativeChatSelection={kind:'existing';threadId:string}|{kind:'new-work'}|{kind:'new-chat'};
/** Receipt identity is per message; App/native conversation identity is stable. */
export const nativeMessageMarker=(requestId:string)=>`【UW 消息回执 ${requestId}】`;
export const matchesNativeRequest=(text:string,requestId:string)=>[nativeMessageMarker(requestId),`【UW 讨论 ${requestId}】`].some(marker=>text.startsWith(marker+'\n'));
export interface NativeMainCursor {version:1;entries:Array<{id:string;hash:string}>}
export interface NativeChatTurn {id:string;text:string;reply:string;status:string;startedAt:number;truncated:boolean}
export interface NativeChatView {
 available:boolean;canRecover?:boolean;reason:string;choices:Array<{id:string;title:string}>;
 threadId:string|null;title:string;mode:'existing'|'work'|'chat'|null;canCreateWork:boolean;canCreateChat?:boolean;
 history:NativeChatTurn[];hasMore:boolean;busy:boolean;
}
export interface NativeChatState {
 selection:NativeChatSelection;threadId:string|null;title:string;mode:'existing'|'work'|'chat';
 history:NativeChatTurn[];cursor:string|null;hasMore:boolean;busy:boolean;
 recovery?:{threadId:string;cursor:string;history:NativeChatTurn[]};recoveryError?:string;
 mainHashes:string[];mainCursor?:NativeMainCursor;catchupCursor?:string|null;
 pending?:{requestId:string;phase:'preparing'|'sending'|'accepted';mainHashes:string[];mainCursor?:NativeMainCursor;clientThreadId?:string};
}
