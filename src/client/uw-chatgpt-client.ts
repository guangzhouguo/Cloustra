import {apiGet,apiPost} from './api';
import type {UwChatGptInput,UwChatGptRequest,UwChatGptView} from '../shared/uw-chatgpt';
import {computerStorageKey} from './computer-scope';
export const chatGptPath=(id:string)=>`/api/uw/chatgpt/sessions/${encodeURIComponent(id)}`;
export interface ChatGptAttempt extends UwChatGptInput {sessionId:string}
interface Draft {text:string;pending:boolean;error:string;attempt:ChatGptAttempt|null}
const matches=(a:ChatGptAttempt,b:UwChatGptRequest)=>a.sessionId===b.sessionId&&a.requestId===b.requestId&&a.text===b.text;
export function validateChatGptView(id:string,view:UwChatGptView){if(view.sessionId!==id||!Array.isArray(view.requests)||view.requests.some(r=>r.sessionId!==id))throw Error('ChatGPT 讨论来源不匹配。');return view.native?{...view,native:{...view.native,canCreateChat:view.native.canCreateChat===true}}:view;}
type DraftStorage=Pick<Storage,'getItem'|'setItem'|'removeItem'>;
const browserDraftStorage=():DraftStorage|undefined=>{try{return typeof window==='undefined'?undefined:window.sessionStorage;}catch{return undefined;}};
export class ChatGptDrafts {
 private entries=new Map<string,Draft>();
 constructor(private storage=browserDraftStorage(),private scope=computerStorageKey('butler:uw-chatgpt-drafts')){
  try{
   const raw=storage?.getItem(scope),rows=raw?JSON.parse(raw):[];if(!Array.isArray(rows))return;
   for(const row of rows.slice(-100)){if(!Array.isArray(row)||typeof row[0]!=='string'||!row[1]||typeof row[1].text!=='string')continue;const [id,value]=row,attempt=value.attempt;
    if(attempt&&(attempt.sessionId!==id||typeof attempt.requestId!=='string'||typeof attempt.text!=='string'))continue;
    this.entries.set(id,{text:value.text,pending:false,error:'',attempt:attempt??null});}
  }catch{/* A storage failure must not prevent ordinary in-memory drafts. */}
 }
 private persist(id:string){try{
  if(!this.storage)return;
  const raw=JSON.parse(this.storage.getItem(this.scope)??'[]');if(!Array.isArray(raw))return;
  // Other live windows own the other rows. Merge only this session's change.
  const rows=new Map<string,{text:string;attempt:ChatGptAttempt|null}>(raw.filter(row=>Array.isArray(row)&&typeof row[0]==='string'));
  const value=this.get(id);rows.delete(id);if(value.text||value.attempt)rows.set(id,{text:value.text,attempt:value.attempt});
  this.storage.setItem(this.scope,JSON.stringify([...rows].slice(-100)));
 }catch{/* Keep the editable in-memory draft if browser storage is full. */}}
 get(id:string):Readonly<Draft>{return this.entries.get(id)??{text:'',pending:false,error:'',attempt:null};}
 edit(id:string,text:string){this.entries.set(id,{...this.get(id),text});this.persist(id);}
 discard(id:string){if(this.get(id).pending)return;this.entries.set(id,{text:'',pending:false,error:'',attempt:null});this.persist(id);}
 begin(id:string,requestId:string):ChatGptAttempt{
  const current=this.get(id);if(current.pending||!current.text.trim())throw Error('请输入讨论内容。');
  const attempt=current.attempt?.text===current.text?current.attempt:{sessionId:id,requestId,text:current.text};
  this.entries.set(id,{...current,pending:true,error:'',attempt});this.persist(id);return attempt;
 }
 accept(attempt:ChatGptAttempt,receipt:UwChatGptRequest){
  if(!matches(attempt,receipt))throw Error('ChatGPT 接收结果不匹配。');
  const current=this.get(attempt.sessionId);if(current.attempt!==attempt)return;
  // Fast polling can see preparation or an unresolved handoff before the send
  // finishes. Neither proves acceptance; a later gateway failure may be unsent.
  if(receipt.source==='native-desktop'&&receipt.nativeDelivery!=='accepted'&&(receipt.status==='queued'||receipt.status==='running'))return;
  if(receipt.source==='native-desktop'&&receipt.nativeDelivery==='not-sent'&&receipt.status==='failed'){
   this.entries.set(attempt.sessionId,{...current,pending:false,attempt:null,error:receipt.error||'本条消息未发送；草稿已保留，可重新发送。'});this.persist(attempt.sessionId);return;
  }
  this.entries.set(attempt.sessionId,{...current,text:current.text===attempt.text?'':current.text,pending:false,attempt:null,error:''});this.persist(attempt.sessionId);
 }
 fail(attempt:ChatGptAttempt,error:string){const current=this.get(attempt.sessionId);if(current.attempt===attempt){this.entries.set(attempt.sessionId,{...current,pending:false,error});this.persist(attempt.sessionId);}}
 reconcile(view:UwChatGptView){const attempt=this.get(view.sessionId).attempt;if(attempt){const found=view.requests.find(r=>matches(attempt,r));if(found)this.accept(attempt,found);}}
}
export async function dispatchChatGpt(attempt:ChatGptAttempt,post:(path:string,body:UwChatGptInput)=>Promise<UwChatGptRequest>=apiPost,get:(path:string)=>Promise<UwChatGptView>=apiGet){
 try{const result=await post(chatGptPath(attempt.sessionId)+'/messages',{requestId:attempt.requestId,text:attempt.text});if(!matches(attempt,result))throw Error('接收结果不匹配。');return result;}
 catch(error){try{const view=validateChatGptView(attempt.sessionId,await get(chatGptPath(attempt.sessionId)));const found=view.requests.find(r=>matches(attempt,r));if(found)return found;}catch{/* Preserve original request ID for explicit retry. */}throw error;}
}
