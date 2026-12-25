import {uiText} from './language';
import type {WordAssistanceEditor} from '../shared/word-assistance';
import {lazy,Suspense,useState} from 'react';
import {OfficeBoundary} from './OfficeBoundary';
import {OfficeContentEditor} from './OfficeContentEditor';
import type {UwDocument} from '../shared/uw-documents';
import type {RegisterOfficeSave} from './office-save';
const loadDocx=()=>import('./DocxWorkspace').then(module=>({default:module.DocxWorkspace}));
const DocxWorkspace=lazy(loadDocx);
const ExcelWorkspace=lazy(()=>import('./ExcelWorkspace').then(module=>({default:module.ExcelWorkspace})));
export interface OfficeEditorProps {
  doc:UwDocument;locked:boolean;onDirtyChange:(dirty:boolean)=>void;onBusyChange:(busy:boolean)=>void;
  onSaved:(document:UwDocument)=>void;onDone:()=>void;onRegisterSave?:RegisterOfficeSave;onAssist?:()=>void;onRegisterWordAssistance?:(editor:WordAssistanceEditor|null)=>void;
}
const idle=()=>{};

/** The native text fields and the layout iframe start independently. Once a
 * paragraph is touched the text editor keeps ownership, including its IME,
 * local draft and save handler. A late frame can never replace that draft. */
function MobileWordWorkspace(props:OfficeEditorProps){
  const [phase,setPhase]=useState<'opening'|'rich'|'text'|'failed'>('opening');
  const [dirty,setDirty]=useState(false),[busy,setBusy]=useState(false);
  const [Layout,setLayout]=useState(()=>DocxWorkspace);
  const showText=phase!=='rich',startRich=phase==='opening'||phase==='rich';
  const claim=()=>setPhase(current=>current==='opening'?'text':current);
  const fail=()=>setPhase(current=>current==='opening'?'failed':current);
  const requestLayout=()=>{if(dirty||busy||props.locked||phase==='opening')return;if(phase==='failed')setLayout(()=>lazy(loadDocx));setPhase('opening');};
  return <div className="office-workspace mobile-word" data-phase={phase}>
    {startRich&&<div key="layout" className="mobile-word-layout" inert={showText||undefined} aria-hidden={showText||undefined}>
      <OfficeBoundary onFailure={fail}><Suspense fallback={null}>
        <Layout {...props} onDirtyChange={showText?idle:props.onDirtyChange} onBusyChange={showText?idle:props.onBusyChange}
          onRegisterSave={showText?undefined:props.onRegisterSave} onLayoutReady={()=>setPhase(current=>current==='opening'?'rich':current)}
          onStartupFailure={fail} onLightweight={()=>setPhase('text')}/>
      </Suspense></OfficeBoundary></div>}
    {showText&&<div key="text" className="mobile-word-front" onFocusCapture={e=>{if(e.target.matches('textarea,select'))claim();}} onPointerDownCapture={e=>{if(e.target instanceof Element&&e.target.closest('textarea,select'))claim();}}>
      <OfficeContentEditor {...props} phoneWord onDirtyChange={v=>{if(v)claim();setDirty(v);props.onDirtyChange(v);}} onBusyChange={v=>{setBusy(v);props.onBusyChange(v);}}/>
      <div className="mobile-word-tools">{phase==='opening'?<small>{uiText('正在加载完整排版…')}</small>:<button type="button" disabled={dirty||busy||props.locked} onClick={requestLayout}>{phase==='failed'?uiText('重试完整排版'):uiText('切换排版模式')}</button>}
        {props.onAssist&&<button type="button" onClick={()=>{requestLayout();props.onAssist?.();}}>{uiText('会话辅助')}</button>}<button type="button" onClick={props.onDone}>{uiText('浏览与批注')}</button></div>
    </div>}
  </div>;
}

export function OfficeWorkspace(props:OfficeEditorProps){
  const [lightweight,setLightweight]=useState(false),[dirty,setDirty]=useState(false),[busy,setBusy]=useState(false);
  const [phone]=useState(()=>window.matchMedia('(max-width:650px), (max-width:950px) and (pointer:coarse)').matches);
  if(phone&&props.doc.originalKind==='docx'&&props.doc.visualEditing===true)return <MobileWordWorkspace key={props.doc.threadId+':'+props.doc.id} {...props}/>;
  const rich=props.doc.originalKind==='docx'&&props.doc.visualEditing===true&&!lightweight;
  const shared={...props,onDirtyChange:(value:boolean)=>{setDirty(value);props.onDirtyChange(value);},onBusyChange:(value:boolean)=>{setBusy(value);props.onBusyChange(value);}};
  return <div className="office-workspace">
    {props.doc.originalKind==='docx'&&!rich&&<div className="office-workspace-switch"><span>{rich?uiText('Word 可视化编辑'):uiText('Word 轻量文字编辑')}</span>{props.doc.visualEditing===true?<button disabled={dirty||busy||props.locked} onClick={()=>setLightweight(value=>!value)}>{rich?uiText('切换轻量模式'):uiText('切换排版模式')}</button>:<small>{uiText('升级主机后可使用排版编辑')}</small>}</div>}
    <OfficeBoundary key={`${props.doc.id}:${rich}`}><Suspense fallback={<p role="status">{uiText('正在加载本地文档编辑器…')}</p>}>{props.doc.originalKind==='xlsx'?<ExcelWorkspace {...shared}/>:rich?<DocxWorkspace {...shared} onLightweight={()=>setLightweight(true)}/>:<OfficeContentEditor {...shared}/>}</Suspense></OfficeBoundary>
  </div>;
}
