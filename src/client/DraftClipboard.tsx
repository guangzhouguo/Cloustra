import {uiText} from './language';
import {useState,type ClipboardEvent,type KeyboardEvent,type ReactNode,type RefObject} from 'react';
import {type CodexDraftImage,type CodexDraftFile,isComposerImage,validateCodexDocumentFiles,validateCodexImageFiles} from './codex-sync';
import {copiedDraft,copyDraft} from './draft-clipboard-data';
import {imagePastePayload} from './image-clipboard';
import {Icon} from './icons';
import './draft-clipboard.css';

type Attachment=CodexDraftImage|CodexDraftFile;
export type DraftPicker=(attachment:Attachment,kind:'图片'|'文件')=>ReactNode;

export function useDraftClipboard({scope,input,images=[],files,disabled,addFiles,edit}:{
 scope:string;input:RefObject<HTMLTextAreaElement|null>;images?:readonly CodexDraftImage[];
 files?:readonly CodexDraftFile[];disabled:boolean;addFiles(files:File[]):void;edit(text:string):void;
}){
 const [selection,setSelection]=useState({scope,ids:[] as string[],notice:''});
 const attachments=[...images,...(files??[])].filter(item=>item.sourceFile);
 const selected=scope===selection.scope?attachments.filter(a=>selection.ids.includes(a.id)):[];
 const select=(ids:string[])=>setSelection({scope,ids,notice:''});
 const all=()=>{
  input.current?.select();
  select(attachments.map(a=>a.id));
 };
 const copy=(eventData?:DataTransfer)=>{
  const field=input.current;
  if(!field||!selected.length)return;
  const text=field.value.slice(field.selectionStart,field.selectionEnd);
  const show=(notice:string)=>setSelection(s=>s.ids===selection.ids?{...s,notice}:s);
  void copyDraft(selected.map(a=>a.sourceFile!),text,field.ownerDocument.defaultView?.navigator.clipboard,eventData)
   .then(()=>show('已复制'),()=>show('复制失败，请允许剪贴板访问后重试'));
 };
 const pick:DraftPicker=(item,kind)=>{
  if(!item.sourceFile)return null;
  const active=selected.includes(item);
  return <button type="button" className="draft-pick" aria-pressed={active} aria-label={uiText('选择')+kind+' '+item.name}
    title={active?uiText('取消选择'):uiText('选择')+kind} onClick={()=>{
     const ids=selected.map(a=>a.id);
     select(active?ids.filter(id=>id!==item.id):[...ids,item.id]);
    }}>{active&&<Icon name="check" size={14}/>}</button>;
 };
 const tools=selected.length>0&&<div className="draft-copy-tools" role="group" aria-label={uiText('复制附件')}>
  <span role="status">{selection.notice||uiText('已选 ')+selected.length+uiText(' 项')}</span>
  <button type="button" onClick={all}>{uiText('全选')}</button>
  <button type="button" onClick={()=>copy()} aria-label={uiText('复制所选')}><Icon name="copy" size={15}/>{uiText('复制')}</button>
  <button type="button" onClick={()=>select([])}>{uiText('取消')}</button>
 </div>;
 // Don't intercept shortcuts in settings, preview dialogs or other composers.
 const owns=(target:EventTarget)=>target===input.current||(target as HTMLElement).closest?.('.draft-pick,.draft-copy-tools');
 const onKeyDown=(e:KeyboardEvent<HTMLFormElement>)=>{
  if(e.defaultPrevented||!attachments.length||e.nativeEvent.isComposing||!owns(e.target))return;
  if(e.key==='Escape'&&selected.length){e.stopPropagation();select([]);return;}
  if(!(e.ctrlKey||e.metaKey)||e.shiftKey||e.altKey)return;
  if(e.key.toLowerCase()==='a'){e.preventDefault();all();}
  if(e.key.toLowerCase()==='c'&&selected.length&&input.current?.ownerDocument.defaultView?.navigator.clipboard?.write){
   e.preventDefault();copy();
  }
 };
 const onCopy=(e:ClipboardEvent<HTMLFormElement>)=>{
  if(!selected.length||!owns(e.target)||e.defaultPrevented)return;
  e.preventDefault();copy(e.clipboardData);
 };
 const onPaste=(e:ClipboardEvent<HTMLFormElement>)=>{
  const field=input.current;
  if(!field||e.target!==field||disabled||e.defaultPrevented||!e.clipboardData)return;
  const data=e.clipboardData,clip=copiedDraft(data.getData('text/html'));
  if(clip){
   e.preventDefault();
   const incoming=clip.files.filter(f=>files||isComposerImage(f));
   const invalid=validateCodexImageFiles(incoming.filter(isComposerImage),images.length)||
    validateCodexDocumentFiles(incoming.filter(f=>!isComposerImage(f)),files?.length??0);
   if(incoming.length)addFiles(incoming);
   if(!invalid&&clip.text){
    field.setRangeText(clip.text,field.selectionStart,field.selectionEnd,'end');
    edit(field.value);
   }
   select([]);
   return;
  }
  const payload=imagePastePayload(data);
  if(files)payload.files.push(...Array.from(data.files).filter(f=>!isComposerImage(f)));
  if(!payload.files.length)return;
  if(!data.getData('text/plain'))e.preventDefault();
  addFiles(payload.files);
 };
 return {pick,tools,events:{onCopy,onKeyDown,onPaste}};
}
