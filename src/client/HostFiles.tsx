import {interfaceLanguage, uiText} from './language';
import {BackButton} from './BackButton';
import {useEffect,useState} from 'react';
import {apiHostFile,apiGet,errorText} from './api';
import {Icon} from './icons';
import {bytes} from './formatting';
import {HOST_FILE_DOWNLOAD_LIMIT,type HostFilePage,type HostFilePreview} from '../shared/host-files';
import {RemoteDownload} from './RemoteDownload';
import './host-files.css';

function fileQuery(path:string){return `path=${encodeURIComponent(path)}`;}

export function HostFilesPanel({onAdd,addDisabled=false,addLabel='加入 Magic Space'}:{onAdd:(path:string)=>void;addDisabled?:boolean;addLabel?:string}){
  const [request,setRequest]=useState({path:'',search:'',offset:0,tick:0});
  const [page,setPage]=useState<HostFilePage|null>(null),[pathInput,setPathInput]=useState(''),[search,setSearch]=useState('');
  const [loading,setLoading]=useState(true),[error,setError]=useState('');
  const [selected,setSelected]=useState(''),[preview,setPreview]=useState<HostFilePreview|null>(null),[image,setImage]=useState('');
  const [previewLoading,setPreviewLoading]=useState(false),[previewError,setPreviewError]=useState('');
  useEffect(()=>{
    const controller=new AbortController();setLoading(true);setError('');
    const query=new URLSearchParams({search:request.search,offset:String(request.offset)});if(request.path)query.set('path',request.path);
    void apiGet<HostFilePage>(`/api/host/files?${query}`,controller.signal,15000).then(value=>{
      if(controller.signal.aborted)return;
      setPage(old=>request.offset&&old?.path===value.path?{...value,items:[...new Map([...old.items,...value.items].map(item=>[item.path,item])).values()]}:value);
      setPathInput(value.path);
    }).catch(cause=>{if(!controller.signal.aborted)setError(errorText(cause));}).finally(()=>{if(!controller.signal.aborted)setLoading(false);});
    return()=>controller.abort();
  },[request]);
  useEffect(()=>{
    const controller=new AbortController();let objectUrl='';
    setPreview(null);setImage('');setPreviewError('');setPreviewLoading(!!selected);
    if(selected)void (async()=>{
      try{
        const value=await apiGet<HostFilePreview>(`/api/host/files/preview?${fileQuery(selected)}`,controller.signal);
        if(controller.signal.aborted)return;
        if(value.path!==selected||!/^[a-f0-9]{64}$/.test(value.revision))throw Error('文件位置已变化，请重新选择。');
        setPreview(value);
        if(value.kind==='image'&&/^image\/(png|jpeg|gif|webp)$/.test(value.mime??'')){
          const file=await apiHostFile(value.path,value.revision,controller.signal);if(controller.signal.aborted)return;
          objectUrl=URL.createObjectURL(new Blob([file],{type:value.mime}));setImage(objectUrl);
        }
      }catch(cause){if(!controller.signal.aborted)setPreviewError(errorText(cause));}
      finally{if(!controller.signal.aborted)setPreviewLoading(false);}
    })();
    return()=>{controller.abort();if(objectUrl)URL.revokeObjectURL(objectUrl);};
  },[selected]);
  const navigate=(path:string)=>{setSelected('');setPage(null);setPathInput(path);setSearch('');setRequest(old=>({path,search:'',offset:0,tick:old.tick+1}));};
  return <div className={`host-files-panel ${selected?'has-preview':''}`}>
    {selected&&<BackButton className="host-file-back" onClick={()=>setSelected('')}>{uiText('返回文件列表')}</BackButton>}
    <nav className="host-files-shortcuts" aria-label={uiText('主机常用文件夹')}>{(page?.shortcuts??[{name:'主目录',path:''}]).map(item=><button type="button" key={item.path} onClick={()=>navigate(item.path)}><Icon name="folder" size={14}/>{item.name}</button>)}</nav>
    <form className="host-files-path" onSubmit={event=>{event.preventDefault();navigate(pathInput.trim());}}><button type="button" aria-label={uiText('上一级文件夹')} disabled={!page?.parent||loading} onClick={()=>navigate(page!.parent!)}>↑</button><input aria-label={uiText('主机文件夹路径')} placeholder={uiText('主目录')} value={pathInput} onChange={event=>setPathInput(event.target.value)} autoCapitalize="none" autoCorrect="off" spellCheck={false}/><button type="submit">{uiText('前往')}</button><button type="button" aria-label={uiText('刷新文件夹')} onClick={()=>{setSelected('');setRequest(old=>({...old,offset:0,tick:old.tick+1}));}}><Icon name="refresh" size={16}/></button></form>
    <form className="host-files-search" onSubmit={event=>{event.preventDefault();setSelected('');setPage(null);setRequest(old=>({...old,search:search.trim(),offset:0,tick:old.tick+1}));}}><input aria-label={uiText('筛选当前文件夹')} placeholder={uiText('按名称筛选当前文件夹')} value={search} onChange={event=>setSearch(event.target.value)} maxLength={200}/><button type="submit">{uiText('筛选')}</button></form>
    {error&&<p className="host-files-error" role="alert">{uiText(error)}</p>}
    <div className="host-files-content"><section className="host-files-list" aria-label={uiText('主机文件列表')}>
      {loading&&<p role="status">{uiText('正在读取文件夹…')}</p>}
      {!loading&&!error&&page&&!page.items.length&&<p>{request.search?uiText('未找到匹配的文件或文件夹。'):uiText('此文件夹没有可显示的文件。')}</p>}
      <ul>{page?.items.map(item=><li key={item.path}><button type="button" aria-label={`${item.directory?uiText('打开文件夹'):uiText('查看文件')} ${item.name}`} aria-current={!item.directory&&selected===item.path?'true':undefined} onClick={()=>item.directory?navigate(item.path):setSelected(item.path)}><Icon name={item.directory?'folder':'file'}/><span><strong>{item.name}</strong><small>{item.directory?uiText('文件夹'):bytes(item.size??0)} · {new Date(item.modifiedAt).toLocaleString(interfaceLanguage())}</small></span>{item.directory&&<Icon name="chevron" size={14}/>}</button></li>)}</ul>
      {page?.nextOffset!=null&&<button type="button" className="button" disabled={loading} onClick={()=>setRequest(old=>({...old,offset:page.nextOffset!}))}>{uiText('加载更多（已显示 ')}{page.items.length} / {page.total}）</button>}
    </section><section className="host-file-preview" aria-label={uiText('文件预览')}>
      {selected?<>
        {preview&&<><h3>{preview.name}</h3><p>{bytes(preview.size)} · {new Date(preview.modifiedAt).toLocaleString(interfaceLanguage())}</p><div className="host-file-actions"><button type="button" className="button primary" disabled={addDisabled||previewLoading} onClick={()=>onAdd(preview.path)}><Icon name="plus" size={14}/>{addLabel}</button><RemoteDownload className="button" path={`/api/host/files/download?${fileQuery(preview.path)}&revision=${preview.revision}`} download={preview.name} disabled={preview.size>HOST_FILE_DOWNLOAD_LIMIT||previewLoading}><Icon name="file" size={14}/>{uiText('下载到当前设备')}</RemoteDownload></div>{preview.size>HOST_FILE_DOWNLOAD_LIMIT&&<p>{uiText('文件超过 50 MB，请在主机上打开。')}</p>}</>}
        {previewLoading&&<p role="status">{uiText('正在读取预览…')}</p>}
        {previewError&&<p className="host-files-error" role="alert">{uiText(previewError)}</p>}
        {preview?.kind==='text'&&<>{preview.truncated&&<p>{uiText('仅预览前 256 KiB，下载可查看完整内容。')}</p>}<pre>{preview.text}</pre></>}
        {image&&<img src={image} alt={preview?.name??uiText('文件图片预览')} onError={()=>setPreviewError('此图片无法预览，可以下载后打开。')}/>}
        {preview?.kind==='download'&&<p>{uiText('此文件暂不支持直接预览，下载后可用对应应用打开。')}</p>}
      </>:<div className="host-file-placeholder"><Icon name="folder" size={32}/><p>{uiText('选择文件查看详情')}</p><small>{uiText('文本和图片可直接预览，其他文件可下载后打开。')}</small></div>}
    </section></div>
    <footer>{uiText('当前电脑的主目录 · 隐藏文件、应用数据和快捷链接不在浏览范围内。')}</footer>
  </div>;
}
