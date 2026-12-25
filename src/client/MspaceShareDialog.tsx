import {uiText} from './language';
import {FriendSendLink} from './FriendSendLink';
import {useState} from 'react';
import {createPortal} from 'react-dom';
import type {UwDocument} from '../shared/uw-documents';
import {getToken,errorText} from './api';
import {computerUrl} from './computer-scope';
import {useToolWindowEnvironment} from './tool-window-environment';

export function MspaceShareDialog({documents,title,onClose}:{documents:UwDocument[];title:string;onClose:()=>void}){
 const {overlayRoot,window,appWindow}=useToolWindowEnvironment();
 const [selected,setSelected]=useState(()=>new Set(documents.map(doc=>doc.id))),[permission,setPermission]=useState<'read'|'edit'>('edit');
 const [name,setName]=useState(title||'共享 M 空间'),[busy,setBusy]=useState(false),[error,setError]=useState(''),[link,setLink]=useState(''),[preview,setPreview]=useState(''),[shareId,setShareId]=useState(''),[copied,setCopied]=useState(false),[remote,setRemote]=useState(false);
 const request=async(path:string,body?:unknown)=>{
  const response=await fetch(computerUrl(path),{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','X-Butler-Token':getToken()},body:JSON.stringify(body??{})});
  const result=await response.json();if(!response.ok)throw Error(result.error??'共享空间暂不可用。');return result;
 };
 const send=async()=>{setBusy(true);setError('');try{
  const result=await request('/api/mspace-shares',{threadId:documents[0].threadId,title:name,permission,documentIds:[...selected]});
  const local=new URL(result.path,appWindow.location.origin).href;setShareId(result.id);setCopied(false);setPreview(local);setRemote(!!result.url);setLink(result.url??local);
 }catch(error){setError(errorText(error));}finally{setBusy(false);}};
 return createPortal(<div className="mspace-share-backdrop"><section className="mspace-share-dialog" role="dialog" aria-modal="true" aria-label={uiText('发送 M 空间')}>
  <header><div><strong>{uiText('发送 M 空间')}</strong><small>{uiText('网页编辑、通用 agent 接入与共享交流 · 试验版')}</small></div><button type="button" disabled={busy} aria-label={uiText('关闭发送空间')} onClick={onClose}>×</button></header>
  {link?<><p>{uiText('分享有效期 7 天。Word 连接当前 M 空间原文档，其他文件为共享副本。收到链接的人可以')}{permission==='edit'?uiText('编辑'):uiText('查看')}{uiText('这些文件；原会话和聊天记录保留在各自电脑。')}</p><label>{uiText('分享链接')}<input aria-label={uiText('分享链接')} readOnly value={link} onFocus={event=>event.currentTarget.select()}/></label>
   <FriendSendLink key={link} link={link} name={name}/>
   {!remote&&<p className="mspace-share-warning">{uiText('当前是本机入口，只能在这台电脑试用。其他电脑访问需要可达的主机地址与对应网关支持。')}</p>}
   {remote&&<p className="mspace-share-warning">{uiText('链接使用已配置的主机地址；共享页的公网转发尚需验证，可先打开本机接收页试用。')}</p>}
   <div className="mspace-share-buttons"><button type="button" onClick={()=>void window.navigator.clipboard.writeText(link).then(()=>setCopied(true)).catch(()=>setError('请选中链接手动复制。'))}>{copied?uiText('已复制'):uiText('复制链接')}</button><a href={preview} target="_blank" rel="noreferrer">{uiText('打开本机接收页')}</a><button type="button" disabled={busy} onClick={async()=>{setBusy(true);try{await request(`/api/mspace-shares/${shareId}/revoke`);setLink('');setShareId('');}catch(error){setError(errorText(error));}finally{setBusy(false);}}}>{uiText('撤销链接')}</button></div>
  </>:<><p>{uiText('接收者可在网页编辑 Word，也可把接入文件交给自己的 agent。Word 的修改回写当前 M 空间原文档；其他文件共享副本。')}</p>
   <label>{uiText('空间名称')}<input maxLength={120} value={name} onChange={event=>setName(event.target.value)}/></label>
   <label>{uiText('接收者权限')}<select value={permission} onChange={event=>setPermission(event.target.value as 'read'|'edit')}><option value="edit">{uiText('可编辑文件并使用自己的 agent')}</option><option value="read">{uiText('只读文件')}</option></select></label>
   <fieldset><legend>{uiText('附带文件（')}{selected.size}）</legend>{documents.map(doc=><label key={doc.id}><input type="checkbox" checked={selected.has(doc.id)} onChange={()=>setSelected(old=>{const next=new Set(old);if(next.has(doc.id))next.delete(doc.id);else next.add(doc.id);return next;})}/><span>{doc.name}</span></label>)}</fieldset>
   <button type="button" disabled={busy||!selected.size||!name.trim()} onClick={()=>void send()}>{busy?uiText('正在创建…'):uiText('生成接收链接')}</button>
  </>}{error&&<p role="alert">{uiText(error)}</p>}
 </section></div>,overlayRoot);
}
