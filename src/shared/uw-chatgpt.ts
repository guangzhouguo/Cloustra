import type {ChatGptConnection} from './chatgpt-provider.js';
export interface UwChatGptInput {requestId:string;text:string}
export interface UwChatGptMemoryInfo {mainSummarized:number;chatSummarized:number;recentMain:number;recentChat:number}
export interface UwChatGptContext {complete:boolean;note:string;revision:string;messageCount:number;includedMessageCount?:number;changedMessageCount?:number;observedAt:string;memory?:UwChatGptMemoryInfo}
export interface UwChatGptConversation {id:string;sessionId:string;title:string;createdAt:string}
export interface UwChatGptRequest {
 id:string;requestId:string;sessionId:string;text:string;reply:string;model:string;
 status:'queued'|'running'|'completed'|'failed'|'stopped';error:string|null;
 context:UwChatGptContext|null;inputTokens:number|null;outputTokens:number|null;
 createdAt:string;updatedAt:string;
 contextMode?:'incremental'|'rebuilt';
 /** External tool writes are not proof of a native ChatGPT account/model. */
 source?:'local-mcp'|'native-desktop';
 nativeDelivery?:'not-sent'|'unknown'|'accepted';
}
export interface UwChatGptView {
 native?:import('./uw-native-chat.js').NativeChatView;
 sessionId:string;requests:UwChatGptRequest[];connection:ChatGptConnection;
 context:UwChatGptContext|null;
 conversation?:UwChatGptConversation|null;
}
