import {uiText} from '../language';
import {Icon} from '../icons';
import {useRef,useState} from 'react';
import {OFFICE_WORKSPACE_ID} from '../../shared/office-workspace';
import {uploadUwDocument,errorText} from '../api';
import {useToolWindows} from '../ToolWindows';
import {computerBasePath} from '../computer-scope';
import {applicationRegistry,openRegisteredDocument} from './catalog';
import {disabledApplications} from './plugin-preferences';
export function ApplicationQuickStart({ready,onLaunch,onFiles,onSessionFiles}:{ready:boolean;onLaunch:(id:string)=>void;onFiles?:()=>void;onSessionFiles?:()=>void}){
 const picker=useRef<HTMLInputElement>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),store=useToolWindows();
 const disabled=disabledApplications();
 const open=async(file:File)=>{if(busy||!ready)return;setBusy(true);setError('');try{const doc=await uploadUwDocument(OFFICE_WORKSPACE_ID,file);if(!openRegisteredDocument({store,owner:{threadId:doc.threadId,computerBase:computerBasePath(),sessionTitle:'文档空间'},document:doc}))throw Error('请先安装支持此文件格式的应用。');}catch(e){setError(errorText(e));}finally{setBusy(false);}};
 return <section className="market-file-actions" aria-label={uiText('开始工作')}>
  <button className="market-file-open" type="button" disabled={!ready||busy} onClick={()=>picker.current?.click()} aria-label={uiText('打开设备文件')}><Icon name="folder" size={17}/>{busy?uiText('正在打开…'):uiText('打开文件')}</button>
  <details><summary>{uiText('更多文件操作')}</summary><div>
   {onFiles&&<button className="button" type="button" onClick={onFiles}>{uiText('浏览主机文件')}</button>}
   {onSessionFiles&&<button className="button" type="button" onClick={onSessionFiles}>{uiText('浏览会话文件')}</button>}
   {[['word','新建或打开 Word'],['excel','新建或打开 Excel'],['script','新建或打开文本']].map(([id,label])=><button className="button" type="button" key={id} disabled={!ready||busy||disabled.has(id)} onClick={()=>onLaunch(id)}>{uiText(label)}</button>)}
  </div><p>{uiText('设备文件会复制到文档空间。主机文件可从文件中心编辑原件。')}</p></details>
  <input ref={picker} hidden type="file" accept={[...new Set(applicationRegistry.list().filter(p=>!disabled.has(p.id)).flatMap(p=>p.extensions??[]))].map(v=>'.'+v).join(',')} onChange={event=>{const file=event.currentTarget.files?.[0];event.currentTarget.value='';if(file)void open(file);}}/>{error&&<p role="alert">{uiText(error)}</p>}
 </section>;
}
