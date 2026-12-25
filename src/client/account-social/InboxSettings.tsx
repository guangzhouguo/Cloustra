import {uiText} from '../language';
import {useRef,useState} from 'react';
import {Icon} from '../icons';
import type {InboxClient} from './inbox';

export function InboxSettings({client,problem,keyId,restored}:{client:InboxClient;problem:string;keyId:string|null;restored:()=>void}){
 const secret=useRef<HTMLInputElement>(null),file=useRef<HTMLInputElement>(null);
 const [message,setMessage]=useState(''),[busy,setBusy]=useState(false);
 async function transfer(importing:boolean){
  const password=secret.current?.value??'';
  if(password.length<12){setMessage('备份口令至少需要 12 个字符。');return;}
  setBusy(true);setMessage('');
  try{
   if(importing){
    const backup=file.current?.files?.[0];
    if(!backup||backup.size>8192||!keyId)throw Error();
    await client.vault.restore(await backup.text(),password,keyId);
    restored();setMessage('收信密钥已恢复。');
   }else{
    const contents=await client.vault.backup(password);
    const url=URL.createObjectURL(new Blob([contents],{type:'application/octet-stream'}));
    const link=document.createElement('a');link.href=url;link.download='Cloustra-收信备份.cloustra-inbox';link.click();
    setTimeout(()=>URL.revokeObjectURL(url),60000);setMessage('请单独保管备份和口令。');
   }
  }catch{setMessage(importing?'请核对备份所属账号和备份口令。':'本机还没有可用的收信密钥。');}
  finally{if(secret.current)secret.current.value='';setBusy(false);}
 }
 return <details className="social-storage inbox-settings">
  <summary><Icon name="cloud" size={17}/>{uiText('消息与设备')}</summary><div>
   <strong>{uiText('账号加密收信')}</strong>
   <small>{problem||uiText('已自动启用加密收信。新消息保存在本机，云端最多保留 72 小时的密文，账号主机上线后自动补存。')}</small>
   <small>{client.secondary?uiText('此设备可以直接收发新消息。近 72 小时内的旧消息会在原设备或发件端上线后补齐。'):uiText('登录同一账号的其他设备可直接收发新消息。')}</small>
   <small>{uiText('仅在需要恢复原设备的历史收信密钥时使用备份。备份不包含聊天记录。')}</small>
   <input ref={secret} type="password" autoComplete="new-password" aria-label={uiText('独立备份口令')} placeholder={uiText('独立备份口令，至少 12 位')}/>
   {!problem&&!client.secondary&&<button disabled={busy} onClick={()=>void transfer(false)}>{uiText('导出加密备份')}</button>}
   <input type="file" ref={file} accept=".cloustra-inbox" aria-label={uiText('选择收信备份')}/>
   <button disabled={busy||!keyId} onClick={()=>void transfer(true)}>{uiText('导入收信备份')}</button>
   {message&&<small role="status">{uiText(message)}</small>}
  </div></details>;
}
