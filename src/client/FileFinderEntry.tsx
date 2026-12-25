import {uiText} from './language';
import {lazy,Suspense,useState} from 'react';
import {isLocalContentAccess} from './api';

const Search=lazy(()=>import('./UnifiedSearch').then(module=>({default:module.UnifiedSearch})));

export function FileFinderEntry({query}:{query:string}) {
  const [open,setOpen]=useState(false);
  if(!isLocalContentAccess()) return null;
  return <div className="file-finder-entry">
    <button type="button" className="button" aria-expanded={open} onClick={()=>setOpen(value=>!value)}>
      {open?uiText('收起文件查找'):uiText('按描述查找本机文件')}
    </button>
    {open&&<Suspense fallback={<p role="status">{uiText('正在打开文件查找…')}</p>}><Search filesOnly initialQuery={query}/></Suspense>}
  </div>;
}
