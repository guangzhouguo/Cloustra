import {uiText} from './language';
import {useState,useSyncExternalStore} from 'react';
import {downloadTasks} from './download-tasks';
import {computerBasePath} from './computer-scope';
import {bytes} from './formatting';
import './download-tasks.css';
export function DownloadTasks(){
 const all=useSyncExternalStore(downloadTasks.subscribe,downloadTasks.snapshot,downloadTasks.snapshot),[open,setOpen]=useState(false),rows=all.filter(row=>row.scope===computerBasePath()),active=rows.filter(row=>row.state==='running').length;
 if(!rows.length)return null;
 return <aside className="download-tasks" aria-label={uiText('下载任务')}><button type="button" aria-expanded={open} onClick={()=>setOpen(!open)}>{uiText('↓ 下载')}{active?` · ${active}`:''}</button>{open&&<section aria-label={uiText('下载列表')}><header><strong>{uiText('下载')}</strong><button type="button" aria-label={uiText('收起下载列表')} onClick={()=>setOpen(false)}>×</button></header><p>{uiText('关闭文件预览后，下载会继续。云端和直连重试都会复用可用的已校验缓存，文件变化后重新下载。')}</p><ul>{[...rows].reverse().map(row=><li key={row.id}><strong title={row.name}>{row.name}</strong><span role="status">{row.state==='running'?`${row.owner} · ${bytes(row.received)}${row.total?' / '+bytes(row.total):uiText(' · 准备下载')}`:row.state==='complete'?uiText('已交给浏览器保存'):row.state==='cancelled'?uiText('已取消'):uiText('下载失败：')+row.error}</span>{row.state==='running'?<button type="button" onClick={()=>downloadTasks.cancel(row.id)}>{uiText('取消下载')}</button>:<>{(row.state==='failed'||row.state==='cancelled')&&<button type="button" onClick={()=>downloadTasks.start(row.path,row.name)}>{uiText('重试下载')}</button>}<button type="button" onClick={()=>downloadTasks.dismiss(row.id)}>{uiText('移除记录')}</button></>}</li>)}</ul></section>}</aside>;
}
