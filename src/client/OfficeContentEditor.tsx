import {uiText} from './language';
import {DocumentDraftStatus} from './DocumentDraftStatus';
import {isLibraryWorkspace} from '../shared/office-workspace';
import {BackButton} from './BackButton';
import {OfficeSheet} from './OfficeSheet';
import {CachedImage} from './CachedImage';
import { useEffect,useState } from 'react';
import type { UwDocument,UwOfficeBlock } from '../shared/uw-documents';
import {documentBase} from './uw-document-client';
import { excelAddress } from './office-content-client';
import './office-content.css';
import type {RegisterOfficeSave} from './office-save';
import {useOfficeContentEditor} from './use-office-content-editor';

export function OfficeContentEditor({doc,locked,onDirtyChange,onBusyChange,onSaved,onDone,onRegisterSave,phoneWord=false}:{phoneWord?:boolean;doc:UwDocument;locked:boolean;onDirtyChange:(dirty:boolean)=>void;onBusyChange:(busy:boolean)=>void;onSaved:(document:UwDocument)=>void;onDone:()=>void;onRegisterSave?:RegisterOfficeSave}) {
  const {localDraft,restoreDraft,content,draft,error,setError,loading,saving,uncertain,changed,save,retry,disabled}=useOfficeContentEditor({doc,locked,onDirtyChange,onBusyChange,onSaved,onDone,onRegisterSave});
  const [sectionIndex,setSectionIndex]=useState(0),[origin,setOrigin]=useState({row:1,column:1}),[address,setAddress]=useState(''),[discard,setDiscard]=useState(false),[textPage,setTextPage]=useState(0);
  useEffect(()=>{setSectionIndex(0);setOrigin({row:1,column:1});setTextPage(0);},[doc.id,doc.threadId,doc.revision]);
  const section=content?.sections[sectionIndex];
  const textField=(block:UwOfficeBlock,index:number)=><div className="office-text-block" key={block.id}><label><span>{content?.kind==='pptx'?uiText('文字框 {0}', index+1):uiText('段落 {0}', index+1)}</span><textarea rows={Math.min(8,Math.max(2,Math.ceil(block.text.length/60)))} value={draft.current?.block(block).text??block.text} disabled={disabled} onChange={event=>{draft.current?.setText(block,event.target.value);changed();}}/></label>{content?.kind==='pptx'&&block.rect&&<details className="office-position"><summary>{uiText('调整文字框位置和大小')}</summary><div>{([['x','左侧'],['y','顶部'],['width','宽度'],['height','高度']] as const).map(([key,title])=><label key={key}>{uiText(title)} %<input type="text" inputMode="decimal" value={draft.current?.rect(block)?.[key]??''} disabled={disabled} onChange={event=>{draft.current?.setRect(block,key,event.target.value);changed();}}/></label>)}</div></details>}</div>;
  if(phoneWord)return <section className="mobile-word-text" aria-label={uiText('Word 正文')}>
    <article className="mobile-word-paper" aria-label={uiText('可编辑正文')}>
      {section?.blocks.slice(textPage*30,(textPage+1)*30).map((block,i)=>textField(block,textPage*30+i))}
      {loading&&<p role="status">{uiText('正在读取正文…')}</p>}{section&&!section.blocks.length&&<p>{uiText('这一部分没有可编辑文字。')}</p>}
      {error&&<p role="alert">{uiText(error)}{!content&&!loading&&<button onClick={retry}>{uiText('重试读取正文')}</button>}</p>}
      {content&&content.sections.length>1&&<label>{uiText('文档部分')}<select value={sectionIndex} onChange={e=>{setSectionIndex(Number(e.target.value));setTextPage(0);}}>{content.sections.map((part,i)=><option key={part.id} value={i}>{part.title}</option>)}</select></label>}
      {section&&section.blocks.length>30&&<nav aria-label={uiText('文字编辑范围')}><button disabled={!textPage} onClick={()=>setTextPage(p=>p-1)}>{uiText('上一组')}</button><button disabled={(textPage+1)*30>=section.blocks.length} onClick={()=>setTextPage(p=>p+1)}>{uiText('下一组')}</button></nav>}
    </article>
    {localDraft.recovery?.payload.kind==='word'?<small>{uiText('已保留排版草稿，可在完整排版中恢复。')}</small>:<DocumentDraftStatus {...localDraft} revision={doc.revision} onRestore={restoreDraft} onDismiss={()=>void localDraft.dismiss()}/>}
    {draft.current?.dirty&&<button type="button" className="mobile-word-save" disabled={saving||locked} onClick={()=>void save()}>{saving?uiText('正在保存…'):uncertain?uiText('核对同一次保存'):uiText('保存文字')}</button>}
  </section>;
  return <section className="office-content-editor" aria-label={uiText('编辑 Office 文件内容')}>
    <div className="office-content-intro"><BackButton onClick={onDone}>{isLibraryWorkspace(doc.threadId)?uiText('关闭原件'):uiText('返回页面')}</BackButton><strong>{content?.kind==='xlsx'?uiText('编辑表格内容'):content?.kind==='pptx'?uiText('编辑幻灯片内容'):uiText('编辑文档内容')}</strong><p>{content?.notice||uiText('修改会保存为新版本；原文件保留。')}{!isLibraryWorkspace(doc.threadId)&&doc.revision>0?uiText(' 页面重新排版后，之前的批注仍保留在历史版本中。'):''}</p></div>
    {loading&&<p className="office-content-status">{uiText('正在读取可编辑内容…')}</p>}<DocumentDraftStatus {...localDraft} revision={doc.revision} onRestore={restoreDraft} onDismiss={()=>void localDraft.dismiss()}/>
    {error&&<p className="office-content-error" role="alert">{uiText(error)}{!content&&!loading&&<button type="button" onClick={retry}>{uiText('重试')}</button>}</p>}
    {content&&<><div className="office-content-section"><label>{content.kind==='xlsx'?uiText('工作表'):content.kind==='pptx'?uiText('幻灯片'):uiText('文档部分')}<select value={sectionIndex} onChange={event=>{setSectionIndex(Number(event.target.value));setTextPage(0);setOrigin({row:1,column:1});}}>{content.sections.map((section,index)=><option key={section.id} value={index}>{section.title}</option>)}</select></label>{draft.current?.dirty&&<span>{uiText('有未保存修改')}</span>}</div>
      {section&&(content.kind==='xlsx'?<><form className="office-cell-jump" onSubmit={event=>{event.preventDefault();const point=excelAddress(address);if(point){setOrigin({row:point.row,column:point.column});setAddress('');setError('');}else setError('请输入有效单元格地址，例如 A1。');}}><input aria-label={uiText('跳转到单元格')} placeholder={uiText('单元格，如 A1')} value={address} onChange={event=>setAddress(event.target.value)}/><button type="submit">{uiText('跳转')}</button><small>{uiText('以 = 开头输入公式')}</small></form><OfficeSheet key={`${section.id}:${origin.row}:${origin.column}`} section={section} draft={draft.current!} origin={origin} disabled={disabled} onChange={changed}/>
      <nav className="office-sheet-pages" aria-label={uiText('表格查看范围')}><button disabled={origin.row<=1} onClick={()=>setOrigin(value=>({...value,row:Math.max(1,value.row-1000)}))}>{uiText('上 1000 行')}</button><button onClick={()=>setOrigin(value=>({...value,row:Math.min(1048576,value.row+1000)}))}>{uiText('下 1000 行')}</button><button disabled={origin.column<=1} onClick={()=>setOrigin(value=>({...value,column:Math.max(1,value.column-8)}))}>{uiText('左 8 列')}</button><button onClick={()=>setOrigin(value=>({...value,column:Math.min(16384,value.column+8)}))}>{uiText('右 8 列')}</button></nav></>:<><div className="office-slide-layout">{content.kind==='pptx'&&<figure className="office-slide-preview"><CachedImage src={`${documentBase(doc.threadId,doc.id)}/pages/${sectionIndex+1}/image?revision=${doc.revision}`} alt={uiText('幻灯片 {0} 已保存预览', sectionIndex+1)} loading="lazy"/><figcaption>{uiText('已保存页面 · 保存后更新')}</figcaption></figure>}<div className="office-text-blocks">{section.blocks.length?section.blocks.slice(textPage*30,(textPage+1)*30).map((block,index)=>textField(block,textPage*30+index)):<p className="office-content-status">{uiText('这一部分没有可编辑文字。')}</p>}</div></div>{section.blocks.length>30&&<nav className="office-sheet-pages" aria-label={uiText('文字编辑范围')}><button disabled={textPage===0} onClick={()=>setTextPage(value=>value-1)}>{uiText('上一组')}</button><span>{textPage*30+1}–{Math.min((textPage+1)*30,section.blocks.length)} / {section.blocks.length}</span><button disabled={(textPage+1)*30>=section.blocks.length} onClick={()=>setTextPage(value=>value+1)}>{uiText('下一组')}</button></nav>}</>)}
      <div className="office-content-save"><button type="button" disabled={!draft.current?.dirty||saving||locked} className="primary" onClick={()=>void save()}>{saving?uiText('正在保存与更新页面…'):uncertain?uiText('核对同一次保存'):uiText('保存内容并更新页面')}</button><button type="button" disabled={!draft.current?.dirty||saving||uncertain} onClick={()=>setDiscard(true)}>{uiText('放弃本次修改')}</button></div>
      {discard&&<div className="office-discard" role="alert"><span>{uiText('放弃这些尚未保存的内容修改？')}</span><button type="button" onClick={()=>setDiscard(false)}>{uiText('继续编辑')}</button><button type="button" onClick={()=>{draft.current?.reset();setDiscard(false);changed();}}>{uiText('放弃修改')}</button></div>}
    </>}
  </section>;
}
