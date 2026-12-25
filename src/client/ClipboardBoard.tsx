import {interfaceLanguage, uiText} from './language';
import {type CSSProperties,useCallback,useEffect,useRef,useState} from 'react';
import {BOARD_COUNT,type BoardItem} from '../shared/clipboard';
import {ApiResponseError,errorText} from './api';
import {copyItem,listBoard,pushBoard,removeBoardItems} from './clipboard-board';
import {copiedDraft} from './draft-clipboard-data';
import {Icon} from './icons';

function size(n:number){return n<1024?n+' B':n<1048576?(n/1024).toFixed(1)+' KB':(n/1048576).toFixed(1)+' MB';}
function time(t:number){return new Date(t).toLocaleString(interfaceLanguage(),{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false});}
type Download={id:string;percent:number};
function Row({item,copied,copy,percent,disabled}:{item:BoardItem;copied:boolean;copy:()=>void;percent?:number;disabled:boolean}){
 const link=item.kind==='text'&&/^https?:\/\/\S+$/i.test(item.text!.trim());
 const name=item.name||item.text;
 const action=uiText('复制');
 const loading=percent!==undefined;
 const fill=copied?100:percent??0;
 return <li>
  <button className="cb-row" data-state={copied?'copied':loading?'loading':undefined}
   style={{'--cb-fill':fill+'%'} as CSSProperties} aria-label={action+' · '+name} aria-busy={loading} onClick={copy} disabled={disabled}>
   <span className={'cb-badge '+(link?'link':item.kind)}>{item.thumbnail?<img alt="" src={'data:image/jpeg;base64,'+item.thumbnail}/>:<Icon name={link?'external':item.kind==='text'?'menu':'file'}/>}</span>
   <span className="cb-main"><strong className={link?'cb-link':''} dir="auto">{name}</strong>
    <small>{item.kind==='text'?link?uiText('链接'):uiText('文字'):size(item.size)} · {time(item.created)}</small>
   </span>
   {loading?<span className="cb-percent">{percent}%</span>:
    <span className={copied?'cb-ok':'cb-copy'} aria-hidden="true"><Icon name={copied?'check':'copy'}/></span>}
  </button>
  {loading&&<span className="cb-sr" role="progressbar" aria-label={uiText('正在从主机下载')} aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}/>}
 </li>;
}

