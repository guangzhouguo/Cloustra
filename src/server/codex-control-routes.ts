import {createCodexControlHandlers} from './remote/codex.js';
import {createRemoteDispatcher} from './remote/dispatcher.js';
import {bindRemoteHttp} from './remote/http.js';
import {CODEX_CONTRACTS} from '../shared/remote/codex.js';
import { Router } from 'express';
import type { CodexAutoApprovalView,CodexInteractionDismiss,CodexInteractionDismissResult,CodexInteractionView,CodexInteractionAnswer,CodexInteractionResult,CodexQueueView,CodexQueueAction,CodexQueueActionResult } from '../shared/codex-interactions.js';
export interface CodexControlsPort {
  voice?:Pick<import('./codex-voice.js').CodexVoiceCalls,'start'|'stop'|'touch'>;
  submission?(threadId:string,clientRequestId:string,questionId:string):Promise<import('../shared/codex-interactions.js').CodexInteractionSubmission>;
  dismiss?(threadId:string,body:CodexInteractionDismiss):Promise<CodexInteractionDismissResult>;
  setAutoApproval?(threadId:string,enabled:boolean):Promise<CodexAutoApprovalView>;
  approvalActivity?(threadId:string):CodexAutoApprovalView;
  list(threadId:string,source?:import('../shared/codex-interactions.js').CodexInteractionSource,priority?:import('./adapters/codex-history-reader.js').CodexHistoryPriority):Promise<CodexInteractionView>;
  answer(threadId:string,body:CodexInteractionAnswer):Promise<CodexInteractionResult>;
  queue(threadId:string):Promise<CodexQueueView>;
  actOnQueue(threadId:string,body:CodexQueueAction):Promise<CodexQueueActionResult>;
}
export function codexControlRoutes(controls?:CodexControlsPort){
 const router=Router(),handlers=createCodexControlHandlers(controls);
 bindRemoteHttp(router,createRemoteDispatcher(handlers),(_req,res)=>({accessMode:res.locals.accessMode??'local',csrfToken:'',signal:new AbortController().signal,assertAuthorized(){}}),CODEX_CONTRACTS.filter(contract=>Object.hasOwn(handlers,contract.operation)),'/api/apps/codex/sessions');
 return router;
}
