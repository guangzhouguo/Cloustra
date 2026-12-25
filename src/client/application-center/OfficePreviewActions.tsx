import {uiText} from '../language';
import {useEffect,useRef,useState} from 'react';
import {apiFile,captureAccessCheck,getToken,isLocalContentAccess} from '../api';
import {readAccountDevices} from '../account-devices';
import type {UwDocument} from '../../shared/uw-documents';
import {documentBase} from '../uw-document-client';
import {OfficeComponents} from './OfficeComponents';

type Brain={name:string;url:string;account:string;session:string;id:string};
async function brainTarget(signal:AbortSignal):Promise<Brain|undefined>{
 const state=await readAccountDevices(signal);
 const host=state?.hosts.find(h=>h.id===state.account.brainId);
 if(!host||!state||host.id===state.hostId||new URL(host.url).origin!==location.origin||location.protocol!=='https:')return;
 return {name:host.name,url:new URL('api/office-preview',host.url).href,account:state.account.id,session:state.session.id,id:host.id};
}
export function OfficePreviewActions({doc}:{doc:UwDocument}){
 const [brain,setBrain]=useState<Brain>(),[busy,setBusy]=useState(false),[error,setError]=useState(''),[link,setLink]=useState('');
 const [confirm,setConfirm]=useState(false);
 const controller=useRef<AbortController|null>(null);
 const local=isLocalContentAccess();
 useEffect(()=>{
  const active=new AbortController();controller.current=active;
  const signal=active.signal;
  void brainTarget(signal).then(t=>{if(!signal.aborted)setBrain(t);}).catch(()=>{});
  return ()=>active.abort();
 },[]);
 useEffect(()=>()=>{if(link)URL.revokeObjectURL(link);},[link]);
 async function preview(target?:Brain){
  const active=controller.current;
  if(!active||busy)return;
  const signal=AbortSignal.any([active.signal,AbortSignal.timeout(120000)]);
  const verify=captureAccessCheck(signal);
  setBusy(true);setError('');setLink('');setConfirm(false);
  try{
   const endpoint=target?.url??'/api/office-preview';
   const init:RequestInit={credentials:'same-origin',redirect:'error',cache:'no-store',signal};
   const check=await fetch(endpoint,init);
   if(!check.ok)throw Error('无法确认预览服务，请检查登录和设备连接。');
   const proof=await check.json();
   if(!proof.ready)throw Error(target?'主机尚未安装办公预览组件。':'请先在本机安装办公预览组件。');
   const headers:Record<string,string>={'Content-Type':'application/octet-stream','X-Office-Format':doc.name.split('.').pop()!.toLowerCase()};
   const source=documentBase(doc.threadId,doc.id)+'/download?revision='+doc.revision;
   if(doc.downloadUrl!==source||!/^\/(?:api\/uw\/codex\/sessions)\//.test(source))throw Error('当前文件不支持直接转换，请下载后重新打开。');
   verify();
   const file=await apiFile(source,signal);
   if(target){
    const current=await brainTarget(signal);
    if(current?.url!==target.url||current.account!==target.account||current.session!==target.session||proof.brainId!==target.id||
      proof.accountId!==target.account||proof.sessionId!==target.session||!proof.csrfToken)throw Error('主机或账号已更改，请重新打开文件。');
    Object.assign(headers,{'X-Office-Brain':target.id,'X-Office-Account':target.account,'X-Office-Session':target.session,'X-Butler-Token':proof.csrfToken});
   }else{
    if(!isLocalContentAccess())throw Error('请重新打开本机文件。');
    headers['X-Butler-Token']=getToken();
   }
   verify();
   const result=await fetch(endpoint,{...init,method:'POST',headers,body:file});
   if(!result.ok||!result.headers.get('content-type')?.startsWith('application/pdf'))throw Error('暂时无法生成 PDF，请检查文件格式或稍后重试。');
   const pdf=await result.blob();
   verify();setLink(URL.createObjectURL(pdf));
  }catch(e){if(!active.signal.aborted)setError(e instanceof Error?e.message:'预览失败');}
  finally{setBusy(false);}
 }
 return <>
  {local&&<OfficeComponents prompt/>}
  <div className="office-preview-actions">
   {local&&<button type="button" disabled={busy} onClick={()=>void preview()}>{uiText('生成本机 PDF 预览')}</button>}
   {brain&&(confirm?<div><p>{uiText('将此文件发送到你的主机「')}{brain.name}{uiText('」生成 PDF，处理完即清理临时文件。')}</p>
    <button type="button" onClick={()=>setConfirm(false)}>{uiText('取消')}</button>
    <button type="button" onClick={()=>void preview(brain)}>{uiText('发送并转换')}</button></div>:
    <button type="button" disabled={busy} onClick={()=>setConfirm(true)}>{uiText('使用主机处理')}</button>)}
   {!local&&!brain&&<small>{uiText('请在文件所在电脑的应用中心检查办公组件。')}</small>}
   {busy&&<span role="status">{uiText('正在生成 PDF…')}</span>}
   {link&&<a href={link} download={doc.name+'.pdf'}>{uiText('下载 PDF 预览')}</a>}
   {error&&<span role="alert">{uiText(error)}</span>}
  </div>
 </>;
}