export function ClipboardBoard({close}:{close:()=>void}){
 const [items,setItems]=useState<BoardItem[]>([]),[ready,setReady]=useState(false);
 const [draft,setDraft]=useState(''),[files,setFiles]=useState<File[]>([]);
 const [busy,setBusy]=useState(false),[drag,setDrag]=useState(false);
 const [error,setError]=useState(''),[readError,setReadError]=useState('');
 const [download,setDownload]=useState<Download>();
 const scope=useRef<string>(undefined),cancel=useRef<AbortController>(undefined);
 const [remove,setRemove]=useState<string[]>(),[copied,setCopied]=useState('');
 const input=useRef<HTMLInputElement>(null),picture=useRef<HTMLInputElement>(null),list=useRef<HTMLOListElement>(null);
 const life=useRef<AbortController>(null),revision=useRef<string>(undefined),sequence=useRef(0),locked=useRef(false);
 const identity=useRef(''),timer=useRef<ReturnType<typeof setTimeout>>(undefined);
 const text=draft.trim()?draft:'',count=Number(!!text)+files.length;
 const refresh=useCallback(async()=>{
  const signal=life.current?.signal;if(!signal||signal.aborted)return;
  const order=++sequence.current;
  try{
   const next=await listBoard(revision.current,signal);
   if(signal.aborted||order!==sequence.current)return;
   if(scope.current!==next.scope){
    scope.current=next.scope;identity.current='';setCopied('');setError('');
    setItems([]);setRemove(undefined);
   }
   if(next.items){
    const update=next.items;
    setItems(update);revision.current=next.revision;
    setRemove(ids=>ids?.some(id=>update.some(row=>row.id===id))?ids:undefined);
   }
   setReady(true);setReadError('');
  }catch(e){if(!signal.aborted&&order===sequence.current){
   const unsupported=e instanceof ApiResponseError&&(e.status===404||e.code==='PUBLIC_ROUTE_DENIED');
   setReadError(unsupported?'此主机不支持共享剪贴板，请先更新主机。':errorText(e)||'无法读取剪贴板，请点击右上角刷新。');
   setReady(false);revision.current=undefined;
   setItems([]);setRemove(undefined);setCopied('');
  }}
 },[]);
 useEffect(()=>{
  const ctrl=new AbortController();life.current=ctrl;
  let tick:ReturnType<typeof setTimeout>;
  async function watch(){
   clearTimeout(tick);
   if(document.hidden||ctrl.signal.aborted)return;
   if(!locked.current)await refresh();
   if(!ctrl.signal.aborted&&!document.hidden){clearTimeout(tick);tick=setTimeout(watch,5000);}
  }
  void watch();document.addEventListener('visibilitychange',watch);
  return()=>{ctrl.abort();clearTimeout(tick);clearTimeout(timer.current);document.removeEventListener('visibilitychange',watch);};
 },[refresh]);
 function operate(job:(signal:AbortSignal)=>Promise<void>,item?:BoardItem){
  const signal=life.current?.signal;if(!signal||signal.aborted||locked.current)return;
  const ctrl=new AbortController(),active=AbortSignal.any([ctrl.signal,signal]);
  if(item&&(item.kind!=='text'||item.partial)){cancel.current=ctrl;setDownload({id:item.id,percent:0});}
  sequence.current++;locked.current=true;setBusy(true);setError('');setCopied('');clearTimeout(timer.current);
  void job(active).catch(e=>{if(!active.aborted)setError(errorText(e));}).finally(()=>{
   ctrl.abort();cancel.current=undefined;setDownload(undefined);
   locked.current=false;if(!signal.aborted)setBusy(false);
  });
 }
 function transfer(item:BoardItem,signal:AbortSignal){
  let percentage=0;
  return {scope:scope.current,progress:(loaded:number,total:number)=>{
   // Leave the final step for verification and the system clipboard write.
   const next=Math.min(99,Math.floor(100*loaded/Math.max(1,total)));
   if(!signal.aborted&&next>percentage){percentage=next;setDownload({id:item.id,percent:next});}
  }};
 }
 function add(incoming:File[]){
  if(locked.current||!incoming.length)return;
  if(count+incoming.length>BOARD_COUNT){setError('一次最多发送 5 条，请分批添加。');return;}
  identity.current='';setFiles(old=>old.concat(incoming));setError('');
 }
 function send(){
  if(!count||!ready)return;
  operate(async signal=>{
   identity.current ||= crypto.randomUUID();
   await pushBoard(identity.current,text,files,signal,scope.current);signal.throwIfAborted();
   identity.current='';setFiles([]);setDraft('');await refresh();
   if(list.current)list.current.scrollTop=0;
  });
 }
 function copy(item:BoardItem){
  operate(async signal=>{
   try{
    await copyItem(item,signal,transfer(item,signal));signal.throwIfAborted();
    setCopied(item.id);timer.current=setTimeout(()=>setCopied(''),1250);
   }catch(e){
    signal.throwIfAborted();
    if(e instanceof DOMException&&e.name==='NotAllowedError')setError('无法写入剪贴板，请在当前窗口允许复制后重试。');
    else setError(item.kind==='text'&&!item.partial?'文字复制失败，请重试。':'原件复制失败，请点击该条重试。');
   }
  },item);
 }
 function confirmRemoval(ids:string[]){
  operate(async signal=>{await removeBoardItems(ids,signal,scope.current);setRemove(undefined);await refresh();});
 }
 function back(){setRemove(undefined);setError('');}
 const current=items.find(i=>i.id===copied);
 return <div className="cb-board" onDragOver={e=>{if(e.dataTransfer.types.includes('Files')){e.preventDefault();setDrag(true);}}}
  onDragLeave={e=>{if(!(e.relatedTarget instanceof Node)||!e.currentTarget.contains(e.relatedTarget))setDrag(false);}}
  onDrop={e=>{e.preventDefault();setDrag(false);if(!remove)add(Array.from(e.dataTransfer.files));}}>
  <div className="cb-head">
   <span className="cb-logo"><Icon name="paste"/></span>
   <div className="cb-main"><h2>{uiText('剪贴板 ')}<small>{ready?items.length:'–'} / 5</small></h2>
    <small aria-live="polite">{download?uiText('正在复制…'):current?.kind==='file'&&!window.cloustraClipboardFile?uiText('附件已复制，可粘贴到云舱会话输入栏'):current?uiText('已复制到本机'):scope.current?uiText('账号共享 · 点击复制，按需下载'):uiText('点击复制到本机 · 仅保留最新 5 条')}</small></div>
   {download?<button className="cb-cancel" onClick={()=>cancel.current?.abort()}>{uiText('取消')}</button>:<button className="cb-tool" title={uiText('刷新')} aria-label={uiText('刷新剪贴板')} disabled={busy} onClick={()=>void refresh()}><Icon name="refresh"/></button>}
   <button className="cb-tool" title={uiText('关闭')} aria-label={uiText('关闭剪贴板')} onClick={close}><Icon name="close"/></button>
  </div>
  {remove?<div className="cb-detail">
   <strong>{uiText('清空当前这组内容？')}</strong>
   <p>{scope.current?uiText('这个账号的所有设备都会同步删除。'):uiText('连接这台主机的其他设备也将看不到这些内容。')}</p>
   <div className="cb-tools"><button disabled={busy} onClick={back}>{uiText('取消')}</button><button className="cb-danger" disabled={busy} onClick={()=>confirmRemoval(remove)}>{uiText('确认删除')}</button></div>
  </div>:<>
   <ol ref={list} className="cb-list">
    {items.map(item=><Row key={item.id} item={item} copied={copied===item.id} copy={()=>copy(item)} percent={download?.id===item.id?download.percent:undefined} disabled={busy}/>)}
    {!items.length&&<li className="cb-empty">{readError?<span role="alert">{uiText(readError)}</span>:ready?uiText('还没有内容，在下方发送文字、图片或文件。'):uiText('正在读取…')}</li>}
   </ol>
   <div className="cb-compose">
    {files.length>0&&<div className="cb-chips">{files.map((f,i)=><button key={i} title={f.name} disabled={busy} onClick={()=>{identity.current='';setFiles(files.filter((_,n)=>n!==i));}}><Icon name={f.type.startsWith('image/')?'image':'file'}/><span>{f.name}</span><Icon name="close"/></button>)}</div>}
    <textarea rows={2} value={draft} readOnly={busy} aria-label={uiText('剪贴板输入栏')} placeholder={uiText('输入文字，或粘贴图片、文件…')} spellCheck={false}
     onChange={e=>{identity.current='';setDraft(e.target.value);setError('');}}
     onPaste={e=>{
      const data=e.clipboardData,saved=copiedDraft(data.getData('text/html'));
      const incoming=saved?.files??Array.from(data.files);
      if(incoming.length){e.preventDefault();add(incoming);}
     }}
     onKeyDown={e=>{
      if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing&&e.keyCode!==229&&(e.metaKey||e.ctrlKey||matchMedia('(pointer:fine)').matches)){e.preventDefault();send();}
     }}/>
    <div className="cb-tools">
     <input hidden ref={input} type="file" multiple onChange={e=>{add(Array.from(e.target.files??[]));e.target.value='';}}/>
     <input hidden ref={picture} type="file" multiple accept="image/*" onChange={e=>{add(Array.from(e.target.files??[]));e.target.value='';}}/>
     <button className="cb-tool" title={uiText('添加文件')} aria-label={uiText('添加文件')} disabled={busy} onClick={()=>input.current?.click()}><Icon name="attach"/></button>
     <button className="cb-tool" title={uiText('添加图片')} aria-label={uiText('添加图片')} disabled={busy} onClick={()=>picture.current?.click()}><Icon name="image"/></button>
     <button className="cb-clear" disabled={!items.length||busy} onClick={()=>setRemove(items.map(i=>i.id))}>{uiText('清空')}</button>
     <small>{uiText('Enter 发送 · Shift + Enter 换行')}</small>
     <button className="cb-send" disabled={busy||!count||!ready} onClick={send}><Icon name="arrow"/>{uiText('发送')}{count>1?' '+count+uiText(' 条'):''}</button>
    </div>
   </div>
  </>}
  {error&&<div role="alert" className="cb-alert">{uiText(error)}</div>}
  {drag&&<div className="cb-drop">{uiText('松开以添加附件')}</div>}
 </div>;
}
