import {uiText} from './language';
import {useRef,useState} from 'react';
import {friendPost,useFriends} from './friends-client';
import {errorText} from './api';
export function FriendSendLink({link,name}:{link:string;name:string}){
 const {data}=useFriends(),[selected,setSelected]=useState(''),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');const pending=useRef<{id:string;peer:string}|null>(null);const peer=selected||data?.friends[0]?.id||'';
 return <div><label>{uiText('发送给好友')}<select aria-label={uiText('文件接收好友')} value={peer} onChange={e=>setSelected(e.target.value)}><option value="">{uiText('选择好友…')}</option>{data?.friends.map(f=><option key={f.id} value={f.id}>{f.name}</option>)}</select></label><button type="button" disabled={!peer||busy} onClick={async()=>{setBusy(true);try{if(pending.current?.peer!==peer)pending.current={id:crypto.randomUUID(),peer};await friendPost('/'+peer+'/messages',{id:pending.current.id,text:'共享文件：'+name+'\n'+link});setNotice('已发送到好友私信。接收方打开共享页，不会自动另存本地文件。');}catch(e){setNotice(errorText(e));}finally{setBusy(false);}}}>{busy?uiText('正在发送…'):uiText('发送文件链接')}</button>{!data?.friends.length&&<small>{uiText('请先在云舱的“好友”中添加电脑。')}</small>}{notice&&<p role="status">{uiText(notice)}</p>}</div>;
}
