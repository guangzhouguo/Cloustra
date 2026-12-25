import {uiText,connectInterfaceLanguage,useInterfaceLanguage} from '../language';
import {wordAutomationSnapshot,previewWordOperation,applyWordOperation,disposeWordAutomation,wordEditorRevision,rememberWordAssistance,undoWordAssistance} from './word-automation';
import {wordSnapshot,applyWordSuggestion} from './word-assistance';
import {useCallback,useEffect,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import type {Editor,DocumentChange} from '@docx-editor.dev/core';
import {keepWordCaretVisible} from './keyboard-caret';
import {WordCanvas,fitZoom} from './WordCanvas';
import {OfficeDirtySignal,deferredOfficeStatus} from './editor-updates';
import {OFFICE_MESSAGE} from '../office-frame-client';
import '@docx-editor.dev/core/styles/editor.css';
import './frame.css';
const instance=crypto.randomUUID();
const zoomLevels=[.5,.75,1,1.25,1.5,2];
function OfficeFrame(){
  useInterfaceLanguage();
  const [document,setDocument]=useState<{bytes:Uint8Array;title:string}|null>(null),[theme,setTheme]=useState<'light'|'dark'>('light'),[locked,setLocked]=useState(false),[zoom,setZoom]=useState('fit'),[toolsOpen,setToolsOpen]=useState(false),[keyboard,setKeyboard]=useState(false),[page,setPage]=useState({current:1,count:1});
  const editor=useRef<Editor|null>(null),session=useRef(''),cleanup=useRef<(()=>void)|null>(null);
  const replies=useRef<MessagePort|null>(null);
  const send=useCallback((type:string,extra:Record<string,unknown>={})=>{
    const message={channel:OFFICE_MESSAGE,session:session.current,type,...extra};
    if(replies.current)replies.current.postMessage(message);else window.parent.postMessage(message,window.location.origin);
  },[]);
  const dirty=useRef<OfficeDirtySignal|null>(null);if(!dirty.current)dirty.current=new OfficeDirtySignal(()=>send('change'));
  const changed=useCallback((change:DocumentChange)=>{if(!change.source)dirty.current?.changed();},[]);
  const save=useCallback(()=>send('save'),[send]);
  const fontError=useCallback(()=>send('warning',{message:'部分字体未能加载，当前使用替代显示，请核对分页。'}),[send]);
  useEffect(()=>{
    const receive=(event:MessageEvent)=>{
      if(event.source!==window.parent||event.origin!==window.location.origin||event.data?.channel!==OFFICE_MESSAGE)return;
      const data=event.data;
      if(data.type==='probe'){if(!session.current)send('boot',{instance});return;}
      if(data.type==='load'&&!session.current&&typeof data.session==='string'&&data.bytes instanceof ArrayBuffer&&data.bytes.byteLength<=50*1024*1024){
        replies.current=event.ports[0]??null;session.current=data.session;setTheme(data.theme==='dark'?'dark':'light');setLocked(data.locked===true);setKeyboard(data.keyboard===true);setDocument({bytes:new Uint8Array(data.bytes),title:typeof data.title==='string'?data.title.slice(0,512):'Word 文档'});return;
      }
      if(data.session!==session.current||!session.current)return;
      if(data.type==='word-assistance'&&typeof data.requestId==='string'){
        try{
          if(!editor.current)throw Error('编辑器尚未就绪。');
          if(data.operation==='snapshot-v2'){const paragraphs=wordSnapshot(editor.current,true);send('word-assistance-result',{requestId:data.requestId,value:{paragraphs,context:wordAutomationSnapshot(editor.current,paragraphs)}});}
          else if(data.operation==='preview')send('word-assistance-result',{requestId:data.requestId,value:previewWordOperation(editor.current,data.suggestion)});
          else if(data.operation==='undo-assistance'){undoWordAssistance(editor.current);send('word-assistance-result',{requestId:data.requestId,value:true});}
          else if(data.operation==='snapshot')send('word-assistance-result',{requestId:data.requestId,value:wordSnapshot(editor.current)});
          else if(data.operation==='apply'){
            if(editor.current.getEditingMode()==='viewing')throw Error('当前编辑器只读。');
            if(data.suggestion?.type==='operation'||data.suggestion?.type==='editor-command'){void applyWordOperation(editor.current,data.suggestion,data.previewId).then(()=>send('word-assistance-result',{requestId:data.requestId,value:true})).catch(error=>send('word-assistance-result',{requestId:data.requestId,error:error instanceof Error?error.message:'操作未完成。'}));}
            else if(data.suggestion?.type==='unsupported')throw Error(data.suggestion.reason);
            else{const before=wordEditorRevision(editor.current);applyWordSuggestion(editor.current,data.suggestion);rememberWordAssistance(editor.current,before);send('word-assistance-result',{requestId:data.requestId,value:true});}
          }
        }catch(error){send('word-assistance-result',{requestId:data.requestId,error:error instanceof Error?error.message:'修改建议无法处理。'});}
      }
      if(data.type==='saved')dirty.current?.saved();
      if(data.type==='state'){setTheme(data.theme==='dark'?'dark':'light');setLocked(data.locked===true);setKeyboard(data.keyboard===true);}
      if(data.type==='serialize'&&typeof data.requestId==='string'){
        if(!editor.current){send('serialized',{requestId:data.requestId,error:'编辑器尚未就绪。'});return;}
        void editor.current.save().then(bytes=>send('serialized',{requestId:data.requestId,bytes})).catch(()=>send('serialized',{requestId:data.requestId,error:'文档无法整理为 DOCX，修改仍保留。'}));
      }
    };
    window.addEventListener('message',receive);send('boot',{instance});
    return()=>{window.removeEventListener('message',receive);replies.current?.close();replies.current=null;cleanup.current?.();if(editor.current)disposeWordAutomation(editor.current);};
  },[]);
  useEffect(()=>{
    if(!keyboard)return;
    const paper=window.document.querySelector<HTMLElement>('.docx-editor__scroll-container');
    if(paper)return keepWordCaretVisible(paper);
  },[keyboard,document]);
  const ready=useCallback((value:Editor)=>{
    editor.current=value;
    const update=()=>setPage(previous=>{const next={current:value.getCurrentPage(),count:value.getTotalPages()};return previous.current===next.current&&previous.count===next.count?previous:next;});
    cleanup.current?.();const status=deferredOfficeStatus(update),a=value.on('selectionChange',status.schedule),b=value.on('change',status.schedule);cleanup.current=()=>{a();b();status.dispose();};update();send('ready');
  },[send]);
  useEffect(()=>{window.document.documentElement.dataset.theme=theme;},[theme]);
  return <main className="word-frame" data-theme={theme} data-tools-open={toolsOpen} data-keyboard={keyboard}>
    {document?<><div className="word-editor" inert={locked||undefined}><WordCanvas document={document} theme={theme} locked={locked} onReady={ready} onChange={changed} onSave={save} onFontError={fontError} onZoom={setZoom}/></div><footer className="word-status"><span>{uiText('第 ')}{page.current} / {page.count}{uiText(' 页')}</span><button className="word-small-tools" aria-expanded={toolsOpen} onClick={()=>setToolsOpen(value=>!value)}>{toolsOpen?uiText('收起工具'):uiText('格式工具')}</button><label>{uiText('缩放 ')}<select aria-label={uiText('Word 缩放')} value={zoom} onChange={event=>{if(event.target.value==='fit')editor.current?.setZoomMode(fitZoom);else editor.current?.setZoom(Number(event.target.value));}}><option value="fit">{uiText('适应宽度')}</option>{zoom!=='fit'&&!zoomLevels.includes(Number(zoom))&&<option value={zoom}>{Math.round(Number(zoom)*100)}%</option>}{zoomLevels.map(value=><option key={value} value={value}>{Math.round(value*100)}%</option>)}</select></label></footer></>:<p role="status">{uiText('正在打开 Word 文档…')}</p>}
  </main>;
}
connectInterfaceLanguage(()=>createRoot(document.getElementById('root')!).render(<OfficeFrame/>));
