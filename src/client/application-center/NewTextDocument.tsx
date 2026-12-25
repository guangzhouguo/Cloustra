import {uiText} from '../language';
import {isOfficeWorkspace} from '../../shared/office-workspace';
import {useEffect,useRef,useState} from 'react';
import {apiPost,errorText,getAccessSignal} from '../api';
import {textCreateSchema} from '../../shared/remote/documents';
import {documentBase,documentMutationFailure,validateDocument} from '../uw-document-client';
import {MAGIC_SPACE_CHANGED} from '../magic-space-client';
import {useToolWindows} from '../ToolWindows';
import {useToolWindowSource} from '../tool-window-sources';
import type {ToolWindowEntry} from '../tool-window-state';
import {ToolWindowFrame} from '../ToolWindowFrame';
import {ScriptTextEditor} from '../ScriptTextEditor';
import {downloadTextDraft} from '../text-draft-download';
import './application-center.css';

export function NewTextDocument({entry,ready}:{entry:ToolWindowEntry;ready:boolean}){
 const store=useToolWindows(),owner=entry.request.owner,source=useToolWindowSource(owner),[name,setName]=useState('untitled.txt'),[text,setText]=useState(''),[saving,setSaving]=useState(false),[uncertain,setUncertain]=useState(false),[error,setError]=useState(''),[closing,setClosing]=useState(false);
 const independent=isOfficeWorkspace(owner.threadId),place=independent?'文档空间':'M 空间';
 const mounted=useRef(true),operation=useRef(false),attempt=useRef<{requestId:string;name:string;text:string}|null>(null),dirty=name!=='untitled.txt'||text!=='';
 const disabled=!ready||source.archived||source.unavailable;
 useEffect(()=>{mounted.current=true;const access=getAccessSignal(),revoke=()=>store.remove(entry.id);access.addEventListener('abort',revoke,{once:true});if(access.aborted)revoke();return()=>{mounted.current=false;access.removeEventListener('abort',revoke);};},[store,entry.id]);
 useEffect(()=>{if(!dirty)return;const warn=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue='';};window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);},[dirty]);
 const save=async()=>{
  if(operation.current||disabled)return;
  const access=getAccessSignal();let request;
  try{
   if(uncertain&&attempt.current)request=attempt.current;
   else {request=textCreateSchema.parse({requestId:attempt.current?.name===name&&attempt.current.text===text?attempt.current.requestId:crypto.randomUUID(),name,text});attempt.current=request;}
  }catch{setError('请输入有效的文本文件名（如 script.py），内容不超过 128 KB。');return;}
  operation.current=true;setSaving(true);setError('');
  try{
   const doc=validateDocument(await apiPost(documentBase(owner.threadId)+'/text/create',request),owner.threadId);
   if(doc.revision!==0||doc.textCreationRequestId!==request.requestId||doc.textEditing!==true)throw Error('主机尚未确认同一次新建，请核对原保存。');
   if(!mounted.current||access.aborted)return;
   window.dispatchEvent(new CustomEvent(MAGIC_SPACE_CHANGED,{detail:{threadId:owner.threadId}}));
   store.open({kind:'document',owner,source:{documentId:doc.id}});store.remove(entry.id);
  }catch(reason){if(mounted.current&&!access.aborted){setUncertain(documentMutationFailure(reason,uncertain)==='uncertain');setError(`${(reason as {status?:number})?.status===404?'此主机尚不支持新建脚本，请更新主机。':errorText(reason)} 草稿仍保留。`);}}
  finally{operation.current=false;if(mounted.current)setSaving(false);}
 };
 return <ToolWindowFrame entry={entry} title={uiText('新建文本与脚本')} subtitle={independent?uiText('保存到文档空间'):uiText('保存到{0} · {1}', uiText(place), owner.sessionTitle)} ariaLabel={uiText('新建文本与脚本')} closeLabel={uiText('关闭新建编辑器')} canDetach={false} onRequestClose={()=>{if(saving)return;if(dirty||uncertain)setClosing(true);else store.remove(entry.id);}}><div className="new-text-document">
  <div className="new-text-fields"><label>{uiText('文件名')}<input value={name} disabled={saving||uncertain} onChange={event=>{setName(event.target.value);setError('');}} autoCapitalize="off" autoCorrect="off" spellCheck={false}/></label><select aria-label={uiText('新建文件类型')} disabled={saving||uncertain} value={['txt','py','md'].includes(name.split('.').at(-1)?.toLowerCase()??'')?name.split('.').at(-1)!.toLowerCase():'custom'} onChange={event=>setName(value=>value.replace(/\.[^.]*$/,'')+'.'+event.target.value)}><option value="custom" disabled>{uiText('按文件名')}</option><option value="txt">{uiText('文本 .txt')}</option><option value="py">Python .py</option><option value="md">Markdown .md</option></select></div>
  <p>{independent?uiText('保存位置：文档空间'):uiText('文件所属会话：')+owner.sessionTitle}{uiText(' · 编辑与保存')}</p>
  <ScriptTextEditor name={name} text={text} readOnly={saving||uncertain||disabled} onChange={setText} onSave={()=>void save()}/>
  {error&&<p role="alert">{uiText(error)}</p>}{disabled&&<p role="status">{uiText('当前文件来源主机暂不可写，草稿仍保留。')}</p>}
  <div className="new-text-actions"><button className="button primary" type="button" disabled={saving||disabled} onClick={()=>void save()}>{saving?uiText('正在保存…'):uncertain?uiText('核对同一次保存'):independent?uiText('保存到文档空间'):uiText('保存到 M 空间')}</button><button className="button" type="button" onClick={()=>downloadTextDraft(name,text)}>{uiText('下载草稿')}</button><small>{uiText('新文件 · 尚未保存到')}{place}</small></div>
  {closing&&<div className="new-text-close" role="alert"><span>{uncertain?uiText('保存结果仍待核对；关闭前可先下载草稿。'):uiText('草稿尚未保存，确认关闭？')}</span><button className="button" type="button" onClick={()=>setClosing(false)}>{uiText('继续编辑')}</button><button className="button" type="button" onClick={()=>store.remove(entry.id)}>{uiText('放弃并关闭')}</button></div>}
 </div></ToolWindowFrame>;
}
