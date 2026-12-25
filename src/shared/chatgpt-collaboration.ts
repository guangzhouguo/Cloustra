export interface ChatGptChoice {mode:'chat'|'work';transport:'handoff'|'workspace'}
export interface ChatGptCapabilities {version:1;handoff:true;localMcp:true;workspace:boolean;workspaceLabel:string|null;canConfigure?:boolean;mcpConfig?:{mcpServers:Record<string,{command:string;args:string[]}>}}
export interface ChatGptResult {text:string;sourceUrl:string|null;artifacts:{label:string;url:string}[];origin:'manual'|'mcp';digest:string;receivedAt:number}
export interface ChatGptJob extends ChatGptChoice {
 id:string;status:'prepared'|'waiting'|'dispatching'|'unknown'|'received'|'cancelled';
 objective:string;instruction:string;createdAt:number;startedAt:number|null;finishedAt:number|null;expiresAt:number;
 prompt:string;conversationUrl:string|null;runId:string|null;remoteStatus:string|null;error:string|null;
 result:ChatGptResult|null;events:{at:number;message:string}[];
}
