import {uiText} from './language';
import {readDocumentPage} from './document-reads';
import { useEffect,useState } from 'react';
import type { UwDocument,UwDocumentBlock,UwDocumentEdit,UwDocumentPage,UwDocumentRect } from '../shared/uw-documents';
import { apiGet,errorText } from './api';
import { documentBase,validateDocumentPage } from './uw-document-client';
import './pdf-content-editor.css';

export function pdfBlockEdit(page:number,block:UwDocumentBlock,edits:UwDocumentEdit[],patch:Partial<Pick<UwDocumentEdit,'text'|'fontSize'|'rect'>>):UwDocumentEdit {
  const previous=edits.find(edit=>edit.type==='replaceText'&&edit.page===page&&edit.blockId===block.id);
  return {page,type:'replaceText',blockId:block.id,text:block.text,fontSize:block.fontSize,rect:{...block.rect},...previous,...patch};
}

function NumericField({value,min,max,disabled,onCommit}:{value:number;min:number;max:number;disabled:boolean;onCommit:(value:number)=>boolean}) {
  const [text,setText]=useState(String(value)),[invalid,setInvalid]=useState(false);
  useEffect(()=>{setText(String(value));setInvalid(false);},[value]);
  const commit=()=>{const number=Number(text);if(!text.trim()||!Number.isFinite(number)||number<min||number>max||!onCommit(number)){setText(String(value));setInvalid(true);}else setInvalid(false);};
  return <input type="text" inputMode="decimal" value={text} disabled={disabled} aria-invalid={invalid} title={invalid?uiText('数值超出页面范围，已保留原值'):undefined} onChange={event=>{setText(event.target.value);setInvalid(false);}} onBlur={commit} onKeyDown={event=>{if(event.key==='Enter'){event.preventDefault();event.currentTarget.blur();}}}/>;
}

/** Text edits use immutable PDF block IDs and the same explicit save/send path as ink. */
export function PdfContentEditor({doc,edits,onAdd,onDone,locked}:{doc:UwDocument;edits:UwDocumentEdit[];onAdd:(edit:UwDocumentEdit)=>void;onDone:()=>void;locked:boolean}) {
  const [number,setNumber]=useState(1),[page,setPage]=useState<UwDocumentPage|null>(null),[error,setError]=useState(''),[loading,setLoading]=useState(false);
  useEffect(()=>{
    const controller=new AbortController();setLoading(true);setPage(null);setError('');
    void readDocumentPage(doc,number,false,doc.documentFormat==='ink-v1').then(value=>{if(!controller.signal.aborted)setPage(validateDocumentPage(value,doc,number,false,doc.documentFormat==='ink-v1'));}).catch(error=>{if(!controller.signal.aborted)setError(errorText(error));}).finally(()=>{if(!controller.signal.aborted)setLoading(false);});
    return()=>controller.abort();
  },[doc.id,doc.threadId,doc.revision,number]);
  const update=(block:UwDocumentBlock,patch:Partial<Pick<UwDocumentEdit,'text'|'fontSize'|'rect'>>)=>onAdd(pdfBlockEdit(number,block,edits,patch));
  return <section className="pdf-content-editor" aria-label={uiText('PDF 文字与位置编辑')}>
    <header><label>{uiText('编辑页 ')}<select aria-label={uiText('PDF 文字编辑页码')} value={number} onChange={event=>setNumber(Number(event.target.value))}>{Array.from({length:doc.pageCount},(_,index)=><option key={index} value={index+1}>{uiText('第 ')}{index+1}{uiText(' 页')}</option>)}</select></label><button type="button" onClick={onDone}>{uiText('查看页面')}</button></header>
    <p>{uiText('修改可选中的文字，也可调整字号与位置。保存为新版本，原文件保留；扫描页需要先识别文字。复杂字体可能替换为通用字体。')}</p>
    {loading&&<p role="status">{uiText('正在读取此页文字…')}</p>}{error&&<p role="alert">{uiText(error)}</p>}
    {page&&!page.blocks.length&&<p>{uiText('此页没有可编辑的文字块，可以使用画笔和高亮进行批注。')}</p>}
    {page?.blocks.map((block,index)=>{
      const current=pdfBlockEdit(number,block,edits,{}),rect=current.rect!;
      const setRect=(field:keyof UwDocumentRect,value:number)=>{const next={...rect,[field]:value/100};if(next.width<=0||next.height<=0||next.x+next.width>1.000001||next.y+next.height>1.000001)return false;if(next[field]!==rect[field])update(block,{rect:next});return true;};
      return <div key={`${doc.id}:${doc.revision}:${number}:${block.id}`} className="pdf-text-block"><label>{uiText('文字块 ')}{index+1}<textarea aria-label={uiText('第 {0} 页文字块 {1}', number, index+1)} value={current.text} disabled={locked} rows={Math.min(8,Math.max(2,(current.text??'').split('\n').length+1))} maxLength={12000} onChange={event=>update(block,{text:event.target.value})}/></label>
        <details><summary>{uiText('字号与位置')}</summary><div className="pdf-text-geometry"><label>{uiText('字号')}<NumericField min={4} max={144} value={current.fontSize!} disabled={locked} onCommit={value=>{if(value!==current.fontSize)update(block,{fontSize:value});return true;}}/></label>{([['x','横向 %'],['y','纵向 %'],['width','宽度 %'],['height','高度 %']] as const).map(([field,label])=><label key={field}>{uiText(label)}<NumericField min={0} max={100} disabled={locked} value={Number((rect[field]*100).toFixed(2))} onCommit={value=>setRect(field,value)}/></label>)}</div></details>
      </div>;
    })}
  </section>;
}
