import {stableWorkspace} from './workspace-release';
import {uiText} from './language';
import {AccountAdministration} from './AccountAdministration';
import {AccountDevices,useAccountDevices} from './AccountDevices';
import {useContext,useEffect,useState} from 'react';
import {BrowserWorkspace} from './AndroidWorkspaceNavigation';
import {webDeviceURL} from './web-workspace';
import {apiGet,apiPost,errorText,getAccessMode} from './api';
import {computerBasePath} from './computer-scope';
import {useDirectConnection} from './DirectConnection';
import type {ComputerSetup} from '../shared/computer-connection';
import './computers.css';

interface Computer {id:string;name:string;platform:string;url:string;online:boolean}
/** The catalog is global; actual session requests remain path-scoped. */
export function ComputerPicker(){
 const account=useAccountDevices(),direct=useDirectConnection();
 const cloudCatalog=!(getAccessMode()==='public'&&direct.preference==='direct');
 const web=useContext(BrowserWorkspace);
 const [computers,setComputers]=useState<Computer[]>([]);
 useEffect(()=>{
  // The hub catalog has no direct counterpart. Keep an already loaded list,
  // but do not read it on workspace remount until the user selects cloud again.
  if(!cloudCatalog)return;
  let active=true;const controller=new AbortController();
  void fetch('/api/computers',{credentials:'same-origin',signal:controller.signal}).then(r=>r.ok?r.json():null).then(value=>{
   if(active&&Array.isArray(value?.computers))setComputers(value.computers.filter((c:Computer)=>typeof c.name==='string'&&(c.id==='main'?c.url==='/':/^[a-f0-9-]{36}$/i.test(c.id)&&c.url===`/computers/${c.id}/`)));
  }).catch(()=>{});return()=>{active=false;controller.abort();};
 },[cloudCatalog]);
 if(account)return <AccountDevices/>;
 if(computers.length<2)return null;
 const current=computerBasePath().split('/')[2]??'main';
 return <label className="computer-picker">{uiText('电脑')}<select aria-label={uiText('切换电脑')} value={current} onChange={event=>{const computer=computers.find(c=>c.id===event.target.value);if(computer)window.location.assign(web?webDeviceURL(computer.url):computer.url);}}>{computers.map(c=><option key={c.id} value={c.id}>{c.name}{c.online?'':uiText(' · 离线')}</option>)}</select></label>;
}

