import {uiText} from './language';
import {useEffect,useState} from 'react';
import type {SearchHit} from '../shared/unified-search';
import {isLocalContentAccess,errorText} from './api';
import {checkCollectionSource,findCollectionFolder,readCollectionFolder,type CollectionFolder} from './file-collection-destination';

interface Props {hit:SearchHit;destination?:string}

export function FileCollectionPreview({hit,destination=''}:Props) {
  if(!isLocalContentAccess()) return null;
  return <Preview key={JSON.stringify([hit.id,hit.path,hit.mtime,destination])} hit={hit} destination={destination}/>;
}

function Preview({hit,destination=''}:Props) {
  const [name,setName]=useState('');
  const [manual,setManual]=useState<string|null>(null);
  const [folder,setFolder]=useState<CollectionFolder|null>(null);
  const [unresolved,setUnresolved]=useState(false);
  const [error,setError]=useState('');
  useEffect(()=>{
    const controller=new AbortController();
    void checkCollectionSource(hit,controller.signal).then(value=>{if(!controller.signal.aborted)setName(value);})
      .catch(reason=>{if(!controller.signal.aborted)setError(errorText(reason));});
    return ()=>controller.abort();
  },[hit.id,hit.path,hit.mtime,hit.kind]);
  useEffect(()=>{
    if(!name) return;
    const controller=new AbortController();
    async function load(){
      const result=manual===null
        ? await findCollectionFolder(destination,name,controller.signal)
        : {current:await readCollectionFolder(manual||undefined,name,controller.signal),unresolved:false};
      if(!controller.signal.aborted){setFolder(result.current);setUnresolved(result.unresolved);}
    }
    void load().catch(reason=>{if(!controller.signal.aborted)setError(errorText(reason));});
    return ()=>controller.abort();
  },[manual,name,destination]);
  function choose(id:string){
    if(id===manual) return;
    setError('');setUnresolved(false);setFolder(null);setManual(id);
  }
  const place=['主机文件库',...(folder?.breadcrumbs.map(item=>item.name)??[])].join(' / ');
  return <section aria-label={uiText('收录预览')}>
    <h4>{uiText('收录预览')}</h4>
    {error?<p role="alert">{uiText(error)}</p>:!folder?<p role="status">{uiText('正在核对来源和目标文件夹…')}</p>:<>
      <p>{uiText('来源　')}{hit.path}</p>
      {unresolved?<p role="status">{uiText('找不到指定的文件夹“')}{destination}{uiText('”。请选择已有位置。')}</p>:<>
        <p>{uiText('拟新增副本　')}{place} / {name}</p>
        {folder.conflict&&<p>{uiText('此处已有同名条目，收录时文件库会为新副本添加序号。')}</p>}
        <p>{uiText('此预览只展示拟收录的副本，原件保留在原位置。')}</p>
      </>}
      <nav aria-label={uiText('收录目标文件夹')}>
        <button type="button" className="button" onClick={()=>choose('')}>{uiText('主机文件库')}</button>
        {folder.breadcrumbs.map(item=><button key={item.id} type="button" className="button" onClick={()=>choose(item.id)}>{item.name}</button>)}
      </nav>
      {folder.folders.length>0&&<label>{uiText('进入子文件夹')}<select value="" onChange={event=>choose(event.target.value)}>
          <option value="">{uiText('选择文件夹')}</option>
          {folder.folders.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      </label>}
    </>}
  </section>;
}
