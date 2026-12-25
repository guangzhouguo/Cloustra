import {uiText,useInterfaceLanguage} from '../language';
import {useEffect,useState} from 'react';
import {indexPageDevices} from '../../../native/desktop/page-devices.mjs';
import {apiGet,apiPost,captureAccessCheck,directSelected,isPairedRoomAccess} from '../api';
import {readAccountDevices,selectedDeviceURL} from '../account-devices';
import {computerBasePath,getAccountScope} from '../computer-scope';

type Device={id:string;name:string;ref?:string;host:boolean;online:boolean};
type Page={id:string;deviceId:string;title:string;site:string;originName:string;originId?:string;online:boolean;moved:boolean;profile:string;transferring:boolean;transferExpiresAt?:number;canReturn:boolean;transferable:boolean;postOffice?:boolean};
type Directory={devices:Device[];pages:Page[];localDelivery?:boolean};
type Group={name:string;key:string;directory?:Directory;href?:string;error?:string;offline?:boolean};

type Source=ReturnType<typeof indexPageDevices>[number];
function PageRow({page,source,send,busy}:{page:Page;source:Source;send?:(page:Page,to:string)=>void;busy:boolean}){
 const options=send&&page.transferable?source.destinations(page.deviceId,page.moved?page.originId:undefined):[];
 const current=source.peers.get(page.deviceId);
 return <li>
  <div><strong>{page.title}</strong>
   <small>{page.site} · {page.profile==='isolated'?uiText('独立任务'):page.moved?uiText('接管中'):current&&current.name!==source.name?uiText('跨设备浏览'):uiText('本机网页')}{!page.online?uiText(' · 离线'):page.transferring?(page.transferExpiresAt?uiText(' · 接管待确认，满 10 分钟自动退回'):uiText(' · 待确认')):''}</small>
   <small>{uiText('网络归属 {0} · 在 {1} 打开',source.name,current?.name??source.name)}</small>
   {current?.connectionName&&<small>{uiText('浏览器连接 · ')}{current.connectionName}</small>}
  </div>
  {send&&page.transferable&&(options.length>0||page.moved)&&<div className="connected-page-actions">
   {options.length>0&&<select value="" disabled={busy} onChange={e=>{
     const target=options.find(d=>!d.unavailable&&d.id===e.target.value);
     if(target?.id)send(page,target.id);
    }} aria-label={uiText('发送到设备 · ')+page.title}>
     <option value="">{uiText('发送到设备…')}</option>
     {options.map(d=><option key={d.name} value={d.id} disabled={!!d.unavailable}>
      {d.name}{d.unavailable==='offline'?uiText(' · 离线'):d.unavailable==='disconnected'?uiText(' · 未连接到 {0} 的网页服务',source.name):''}
     </option>)}
    </select>}
   {page.moved&&<button type="button" disabled={busy||!page.canReturn} onClick={()=>send(page,'origin')}>{uiText('返回原设备')}</button>}
  </div>}
 </li>;
}

