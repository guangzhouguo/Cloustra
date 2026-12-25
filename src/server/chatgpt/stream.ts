import {ChatGptError, cancelled, upstreamError} from './errors.js';

export interface ChatGptCompletion {text: string; model: string; inputTokens: number | null; outputTokens: number | null;contextMode?:'incremental'|'rebuilt';}
function invalidStream() {return new ChatGptError('invalid_stream', 'OpenAI 返回的回复流格式无效，未确认完成。');}
function tokens(value: unknown): number | null {return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;}

/** The same strict completion validation is used for HTTP and WebSocket events. */
export class CompletionAccumulator {
 private text='';
 constructor(private model:string,private onDelta:(text:string)=>void){}
 push(event:any):ChatGptCompletion|null{
  if(!event||typeof event!=='object')throw invalidStream();
  if(event.type==='response.output_text.delta'){
   if(typeof event.delta!=='string')throw invalidStream();
   this.text+=event.delta;if(this.text.length>4*1024*1024)throw new ChatGptError('response_too_large','OpenAI 回复超过本机可保存的单次文本限制，本次回复未完成。');
   this.onDelta(event.delta);
  }else if(event.type==='response.failed'||event.type==='error')throw upstreamError(0,event.response?.error?.code??event.error?.code??event.code);
  else if(event.type==='response.incomplete')throw new ChatGptError('response_incomplete','OpenAI 未完整生成回复。本次请求不会自动重放。');
  else if(event.type==='response.completed'){
   const completed=event.response;
   if(!completed||completed.status!=='completed'||!Array.isArray(completed.output))throw invalidStream();
   const output:string[]=[];
   for(const item of completed.output){
    if(item.type==='reasoning')continue;
    if(item.type!=='message'||item.role!=='assistant'||!Array.isArray(item.content))throw new ChatGptError('unsupported_response','此讨论仅支持文本回复，OpenAI 返回了未启用的能力。');
    for(const part of item.content){
     if(part.type==='output_text'&&typeof part.text==='string')output.push(part.text);
     else if(part.type==='refusal')throw new ChatGptError('response_refused','OpenAI 未提供此请求的文本回复。');
     else throw invalidStream();
    }
   }
   const finalText=output.join('');if(!finalText||finalText.length>4*1024*1024||(this.text&&finalText!==this.text))throw invalidStream();
   if(!this.text){this.text=finalText;this.onDelta(this.text);}
   return {text:this.text,model:typeof completed.model==='string'&&/^[a-zA-Z0-9._:-]{1,128}$/.test(completed.model)?completed.model:this.model,inputTokens:tokens(completed.usage?.input_tokens),outputTokens:tokens(completed.usage?.output_tokens)};
  }
  return null;
 }
}

export async function readCompletion(response: Response, model: string, signal: AbortSignal, onDelta: (text: string) => void): Promise<ChatGptCompletion> {
  if (!response.body || !response.headers.get('content-type')?.toLowerCase().startsWith('text/event-stream')) throw invalidStream();
  const reader = response.body.getReader(), decoder = new TextDecoder('utf-8', {fatal: true});
  let buffer = '', result: ChatGptCompletion | null = null;
  const accumulator=new CompletionAccumulator(model,onDelta);
  const abort = () => {void reader.cancel().catch(() => {});};
  signal.addEventListener('abort', abort, {once: true});
  function dispatch(frame: string) {
    const data = frame.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).replace(/^ /, '')).join('\n');
    if (!data || data === '[DONE]') return;
    let event: any; try {event = JSON.parse(data);} catch {throw invalidStream();}
    result=accumulator.push(event);
  }
  try {
    if (signal.aborted) throw cancelled();
    while (!result) {
      const chunk = await reader.read();
      if (signal.aborted) throw cancelled();
      if (chunk.done) {buffer += decoder.decode(); break;}
      buffer += decoder.decode(chunk.value, {stream: true});
      let boundary: RegExpExecArray | null;
      while ((boundary = /\r?\n\r?\n/.exec(buffer))) {
        const frame = buffer.slice(0, boundary.index); buffer = buffer.slice(boundary.index + boundary[0].length); dispatch(frame);
        if (result) break;
      }
      if (buffer.length > 4 * 1024 * 1024) throw invalidStream();
    }
    if (!result && buffer.trim()) dispatch(buffer);
    if (signal.aborted) throw cancelled();
    if (!result) throw new ChatGptError('stream_interrupted', '回复连接已结束，但 OpenAI 未确认完成。本次请求不会自动重放。');
    return result;
  } finally {signal.removeEventListener('abort', abort); await reader.cancel().catch(() => {}); reader.releaseLock();}
}
