import type {UwDocument,UwTextSave} from '../shared/uw-documents';
import {MAX_TEXT_BYTES} from '../shared/uw-documents';
import {apiPost,getAccessSignal} from './api';

/** Retry the same part identities after an uncertain reply. No partial save is
 * published; the final acknowledgement contains the committed document. */
export async function saveTextDocument(path:string,request:UwTextSave):Promise<UwDocument>{
 const access=getAccessSignal();access.throwIfAborted();
 if(new TextEncoder().encode(request.text).length<=MAX_TEXT_BYTES)return apiPost(path,request,undefined,access);
 let index=0;for(let from=0;from<request.text.length;index++){
  access.throwIfAborted();let to=Math.min(request.text.length,from+16000);if(to<request.text.length&&/[\uD800-\uDBFF]/.test(request.text[to-1]))to--;
  const final=to===request.text.length,result=await apiPost<{requestId:string;index:number;accepted:boolean;document?:UwDocument}>(path+'/parts',{requestId:request.requestId,revision:request.revision,index,text:request.text.slice(from,to),final},undefined,access);
  if(result?.requestId!==request.requestId||result.index!==index||result.accepted!==true||final&&!result.document)throw Error('保存分段结果尚未确认，请核对同一次保存。');
  if(final)return result.document!;from=to;
 }
 throw Error('保存内容尚未确认，修改仍保留。');
}
