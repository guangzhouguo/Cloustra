import {uiText} from './language';
import {DocumentLocation} from './DocumentLocation';
import {useEffect,useRef} from 'react';
import {apiOfficeCopy} from './api';
import {readOfficeFile} from './document-reads';
import {documentBase} from './uw-document-client';
import {sheetSnapshot,applySheetSuggestion,excelRange,sheetBlock} from './sheet-live-assistance';
import type {SheetContext} from '../shared/sheet-assistance';
import {DocumentDraftStatus} from './DocumentDraftStatus';
import {useMemo,useState} from 'react';
import type {UwOfficeBlock} from '../shared/uw-documents';
import type {OfficeEditorProps} from './OfficeWorkspace';
import {OfficeSheet} from './OfficeSheet';
import {excelAddress,excelColumn} from './office-content-client';
import {useOfficeContentEditor} from './use-office-content-editor';
import './excel-workspace.css';

export function ExcelWorkspace(props:OfficeEditorProps){
 const {localDraft,restoreDraft,content,draft,error,setError,loading,saving,uncertain,changed,save,retry,disabled}=useOfficeContentEditor(props);
 const captures=useRef(new Map<string,SheetContext>()),lastAI=useRef<{stamp:number;value:NonNullable<typeof draft.current>}|null>(null);
 const [range,setRange]=useState('A1');
 const [sheetIndex,setSheetIndex]=useState(0),[origin,setOrigin]=useState({row:1,column:1}),[address,setAddress]=useState('A1'),[active,setActive]=useState('A1'),[focused,setFocused]=useState(true);
 const section=content?.sections[sheetIndex]??content?.sections[0];
 const cells=useMemo(()=>new Map(section?.blocks.filter(block=>block.address).map(block=>[block.address!.toUpperCase(),block])??[]),[section]);
 const cell:UwOfficeBlock=section?(cells.get(active)??{id:`${section.id}:cell:${active}`,address:active,text:'',valueType:'string'}):{id:'',text:''};
 const move=(row:number,column:number)=>{const point={row:Math.min(1048576,Math.max(1,row)),column:Math.min(16384,Math.max(1,column))};setOrigin(point);const next=`${excelColumn(point.column)}${point.row}`;setActive(next);setAddress(next);setRange(next);};
 const select=(value:string,extend=false)=>{if(extend)setRange(active+':'+value);else if(!range.includes(':'))setRange(value);setActive(value);setAddress(value);};
 useEffect(()=>{if(!content||!section||!draft.current){props.onRegisterWordAssistance?.(null);return;}const current=draft.current;props.onRegisterWordAssistance?.({snapshot:async()=>{const sheet=sheetSnapshot(content,current,section,range);while(captures.current.size>=5)captures.current.delete(captures.current.keys().next().value!);captures.current.set(sheet.id,sheet);return {sheet,paragraphs:[]};},apply:async value=>{if(disabled)throw Error('请等待保存完成后再修改。');const stamp=applySheetSuggestion(content,current,value,captures.current);if(stamp!==null)lastAI.current={stamp,value:current};changed();},undoLast:async()=>{const prior=lastAI.current;if(!prior||prior.value!==current)throw Error('没有可撤销的当前 AI 修改。');current.undoIfCurrent(prior.stamp);lastAI.current=null;changed();},exportFile:async()=>{const changes=current.changes(),bytes=changes.length?await apiOfficeCopy(documentBase(props.doc.threadId,props.doc.id)+'/native-copy',{requestId:crypto.randomUUID(),revision:props.doc.revision,changes}):await readOfficeFile(props.doc);return new File([bytes],props.doc.name,{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});}});return()=>props.onRegisterWordAssistance?.(null);},[content,section,range,disabled]);
 return <section className={`excel-workspace${focused?' is-focused':''}`} aria-label={uiText('Excel 表格编辑器')}>
  <div className="excel-actions">
   <button type="button" className="primary" disabled={!draft.current?.dirty||saving||props.locked} onClick={()=>void save()}>{saving?uiText('正在保存…'):uncertain?uiText('核对同一次保存'):uiText('保存 Excel')}</button>
   <button type="button" disabled={!draft.current?.canUndo||disabled} onClick={()=>{draft.current?.undo();changed();}}>{uiText('撤销')}</button>
   <button type="button" disabled={!draft.current?.canRedo||disabled} onClick={()=>{draft.current?.redo();changed();}}>{uiText('重做')}</button>
   {props.doc.kind==='pdf'&&<button type="button" onClick={props.onDone}>{uiText('浏览与批注')}</button>}
   <button type="button" aria-pressed={focused} onClick={()=>setFocused(value=>!value)}>{focused?uiText('退出专注'):uiText('专注编辑')}</button>
   {props.onAssist&&<button type="button" onClick={props.onAssist}>{uiText('会话辅助')}</button>}
   <small>{loading?uiText('正在读取表格…'):draft.current?.dirty?uiText('有未保存修改'):content?uiText('已保存'):uiText('尚未打开')}</small>
   <details className="excel-help"><summary>{uiText('更多')}</summary><p>{content?.notice??uiText('支持 XLSX 单元格、公式和多工作表。')}{uiText(' 每次保存最多 500 处修改。保存后更新计算预览；表格内显示输入的公式。')}</p></details>
  </div>
  <DocumentLocation doc={props.doc}/>
  <DocumentDraftStatus {...localDraft} revision={props.doc.revision} onRestore={restoreDraft} onDismiss={()=>void localDraft.dismiss()}/>
  {error&&<p className="office-content-error" role="alert">{uiText(error)}{!content&&!loading&&<button type="button" onClick={retry}>{uiText('重试')}</button>}</p>}
  {loading&&<p className="office-content-status" role="status">{uiText('正在读取 Excel 文件…')}</p>}
  {section&&draft.current&&<>
   <div className="excel-formula-bar">
    <form onSubmit={event=>{event.preventDefault();const point=excelAddress(address);if(point){move(point.row,point.column);setError('');}else setError('请输入有效单元格地址，例如 A1。');}}>
     <input aria-label={uiText('跳转到单元格')} value={address} disabled={disabled} onChange={event=>setAddress(event.target.value)} autoComplete="off" spellCheck={false}/><button type="submit" disabled={disabled}>{uiText('跳转')}</button>
    </form>
    <label><span aria-hidden="true">fx</span><input aria-label={uiText('单元格内容或公式')} value={draft.current.block(cell).text} disabled={disabled} onChange={event=>{draft.current?.setText(cell,event.target.value);changed();}} autoComplete="off" spellCheck={false}/></label>
   </div>
   <div className="excel-assistance-range"><label>{uiText('AI 范围')}<input aria-label={uiText('AI 单元格范围')} value={range} disabled={disabled} onChange={e=>setRange(e.target.value.toUpperCase())} placeholder="A1:D10"/></label><small>{uiText('可输入范围或按住 Shift 选择另一格，最多 500 格。')}</small><details><summary>{uiText('单元格格式')}</summary><button type="button" disabled={disabled} onClick={()=>{try{const s=sheetSnapshot(content!,draft.current!,section,range);draft.current!.applyBatch(s.cells.map(c=>({id:c.id,...c.value,style:{...c.value.style,bold:!draft.current!.block(cell).style?.bold}})));changed();}catch(e){setError(e instanceof Error?e.message:'范围无效');}}}>{uiText('切换粗体')}</button><label>{uiText('字色')}<input aria-label={uiText('单元格字色')} type="color" disabled={disabled} value={'#'+(draft.current.block(cell).style?.fontColor??'000000')} onChange={e=>{try{const s=sheetSnapshot(content!,draft.current!,section,range);draft.current!.applyBatch(s.cells.map(c=>({id:c.id,...c.value,style:{...c.value.style,fontColor:e.target.value.slice(1)}})));changed();}catch(reason){setError(String(reason));}}}/></label><label>{uiText('底色')}<input aria-label={uiText('单元格底色')} type="color" disabled={disabled} value={'#'+(draft.current.block(cell).style?.fillColor??'FFFFFF')} onChange={e=>{try{const s=sheetSnapshot(content!,draft.current!,section,range);draft.current!.applyBatch(s.cells.map(c=>({id:c.id,...c.value,style:{...c.value.style,fillColor:e.target.value.slice(1)}})));changed();}catch(reason){setError(String(reason));}}}/></label></details></div>
   <OfficeSheet selectedRange={range} key={`${section.id}:${origin.row}:${origin.column}`} section={section} draft={draft.current} origin={origin} disabled={disabled} onChange={changed} activeAddress={active} onSelect={select}/>
   <div className="excel-status-bar">
    <div className="excel-sheet-tabs" role="tablist" aria-label={uiText('工作表')}>{content!.sections.map((sheet,index)=><button type="button" role="tab" aria-selected={sheet.id===section.id} key={sheet.id} onClick={()=>{setSheetIndex(index);move(1,1);}}>{sheet.title}</button>)}</div>
    <details className="excel-range"><summary>{uiText('查看范围')}</summary><nav aria-label={uiText('表格查看范围')}><button type="button" disabled={origin.row<=1} onClick={()=>move(origin.row-1000,origin.column)}>{uiText('上 1000 行')}</button><button type="button" disabled={origin.row>=1048576} onClick={()=>move(origin.row+1000,origin.column)}>{uiText('下 1000 行')}</button><button type="button" disabled={origin.column<=1} onClick={()=>move(origin.row,origin.column-8)}>{uiText('左 8 列')}</button><button type="button" disabled={origin.column>=16384} onClick={()=>move(origin.row,origin.column+8)}>{uiText('右 8 列')}</button></nav></details>
    <small>{section.title} · {active}</small>
   </div>
  </>}
 </section>;
}
