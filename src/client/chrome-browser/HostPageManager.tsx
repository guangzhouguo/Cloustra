import {uiText} from '../language';
import {ConnectedPages} from './ConnectedPages';
import type {ChromeSession} from './ChromeBrowser';

/** The catalogue contains only pages deliberately published for this host. */
export function HostPageManager({session,online}:{session:ChromeSession;online:boolean}){
 const state=session.getSnapshot();
 return <div className="chrome-page-manager" role="dialog" aria-modal="true" aria-label={uiText('管理主机网页')}>
  <header><strong>{uiText('后台网页（')}{state.tabs.length}）</strong><button type="button" aria-label={uiText('关闭网页管理')} onClick={()=>session.managePages(false)}>×</button></header>
  <p>{uiText('查看当前主机保留的页面，接管原页面即可继续浏览、登录。其他设备正在操作的页面会保留。')}</p>
  {state.managementError&&<p role="alert">{uiText(state.managementError)}</p>}
  <ul>{state.tabs.map(tab=>{const elsewhere=tab.interaction?.controlled&&!tab.interaction.isController;let host='';try{host=new URL(tab.url).hostname;}catch{}
   const disabled=!online||!!elsewhere||state.busy||state.closingTabs.includes(tab.tabId);
   return <li key={tab.tabId}><div><strong>{tab.title||uiText('新标签页')}</strong><small>{elsewhere?uiText('其他设备正在使用'):tab.interaction?.isController?uiText('当前设备使用中'):uiText('可接管')} · {host}</small></div><button type="button" disabled={disabled} onClick={()=>void session.manageSelect(tab.tabId)}>{tab.interaction?.isController?uiText('打开'):uiText('接管')}</button><button type="button" disabled={disabled} onClick={()=>void session.closeTab(tab.tabId)}>{state.closingTabs.includes(tab.tabId)?uiText('正在关闭…'):uiText('关闭')}</button></li>;
  })}</ul>
  {!state.tabs.length&&<p>{uiText('没有保留的远程页面。')}</p>}
  {online&&<ConnectedPages/>}
 </div>;
}