type Setup=ComputerSetup;
export function ComputerSettings(){
 const [accountsOpen,setAccountsOpen]=useState(false);
 const [setup,setSetup]=useState<Setup|null>(null);
 const [connectionCode,setConnectionCode]=useState('');
 const [pending,setPending]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[restartNeeded,setRestartNeeded]=useState(false);
 const refresh=async()=>{const value=await apiGet<Setup>('/api/computers/setup');setSetup(value);setRestartNeeded(value.restartRequired===true);};
 useEffect(()=>{if(getAccessMode()==='local')void refresh().catch(cause=>setError(errorText(cause)));},[]);
 if(getAccessMode()!=='local')return null;
 const action=async(run:()=>Promise<void>)=>{if(pending)return;setPending(true);setError('');setNotice('');try{await run();}catch(cause){setError(errorText(cause));}finally{setPending(false);}};
 const activate=async()=>{
  try{
   await apiPost('/api/computers/restart',{});setNotice('接入已保存，正在启用连接，页面会重新载入…');
   await new Promise(resolve=>setTimeout(resolve,1800));
   for(let attempt=0;attempt<15;attempt++){
    try{const state=await apiGet<Setup>('/api/computers/setup',undefined,2000);if(state.configured&&!state.restartRequired){window.location.reload();return;}}catch{}
    await new Promise(resolve=>setTimeout(resolve,1000));
   }
  }catch{/* A lost activation reply must never cause another enrollment or restart. */}
  throw new Error('接入已保存，连接启用状态尚未确认。请刷新页面检查；仍未启用时可点击「启用连接」或通过安装包里的启动入口重新打开。请勿重新提交连接密码。');
 };
 const enroll=()=>action(async()=>{
  const input={connectionCode:connectionCode.trim()};
  const result=await apiPost<{url:string}>('/api/computers/enroll',input);
  setConnectionCode('');setSetup(current=>current?{...current,configured:true,owner:false,url:result.url,restartRequired:true}:current);
  setRestartNeeded(true);setNotice('接入已保存，正在启用连接…');await activate();
 });
 const development=!stableWorkspace&&setup?.channel==='development';
 const address=stableWorkspace&&setup?.channel==='development'?setup.url:setup?.mobileUrl||setup?.url;
 return <section className="content-card computer-settings" aria-label={uiText('电脑接入')}><h3>{uiText('电脑接入')}</h3>
  <p>{uiText('连接云端后，可在手机或浏览器访问这台电脑。本机功能可独立使用，模型登录、会话和文件仍由本机管理。')}</p>
  {!setup&&!error&&<p>{uiText('正在读取连接状态…')}</p>}
  {setup?.configured&&<>
   <p>{development?uiText('本机连接已配置，实时状态请查看章鱼设备图。'):restartNeeded?uiText('本机接入已保存，等待启用连接。'):uiText('本机已启用云端连接。')}</p>
   {restartNeeded&&setup.channel==='stable'&&<><button className="button primary" disabled={pending} onClick={()=>void action(activate)}>{uiText('启用连接')}</button><p className="settings-explanation">{uiText('启用本机连接后，才能从其他设备访问这台电脑。此操作不需要管理其他电脑的权限。')}</p></>}
   {address&&<section className="mobile-share-address" aria-label={uiText('手机访问网址')}>
    <span>{uiText('手机访问网址')}{development?uiText(' · 当前开发版'):''}</span>
    <a href={address} target="_blank" rel="noreferrer">{address}</a>
    <button className="button" onClick={()=>{void navigator.clipboard.writeText(address).then(()=>setNotice('手机访问网址已复制。')).catch(()=>setError('请手动复制上方手机访问网址。'));}}>{uiText('复制网址')}</button>
   </section>}
   {development&&setup.mobileUrl&&setup.url!==setup.mobileUrl&&<p className="settings-explanation">{uiText('手机日常使用上方开发版网址；电脑固定入口仍保留，不会因更新改变。')}</p>}
  </>}
  {setup&&setup.channel!=='stable'&&setup.channel!=='development'&&<p>{uiText('当前主机未提供可验证的版本通道，请更新主机后设置电脑连接。')}</p>}
  {setup&&!setup.configured&&setup.channel==='stable'&&<>
   <form onSubmit={e=>{e.preventDefault();void enroll();}}><h4>{uiText('连接云端')}</h4><label>{uiText('连接密码')}<input autoComplete="off" type="password" required maxLength={1024} value={connectionCode} onChange={e=>setConnectionCode(e.target.value)}/></label><button className="button primary" disabled={pending||!connectionCode.trim()}>{uiText('连接云端')}</button><p>{uiText('粘贴维护者开发版提供的完整连接密码。连接后，在「公网连接」中授权手机或浏览器。')}</p></form>
  </>}
  {setup?.enrollmentMessage&&<p role="status">{uiText(setup.enrollmentMessage)}</p>}
  {development&&<section aria-label={uiText('帐号连接')}><h4>{uiText('帐号连接')}</h4>
   <p>{uiText('在云舱 App 左上角的章鱼中使用邮箱注册并激活，或登录已有帐号；本机自动加入云端，并创建开发预览。其他电脑登录同一帐号即可自动接入，手机和平板登录后选择要访问的电脑。')}</p>
   <p>{uiText('设备切换和连接状态统一在章鱼设备图查看，无需逐台填写连接密码。')}</p>
   {setup.canManage&&<><button className="button primary" onClick={()=>setAccountsOpen(true)}>{uiText('帐号与邀请码')}</button><p>{uiText('按帐号查看已接入设备、在线数量和专属邀请码。')}</p></>}
  </section>}
  {development&&accountsOpen&&setup.canManage&&<AccountAdministration onClose={()=>setAccountsOpen(false)}/>}
  {error&&<p className="mobile-access-error" role="alert">{uiText(error)}</p>}{notice&&<p className="mobile-access-notice" role="status">{uiText(notice)}</p>}
 </section>;
}
