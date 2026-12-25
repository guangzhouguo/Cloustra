import {BOARD_COUNT,boardPayload,type BoardItem,type BoardSnapshot} from '../shared/clipboard';
import {apiPost,readClipboardFile,uploadClipboardBatch} from './api';
import {png} from './draft-clipboard-data';
import {workspaceSessionDrafts} from './workspace-session-drafts';
import {validateClipboardText} from './clipboard-transfer';

declare global {
 interface Window {cloustraClipboardFile?:{begin:()=>(name:string,bytes:Uint8Array)=>Promise<void>}}
}
const path='/api/clipboard/board';
export const listBoard=(revision:string|undefined,signal:AbortSignal)=>apiPost<BoardSnapshot>(path,{revision},12000,signal);
export const removeBoardItems=(ids:string[],signal:AbortSignal,scope?:string)=>apiPost(path+'/remove',{ids,scope},15000,signal);
export function pushBoard(requestId:string,text:string,files:File[],signal:AbortSignal,scope?:string){
 if(files.length+Number(!!text)>BOARD_COUNT)throw Error('一次最多发送 5 条，文字和每个附件各占一条。');
 if(text)validateClipboardText(text);
 if(!files.length)return apiPost(path+'/text',{requestId,text,scope},15000,signal);
 return uploadClipboardBatch(boardPayload(text,files),requestId,signal,scope);
}
export interface BoardTransfer {scope?:string;progress?:(loaded:number,total:number)=>void}
async function original(item:BoardItem,signal:AbortSignal,transfer:BoardTransfer={}){
 const blob=await readClipboardFile(item.id,signal,transfer.scope,transfer.progress);
 signal.throwIfAborted();
 if(blob.size!==item.size)throw Error('传输未完成，请重试。');
 // The board always delivers octet-stream. Only label a PNG by its actual
 // signature so PNGs bypass canvas re-encoding, even with a renamed extension.
 const signature=item.kind==='image'?new Uint8Array(await blob.slice(0,8).arrayBuffer()):undefined;
 signal.throwIfAborted();
 const isPNG=signature?.join(',')==='137,80,78,71,13,10,26,10';
 return new File([blob],item.name||'clipboard.txt',{type:isPNG?'image/png':item.kind==='image'?'':blob.type});
}
function fullText(item:BoardItem,signal:AbortSignal,transfer:BoardTransfer={}){
 return item.partial?original(item,signal,transfer).then(file=>file.text()):Promise.resolve(item.text??'');
}
// Resolve remote bytes inside ClipboardItem so browser activation is still
// present when write() starts. No credential, host path or URL leaves the app.
export async function copyItem(item:BoardItem,signal:AbortSignal,transfer:BoardTransfer={}){
 if(item.kind==='file'&&window.cloustraClipboardFile){
  const write=window.cloustraClipboardFile.begin();
  const file=await original(item,signal,transfer),bytes=new Uint8Array(await file.arrayBuffer());
  signal.throwIfAborted();
  await write(file.name,bytes);
  return;
 }
 const clipboard=navigator.clipboard;
 if(item.kind==='text'&&!item.partial&&clipboard?.writeText)return clipboard.writeText(item.text!);
 if(!clipboard?.write||typeof ClipboardItem==='undefined')throw Error('当前浏览器不允许直接复制。');
 const data:Record<string,Promise<Blob>>={};
 const attachment=item.kind!=='text'?original(item,signal,transfer):undefined;
 const key=crypto.randomUUID(),slot=workspaceSessionDrafts().clipboard;
 if(attachment){
  // Keep the exact original for paste in this workspace, including JPEGs,
  // animations and non-image files. Never expose a server path or a token.
  const el=document.createElement('span');
  el.id='cloustra-draft-'+key;
  if(item.kind==='image'){
   data['image/png']=attachment.then(file=>png(file));
  }else{
   el.textContent=item.name;
   data['text/plain']=attachment.then(()=>new Blob([item.name],{type:'text/plain'}));
  }
  data['text/html']=attachment.then(()=>new Blob([el.outerHTML],{type:'text/html'}));
 }else{
  data['text/plain']=fullText(item,signal,transfer).then(t=>new Blob([t],{type:'text/plain'}));
 }
 // write() must start during the click, but permission denial can occur
 // before the browser consumes any of these promises.
 for(const [type,promise] of Object.entries(data)){
  data[type]=promise.then(blob=>{signal.throwIfAborted();return blob;});
  void data[type].catch(()=>{});
 }
 await clipboard.write([new ClipboardItem(data)]);
 if(attachment){
  const file=await attachment;signal.throwIfAborted();
  slot.current={key,files:[file],text:''};
 }
}
