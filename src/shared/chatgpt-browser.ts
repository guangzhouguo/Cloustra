import type {BrowserVerificationInput} from './browser.js';

export type ChatGptBrowserStage='signed-out'|'login'|'web-ready'|'checking'|'verified'|'pending'|'unavailable';
export interface ChatGptProbeView {id:string;appSessionId:string;phase:'starting'|'awaiting-continue'|'continuing'|'verified'|'unknown'}
export interface ChatGptBrowserView {generation:string;stage:ChatGptBrowserStage;canCreateChat:boolean;reason:string;probe?:ChatGptProbeView}
export type ChatGptWindowOwner={kind:'local'}|{kind:'paired';computerId:string;sessionId:string;origin:string};
export interface ChatGptLoginFrame {id:string;windowId:string;generation:string;origin:string;width:number;height:number;image:string}
export type ChatGptLoginAction=BrowserVerificationInput['action'];
export interface QualificationProbe extends ChatGptProbeView {owner:ChatGptWindowOwner;generation:string;threadId:string|null;createRequestId:string;continueRequestId:string|null;contextThread:string}
export function ordinaryProbePrompt(probeId:string,step:'create'|'continue'):string{
 return `【UW 普通 Chat 连接验证 ${probeId} ${step}】\n这是你明确触发的独立连接测试，不含主会话资料。请仅回复：UW 连接验证成功 ${probeId} ${step}`;
}
