import type {CodexInteractionSubmission} from '../shared/codex-interactions';
import {apiGet} from './api';
/** Recover only this admitted action. Never refresh a full source or replay POST. */
export async function recoverCodexControlSubmission(threadId:string,clientRequestId:string,questionId:string):Promise<CodexInteractionSubmission>{
 const result=await apiGet<CodexInteractionSubmission>(`/api/apps/codex/sessions/${encodeURIComponent(threadId)}/interactions/submissions/${encodeURIComponent(clientRequestId)}?${new URLSearchParams({questionId})}`,undefined,10000);
 if(!result||result.threadId!==threadId||result.clientRequestId!==clientRequestId||result.questionId!==questionId||!['resolved','accepted','failed','unknown'].includes(result.status))throw Error('提交回执来源不匹配。');
 return result;
}
