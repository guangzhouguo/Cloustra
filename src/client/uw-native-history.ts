import type {UwChatGptRequest,UwChatGptView} from '../shared/uw-chatgpt';
import {matchesNativeRequest} from '../shared/uw-native-chat';
/** Native turn order wins; local receipts cover writes not yet visible natively. */
export function nativeDiscussionRows(view:UwChatGptView):UwChatGptRequest[]{
 if(!view.native)return view.requests;
 const linked=new Set<string>();
 const rows=view.native.history.map(turn=>{
  const request=view.requests.find(r=>r.source==='native-desktop'&&matchesNativeRequest(turn.text,r.requestId));
  if(request)linked.add(request.id);
  const createdAt=turn.startedAt?new Date(turn.startedAt*1000).toISOString():request?.createdAt??'';
  const status=turn.status==='completed'?'completed':['failed','interrupted','cancelled'].includes(turn.status)?'failed':'running';
  return {...(request??{id:`native:${turn.id}`,requestId:`native:${turn.id}`,sessionId:view.sessionId,text:turn.text,model:'native',source:'native-desktop',context:null,inputTokens:null,outputTokens:null}),reply:turn.reply,status,error:turn.truncated?'原生接口返回的本轮内容有截断。':null,createdAt,updatedAt:createdAt} as UwChatGptRequest;
 });
 return [...rows,...view.requests.filter(r=>!linked.has(r.id))].sort((a,b)=>(Date.parse(a.createdAt)||0)-(Date.parse(b.createdAt)||0));
}
