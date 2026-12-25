import {uiText} from '../language';
import {isLibraryWorkspace,isOfficeWorkspace} from '../../shared/office-workspace';
import {useState} from 'react';
import type {UwDocument} from '../../shared/uw-documents';
import type {ToolWindowOwner} from '../tool-window-state';
import {useToolWindows} from '../ToolWindows';
import {applicationRegistry,openRegisteredDocument} from './catalog';
import {useDisabledApplications} from './plugin-preferences';

interface Props {
  document:UwDocument;
  owner:ToolWindowOwner;
  disabled?:boolean;
  followSource?:boolean;
  onOpened?:()=>void;
  variant?:'select'|'buttons';
}
export function DocumentOpenWith({document,owner,disabled,followSource,onOpened,variant='select'}:Props){
  const store=useToolWindows(),disabledPlugins=useDisabledApplications();
  const [error,setError]=useState('');
  const openers=applicationRegistry.openers(document,disabledPlugins);
  if(!openers.length)return variant==='buttons'?<p>{uiText('已安装的应用中没有可打开此文件的工具。')}</p>:null;

  function open(openerId:string){
    try{
      if(isLibraryWorkspace(owner.threadId)){
        const usingOnlyOffice=openerId==='onlyoffice/editor';
        const other=store.getSnapshot().some(({request})=>request.owner.computerBase===owner.computerBase&&request.owner.threadId===owner.threadId&&(
          usingOnlyOffice?request.kind==='document'&&request.source&&'documentId' in request.source&&request.source.documentId===document.id:
          request.kind==='application'&&request.pluginId==='onlyoffice'&&request.documentId===document.id));
        if(other){setError('原件已在另一个编辑器中打开。请先保存并关闭该标签，再切换打开方式。');return;}
      }
      if(!openRegisteredDocument({store,owner,document,openerId,followSource,sessionTab:!isOfficeWorkspace(owner.threadId)&&!isLibraryWorkspace(owner.threadId)})){
        setError('文件来源或可用应用已改变，请重新选择。');
        return;
      }
      setError('');
      onOpened?.();
    }catch(reason){setError(reason instanceof Error?reason.message:'文件暂时无法打开。');}
  }
  return <div className="document-open-with">
    {variant==='buttons'?openers.map(opener=>
      <button type="button" key={opener.id} disabled={disabled} onClick={()=>open(opener.id)}>{uiText(opener.label)}</button>
    ):<select aria-label={document.name+uiText(' 的打开方式')} value="" disabled={disabled} onChange={event=>open(event.target.value)}>
      <option value="" disabled>{uiText('打开方式…')}</option>
      {openers.map(opener=><option key={opener.id} value={opener.id}>{uiText(opener.label)}</option>)}
    </select>}
    {error&&<small role="alert">{uiText(error)}</small>}
  </div>;
}
