import {uiText} from '../language';
import {useEffect,useState} from 'react';
import {storeDetailURL,storeExtensionId,storeSearchURL} from '../../../native/desktop/extensions/store.mjs';
import './plugin-center.css';

type Extension={id:string;name:string;version:string;enabled:boolean;active:boolean;permissions:string[];optionalPermissions?:string[];warnings:string[];popup:boolean;options:boolean;error?:string;previousVersion?:string};
type Inventory={version:1;items:Extension[];error:string;cancelled?:boolean;scope?:string};
type Bridge={version:number;capabilities?:{storeInstall?:boolean;updates?:boolean;rollback?:boolean};request:(request:Record<string,unknown>)=>Promise<Inventory|boolean>};
function bridge(){return (window as Window&{cloustraBrowserExtensions?:Bridge}).cloustraBrowserExtensions;}
export function PluginCenter({onBack,shellHeader=false}:{onBack:()=>void;shellHeader?:boolean}){
 const [query,setQuery]=useState(''),[link,setLink]=useState('');
 const [inventory,setInventory]=useState<Inventory|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[retry,setRetry]=useState<{request:Record<string,unknown>;message:string}|null>(null);
 const native=bridge()?.version===1,oneClick=bridge()?.capabilities?.storeInstall===true,canUpdate=bridge()?.capabilities?.updates===true,canRollback=bridge()?.capabilities?.rollback===true;
 async function run(request:Record<string,unknown>,message=''){
  const current=bridge();if(!current){setError('请在更新后的云舱桌面客户端打开浏览器扩展。');return;}
  setBusy(true);setError('');setNotice('');setRetry(null);
  try{const result=await current.request(request);if(typeof result==='object'&&result){setInventory(result);setNotice(result.cancelled?'已取消操作。':message);}else if(message)setNotice(message);}
  catch(reason){setError(reason instanceof Error?reason.message:'扩展操作失败。');if(['install','update','rollback','enable'].includes(String(request.action)))setRetry({request,message});}
  finally{setBusy(false);}
 }
 useEffect(()=>{if(native)void run({action:'list'});},[native]);
 const searchURL=storeSearchURL(query);
 function store(url:string){void run({action:'store',url});}
 return <main className="application-center plugin-center" aria-label={uiText('浏览器扩展')}>
  {!shellHeader&&<header className="application-center-heading"><div><span className="eyebrow">CLOUSTRA · PLUGINS</span><h1>{uiText('浏览器扩展')}</h1><p>{uiText('在云舱桌面浏览器中安装或管理兼容的 Chrome 扩展。')}</p></div><button type="button" className="button" onClick={onBack}>{uiText('返回应用中心')}</button></header>}
   <section aria-label={uiText('Chrome 扩展')} id="chrome-extension-panel">
    <div className="plugin-store-card"><div className="plugin-store-heading"><span className="application-center-mark" aria-hidden="true">✦</span><div><h2>{uiText('Chrome 扩展商店')}</h2><p>{oneClick?uiText('在官方商店打开扩展详情页，点击地址栏旁的「安装到云舱」。也可在下方粘贴链接安装。'):uiText('在官方商店查找扩展，复制详情页链接，回到这里安装。新版桌面客户端支持详情页一键安装。')}</p></div></div>
     <form className="plugin-store-form" onSubmit={event=>{event.preventDefault();if(native)store(searchURL);}}><label>{uiText('搜索商店')}<input type="search" maxLength={200} value={query} onChange={event=>setQuery(event.target.value.slice(0,200))} placeholder={uiText('搜索翻译、阅读、开发工具…')}/></label>
      {native?<button type="submit" className="button" disabled={busy}>{uiText('搜索商店')}</button>:<a className="button" href={searchURL} target="_blank" rel="noopener noreferrer">{uiText('搜索商店 ↗')}</a>}
      {native?<button type="button" className="button" disabled={busy} onClick={()=>store(storeSearchURL())}>{uiText('浏览商店')}</button>:<a className="button" href={storeSearchURL()} target="_blank" rel="noopener noreferrer">{uiText('浏览商店 ↗')}</a>}
     </form>
     <form className="plugin-store-form" onSubmit={event=>{event.preventDefault();try{const id=storeExtensionId(link);void run({action:'install',id},'扩展已加载。请刷新需要使用扩展的网页。');}catch(reason){setError((reason as Error).message);}}}>
      <label>{uiText('商店链接或扩展 ID')}<input type="text" value={link} maxLength={2048} onChange={event=>setLink(event.target.value)} placeholder="https://chromewebstore.google.com/detail/…"/></label>
      <button className="button primary" type="submit" disabled={!native||busy||!link.trim()}>{uiText('安装到云舱浏览器')}</button>
     </form>
    </div>
    <aside className="plugin-compatibility"><strong>{uiText('兼容性与安装范围')}</strong><p>{uiText('支持加载兼容的 Manifest V3 扩展。Electron 仅实现部分 Chrome API，成功加载不代表所有功能可用。安装前会显示扩展申请的权限；不授予本地文件访问权限。')}</p><p>{uiText('扩展仅作用于当前桌面客户端的网页会话，不加载到工作台、Agent 任务页或其他设备的浏览器。重新启动后会恢复已启用扩展；支持更新的客户端可以检查商店版本并保留上一安装版本用于恢复。')}</p><a href="https://www.electronjs.org/docs/latest/api/extensions" target="_blank" rel="noopener noreferrer">{uiText('查看内核支持范围 ↗')}</a></aside>
    {native&&!canUpdate&&<p role="status">{uiText('当前桌面客户端支持安装；更新与版本回退需要升级桌面客户端。')}</p>}
    {!native&&<p className="plugin-center-notice" role="status">{uiText('此页面可浏览商店。安装与管理扩展需要更新后的云舱桌面客户端；普通网页和旧版客户端无法加载浏览器扩展。')}</p>}
    {busy&&<p role="status">{uiText('正在处理扩展… 下载最多等待 60 秒，安装确认会在桌面弹出。')}</p>}{notice&&<p role="status">{uiText(notice)}</p>}{error&&<p role="alert">{uiText(error)}</p>}{retry&&<button type="button" disabled={busy} onClick={()=>void run(retry.request,retry.message)}>{uiText('重试上次操作')}</button>}
    <section className="plugin-installed" aria-label={uiText('已安装的 Chrome 扩展')}><header><div><h2>{uiText('已安装扩展')}{inventory?` · ${inventory.items.length}`:''}</h2><p>{inventory?.scope??uiText('当前桌面客户端网页会话')}</p></div><button type="button" className="button" disabled={!native||busy} onClick={()=>void run({action:'list'})}>{uiText('刷新列表')}</button></header>
     {inventory?.error&&<p role="alert">{uiText(inventory.error)}</p>}
     {inventory&&!inventory.error&&!inventory.items.length&&<p>{uiText('尚未安装 Chrome 扩展。可从上方商店查找并安装。')}</p>}
     {inventory?.items.map(item=><article className="plugin-extension-card" key={item.id} aria-label={item.name}><header><div><h3>{item.name}</h3><small>{item.version} · {item.active?uiText('已加载'):item.enabled?uiText('加载失败'):uiText('已停用')}</small></div><label><input type="checkbox" aria-label={uiText('启用')+item.name} checked={item.enabled} disabled={busy} onChange={event=>void run({action:'enable',id:item.id,enabled:event.target.checked},'已更新扩展状态。请刷新相关网页。')}/>{uiText('启用')}</label></header>
      <code>{item.id}</code>{item.error&&<p role="alert">{uiText(item.error)}</p>}{item.warnings.map(warning=><p key={warning}>{uiText(warning)}</p>)}
      <details><summary>{uiText('权限与网站范围（')}{item.permissions.length+(item.optionalPermissions?.length??0)}）</summary><ul>{item.permissions.map(permission=><li key={permission}>{permission}</li>)}{item.optionalPermissions?.map(permission=><li key={'optional:'+permission}>{uiText('可选：')}{permission}</li>)}</ul></details>
      <div className="plugin-extension-actions"><button type="button" className="button" disabled={busy||!canUpdate} onClick={()=>void run({action:'update',id:item.id},'已核对商店版本；如有更新已安装，并保留上一版本。')}>{uiText('检查更新')}</button>{item.previousVersion&&<button type="button" className="button" disabled={busy||!canRollback} onClick={()=>void run({action:'rollback',id:item.id},'已恢复上一安装版本，请刷新相关网页。')}>{uiText('恢复上一版本 ')}{item.previousVersion}</button>}{(item.error||item.enabled&&!item.active)&&<button type="button" className="button" disabled={busy} onClick={()=>void run({action:'enable',id:item.id,enabled:true})}>{uiText('重试加载')}</button>}{item.popup&&<button type="button" className="button" disabled={busy||!item.active} onClick={()=>void run({action:'popup',id:item.id})}>{uiText('打开扩展')}</button>}{item.options&&<button type="button" className="button" disabled={busy||!item.active} onClick={()=>void run({action:'options',id:item.id})}>{uiText('扩展设置')}</button>}
       <button type="button" className="button" disabled={busy} onClick={()=>store(storeDetailURL(item.id))}>{uiText('商店详情')}</button><button type="button" className="button" disabled={busy} onClick={()=>void run({action:'uninstall',id:item.id},'扩展已卸载。请刷新相关网页。')}>{uiText('卸载')}</button>
      </div>
     </article>)}
    </section>
   </section>
 </main>;
}
