import {useEffect,useState} from 'react';
import {apiGet,errorText} from '../api';
import {Icon} from '../icons';
import {uiText} from '../language';
import './room-folder-picker.css';

interface Page {path:string;folders:string[];more:boolean}
export function RoomFolderPicker({value,disabled,onChange}:{value:string;disabled:boolean;onChange:(path:string|null)=>void}){
  const [browse,setBrowse]=useState<{path:string;offset:number}|null>(null);
  const [page,setPage]=useState<Page|null>(null),[error,setError]=useState('');
  const open=(path:string,offset=0)=>{setError('');setPage(null);setBrowse({path,offset});};
  useEffect(()=>{
    if(!browse||disabled)return;
    const controller=new AbortController();
    const query=new URLSearchParams({path:browse.path,offset:String(browse.offset)});
    void apiGet<Page>('/api/workspace/folders?'+query,controller.signal).then(result=>{
      if(controller.signal.aborted)return;
      if(result.path!==browse.path||!Array.isArray(result.folders))throw Error(uiText('无法打开此文件夹，请检查主机上的访问权限。'));
      setPage(result);
    }).catch(cause=>{if(!controller.signal.aborted)setError(errorText(cause));});
    return ()=>controller.abort();
  },[browse,disabled]);
  const parent=browse?.path.split('/').slice(0,-1).join('/')??'';
  return <fieldset className="room-folders" disabled={disabled}>
    <legend>{uiText('文件保存位置')}</legend>
    <div className="room-folder-bar"><Icon name="folder" size={19}/><span dir="auto">{value}</span>
      <button type="button" className="town-secondary" onClick={()=>browse?setBrowse(null):open('')}>{browse?uiText('收起'):uiText('选择文件夹')}</button>
    </div>
    {browse&&<div className="room-folder-browser">
      <div className="room-folder-bar">
        <button type="button" disabled={!browse.path} onClick={()=>open(parent)}>{uiText('上一级')}</button>
        <span dir="auto">~/{browse.path}</span>
      </div>
      <div className="room-folder-list" key={browse.path+':'+browse.offset}>
        {error?<p role="alert">{uiText(error)}</p>:!page?<p role="status">{uiText('加载中…')}</p>:<>
          {page.folders.map(folder=><button type="button" key={folder} onClick={()=>open([page.path,folder].filter(Boolean).join('/'))}>
            <Icon name="folder" size={17}/><span>{folder}</span><span aria-hidden="true">›</span>
          </button>)}
          {!page.folders.length&&<p className="town-muted">{uiText('没有子文件夹')}</p>}
          {browse.offset>0&&<button type="button" onClick={()=>open(browse.path,browse.offset-100)}>{uiText('上一页')}</button>}
          {page.more&&<button type="button" onClick={()=>open(browse.path,browse.offset+100)}>{uiText('下一页')}</button>}
        </>}
      </div>
      <div className="room-folder-bar">
        <button type="button" onClick={()=>{onChange(null);setBrowse(null);}}>{uiText('恢复默认位置')}</button>
        <button className="town-secondary" type="button" disabled={!page?.path} onClick={()=>{onChange('~/'+page!.path);setBrowse(null);}}>{uiText('使用此文件夹')}</button>
      </div>
    </div>}
  </fieldset>;
}
