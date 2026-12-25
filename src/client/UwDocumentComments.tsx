import {uiText} from './language';
import {useEffect,useRef,useState} from 'react';
import {flushSync} from 'react-dom';
import type {UwDocumentComment,UwDocumentMark} from '../shared/uw-documents';
import {Icon} from './icons';
import './uw-document-comments.css';

export interface CommentDraft {id?:string;text:string}
export function commentPages(marks:UwDocumentMark[]) {return [...new Set(marks.map(mark=>mark.page))].sort((a,b)=>a-b);}
export function CommentBar({pending,comments,open,locked,onAdd,onToggle}:{pending:number;comments:number;open:boolean;locked:boolean;onAdd:()=>void;onToggle:()=>void}) {
  return <div className="uw-comment-bar">
    <span>{pending?uiText('本组 {0} 处 · 可继续高亮或圈选', pending):uiText('高亮或圈出重点后，给这一组添加意见')}</span>
    <button type="button" className={pending?'primary':''} disabled={!pending||locked} onClick={onAdd}><Icon name="chat" size={16}/>{uiText('添加批注')}{pending?` (${pending})`:''}</button>
    {comments>0&&<button type="button" aria-expanded={open} onClick={onToggle}>{uiText('批注 ')}{comments}</button>}
  </div>;
}

export function CommentPanel({comments,marks,pending,draft,selected,locked,onDraft,onFinish,onCancel,onEdit,onJump,onClose}:{
  comments:UwDocumentComment[];marks:UwDocumentMark[];pending:UwDocumentMark[];draft:CommentDraft|null;selected:string|null;locked:boolean;
  onDraft:(text:string)=>void;onFinish:()=>void;onCancel:()=>void;onEdit:(id:string)=>void;onJump:(page:number)=>void;onClose:()=>void;
}) {
  const panel=useRef<HTMLElement>(null),input=useRef<HTMLTextAreaElement>(null);
  const [reading,setReading]=useState(false);
  useEffect(()=>{setReading(false);},[draft!==null,draft?.id]);
  useEffect(()=>{
    if(draft||!selected||!panel.current)return;
    const selectedArticle=[...panel.current.querySelectorAll<HTMLElement>('[data-comment-id]')].find(element=>element.dataset.commentId===selected);
    if(selectedArticle)panel.current.scrollTop+=selectedArticle.getBoundingClientRect().top-panel.current.getBoundingClientRect().top-44;
  },[selected,draft]);
  const targets=draft?.id?marks.filter(mark=>comments.find(item=>item.id===draft.id)?.markIds.includes(mark.id)):pending;
  const number=draft?.id?comments.findIndex(item=>item.id===draft.id)+1:comments.length+1;
  return <aside ref={panel} className={`uw-comment-panel${draft?' is-composing':''}${reading?' is-reading':''}`} aria-label={uiText('区域批注')}>
    <header><div className="uw-comment-heading"><strong>{draft?uiText('{0}批注 {1}', draft.id?uiText('修改'):uiText('添加'), number):uiText('区域批注')}</strong>{draft&&<small title={uiText('关联 {0} 处标记 · 第 {1} 页', targets.length, commentPages(targets).join('、'))}>{targets.length}{uiText(' 处 · 第 ')}{commentPages(targets).join('、')}{uiText(' 页')}</small>}</div>{draft?<button type="button" className="uw-comment-reading-toggle" aria-expanded={!reading} onClick={()=>{
      if(reading){flushSync(()=>setReading(false));input.current?.focus({preventScroll:true});}
      else{input.current?.blur();setReading(true);}
    }}>{reading?uiText('继续批注'):uiText('查看原文')}</button>:<button type="button" aria-label={uiText('收起批注')} onClick={onClose}><Icon name="close" size={16}/></button>}</header>
    {draft?<form onSubmit={event=>{event.preventDefault();onFinish();}}>
      <label><span>{uiText('批注意见')}</span><textarea ref={input} autoFocus rows={3} maxLength={4000} value={draft.text} disabled={locked} placeholder={uiText('这些区域需要怎样修改，或有什么问题？')} onChange={event=>onDraft(event.target.value)}/></label>
      <small>{draft.id?uiText('修改意见不会加入新画的区域。'):uiText('完成后，再次高亮或圈选将开始下一组批注。')}</small>
      <div className="uw-comment-actions"><button type="button" disabled={locked} onClick={onCancel}>{uiText('取消')}</button><button type="submit" className="primary" disabled={locked||!draft.text.trim()||!targets.length}>{draft.id?uiText('完成修改'):uiText('完成批注')}</button></div>
    </form>:<div className="uw-comment-list">{comments.map((comment,index)=>{
      const regions=marks.filter(mark=>comment.markIds.includes(mark.id));
      return <article key={comment.id} data-comment-id={comment.id} className={selected===comment.id?'is-selected':''}>
        <div><strong><span className="uw-comment-number">{index+1}</span>{uiText('批注 ')}{index+1}</strong><button type="button" disabled={locked} onClick={()=>onEdit(comment.id)}>{uiText('修改')}</button></div>
        <p>{comment.text}</p><nav aria-label={uiText('批注 {0} 的位置', index+1)}>{commentPages(regions).map(page=><button type="button" key={page} onClick={()=>onJump(page)}>{uiText('第 ')}{page}{uiText(' 页')}</button>)}<small>{regions.length}{uiText(' 处标记')}</small></nav>
      </article>;
    })}</div>}
  </aside>;
}

export function CommentMarkers({page,marks,comments,selected,onSelect}:{page:number;marks:UwDocumentMark[];comments:UwDocumentComment[];selected:string|null;onSelect:(id:string)=>void}) {
  return <>{comments.flatMap((comment,index)=>marks.filter(mark=>mark.page===page&&comment.markIds.includes(mark.id)).map(mark=><span key={`${comment.id}:${mark.id}`} className={`uw-comment-region${selected===comment.id?' is-selected':''}`} style={{left:`${mark.rect.x*100}%`,top:`${mark.rect.y*100}%`,width:`${mark.rect.width*100}%`,height:`${mark.rect.height*100}%`}}>
    <button type="button" className="uw-comment-marker" aria-label={uiText('查看批注 {0}：{1}', index+1, comment.text)} title={comment.text} onPointerDown={event=>event.stopPropagation()} onClick={event=>{event.stopPropagation();onSelect(comment.id);}}>{index+1}</button>
  </span>))}</>;
}