export function ConnectedPages(){
 useInterfaceLanguage();
 const [groups,setGroups]=useState<Group[]>([]),[version,refresh]=useState(0);
 const [busy,setBusy]=useState(false),[notice,setNotice]=useState('');
 const room=isPairedRoomAccess(),direct=directSelected(),account=getAccountScope();
 useEffect(()=>{
  setGroups([]);
  if(room)return;
  const controller=new AbortController(),{signal}=controller,check=captureAccessCheck(signal);
  const update=(group:Group)=>{
   if(signal.aborted||direct!==directSelected()||account!==getAccountScope())return;
   check();setGroups(old=>[...old.filter(item=>item.key!==group.key),group].sort((a,b)=>a.key.localeCompare(b.key)));
  };
  async function load(){
   const local={key:'',name:''};
   const active=apiGet<{directory?:Directory}>('/api/browser/pages',signal,10000).catch(()=>null);
   const state=!direct&&computerBasePath()?await readAccountDevices(signal).catch(()=>null):null;
   check();
   if(state&&account&&state.account.id!==account)return;
   if(state)local.name=state.hosts.find(h=>h.id===state.hostId)?.name||local.name;
   const directory=(await active)?.directory;
   if(!state&&directory)local.name=directory.devices.find(d=>d.host)?.name||local.name;
   if(directory||state)update({...local,directory,error:directory?undefined:'暂时无法读取这台设备的网页'});
   if(!state||direct||directSelected())return;
   // Other hosts have independent sessions. Only read same-origin, authenticated
   // metadata. Mutations go through the selected host's normal request transport.
   for(const host of state.hosts){
    if(host.id===state.hostId||new URL(host.url).origin!==location.origin)continue;
    const group={key:host.id,name:host.name,href:selectedDeviceURL(state,host.id)};
    if(!host.online){update({...group,offline:true,error:'设备离线'});continue;}
    update({...group,error:'正在读取…'});
    void fetch(host.url+'api/browser/pages',{credentials:'same-origin',mode:'same-origin',cache:'no-store',redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(10000)])})
     .then(async res=>{
      if(!res.ok)throw Error();
      const data=await res.json();
      if(!Array.isArray(data?.directory?.devices)||!Array.isArray(data.directory.pages))throw Error();
      update({...group,directory:data.directory});
     }).catch(()=>{if(!signal.aborted)update({...group,error:'请打开该设备核对连接和授权。'});});
   }
  }
  void load().catch(()=>{if(!signal.aborted)setGroups([]);});
  return ()=>controller.abort();
 },[version,room,direct,account]);
 const send=async(page:Page,destinationId:string)=>{
  if(busy||room||direct!==directSelected()||account!==getAccountScope())return;
  const directory=groups.find(g=>g.key==='')?.directory;
  if(destinationId!=='origin'&&!directory?.localDelivery&&!directory?.devices.some(d=>d.host&&d.id===destinationId)){
   setNotice('请先更新网页所属主机，才能发送到目标设备的本机网络。');return;
  }
  setBusy(true);setNotice('正在确认交接…');
  try{
   const receipt=await apiPost<{state:string}>('/api/browser/pages/send',{pageId:page.id,sourceId:page.deviceId,destinationId},95000);
   setNotice(receipt.state==='committed'?'网页交接完成。':'请在来源和目标设备核对交接状态。');
  }catch{setNotice('交接未确认，请核对两端网页，不会自动重发。');}
  finally{setBusy(false);refresh(n=>n+1);}
 };
 if(room||!groups.length&&!notice)return null;
 const index=indexPageDevices(groups.map(g=>({key:g.key,name:g.name||uiText('当前主机'),devices:g.directory?.devices??[],offline:g.offline})));
 const deviceSections=(postOffice:boolean)=>groups.map(({key,error,href,directory},i)=>{
  const pages=directory?.pages.filter(page=>(page.postOffice===true)===postOffice)??[];
  if(postOffice&&!pages.length)return null;
  return <section key={key}>
   <h3><span>{index[i].name} · {pages.length===1?uiText('1 个网页'):uiText('{0} 个网页',pages.length)}</span>{href&&<a href={href}>{uiText('打开设备')}</a>}</h3>
   {error&&<p>{uiText(error)}</p>}
   {pages.length>0&&<ul>{pages.map(page=><PageRow key={page.id} page={page}
    source={index[i]} busy={busy} send={key===''?send:undefined}/>)}</ul>}
  </section>;
 });
 const mail=deviceSections(true);
 return <section className="connected-pages" aria-label={uiText('已连接设备的网页')}>
  <header><strong>{uiText('设备网页')}</strong><button type="button" disabled={busy} onClick={()=>refresh(n=>n+1)}>{uiText('刷新目录')}</button></header>
  <p role="status">{uiText(notice||'可发送到已连接的云舱客户端。在普通浏览器里接管本机标签，需要打开云舱客户端。')}</p>
  {deviceSections(false)}
  {mail.some(Boolean)&&<section className="connected-mail-pages" aria-label={uiText('邮局')}>
   <h2>{uiText('邮局')}</h2>
   {mail}
  </section>}
 </section>;
}
