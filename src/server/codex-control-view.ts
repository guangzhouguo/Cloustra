import type {CodexInteractions} from './codex-interactions.js';
import type {CodexHistoryPriority} from './adapters/codex-history-reader.js';
import {parseAsyncQuestionReply} from '../shared/codex-interactions.js';
import type {CodexInteractionView,CodexInteractionSource} from '../shared/codex-interactions.js';
/** A failed transcript read must not hide live approvals received over RPC. */
export async function codexControlView(threadId:string,live:()=>Promise<CodexInteractionView>,history:()=>Promise<CodexInteractionView>,source?:CodexInteractionSource):Promise<CodexInteractionView>{
  if(source){
    const view=await (source==='live'?live():history());
    if(view.threadId!==threadId)throw Error('请求的会话不匹配。');
    return {...view,source};
  }
  const [a,b]=await Promise.allSettled([live(),history()]);
  if(a.status==='rejected'&&b.status==='rejected')throw a.reason;
  const current=a.status==='fulfilled'?a.value:undefined,questions=b.status==='fulfilled'?b.value:undefined;
  if(current&&current.threadId!==threadId||questions&&questions.threadId!==threadId)throw Error('请求的会话不匹配。');
  return {threadId,items:[...(current?.items??[]),...(questions?.items??[])],retainedQuestions:questions?.retainedQuestions,questionHistory:questions?.questionHistory,observedAt:questions?.observedAt,
    ...(a.status==='rejected'||b.status==='rejected'?{warning:a.status==='rejected'?'实时授权连接暂不可用，已保留可读取的问题。':'历史问题暂不可用，实时授权仍可处理。'}:{})};
}

/** A question change wakes its badge, history and live views. They can share
 * the two underlying reads without waiting for one another's slower source. */
export class CodexControlSources {
  private entries=new Map<string,Promise<CodexInteractionView>>();
  invalidate(id?:string){
    if(id===undefined){this.entries.clear();return;}
    for(const source of ['live','history']){
      this.entries.delete(source+':'+id);
      this.entries.delete('catalog:'+source+':'+id);
    }
  }
  readLive(id:string,interactions:Pick<CodexInteractions,'list'>,priority:CodexHistoryPriority='interactive'){
    // Never let a passive scan satisfy a request to join the selected thread.
    return this.read(id,'live',()=>interactions.list(id,priority),priority);
  }
  read(id:string,source:CodexInteractionSource,load:()=>Promise<CodexInteractionView>,priority:CodexHistoryPriority='interactive'){
    // Catalog reads can reuse an interactive read, never the reverse.
    const foreground=source+':'+id;
    const key=priority==='background'?'catalog:'+foreground:foreground;
    const existing=this.entries.get(foreground)??this.entries.get(key);
    if(existing)return existing;
    const fresh=Promise.resolve().then(load);
    this.entries.set(key,fresh);
    const remove=()=>{if(this.entries.get(key)===fresh)this.entries.delete(key);};
    void fresh.then(()=>{setTimeout(remove,500).unref();},remove);
    return fresh;
  }
}

/** Desktop-originated answers appear as userMessage items. Native async
 * questions can be agentMessage items even without a named tool call. */
export function nativeItemChangesControls(item:unknown):boolean {
  if(!item||typeof item!=='object')return false;
  const value=item as {type?:string;delivery?:string;questions?:unknown;name?:unknown;tool?:unknown;content?:unknown};
  if(value.type==='agentMessage'&&value.delivery==='async'&&Array.isArray(value.questions)&&value.questions.length>0)return true;
  if([value.name,value.tool].some(name=>typeof name==='string'&&name.endsWith('request_user_input_async')))return true;
  return value.type==='userMessage'&&Array.isArray(value.content)&&value.content.some(part=>
    part?.type==='text'&&typeof part.text==='string'&&part.text.includes('<send_user_message_question_reply>')&&!!parseAsyncQuestionReply(part.text));
}
