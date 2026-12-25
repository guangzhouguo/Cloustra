import {uiText,interfaceLanguage} from '../language';
import type {SocialConversation,SocialSnapshot} from '../../shared/account-social';
import {Icon,type IconName} from '../icons';
import hall from '../town/art/community-hall.webp';
import grounds from '../town/art/grounds.webp';

export type ContactTarget='friends'|'add'|'profile'|'group';
export function Avatar({name,group=false}:{name:string;group?:boolean}){
 return <span className={'social-avatar'+(group?' group':'')} aria-hidden="true">{group?<Icon name="chat" size={19}/>:Array.from(name.trim())[0]}</span>;
}

export function ConversationList({rows,active,choose}:{rows:SocialConversation[];active?:string;choose:(id:string)=>void}){
 return <div className="social-conversations">{rows.map(row=>{
  const time=row.lastMessage?.createdAt;
  return <button className={'social-contact'+(row.id===active?' selected':'')} key={row.id} aria-label={uiText('打开会话 ')+row.name} onClick={()=>choose(row.id)}>
   <Avatar name={row.name} group={row.kind==='group'}/>
   <span className="social-row-text"><strong>{row.name}</strong><small>{row.lastMessage?.text||uiText('还没有消息')}</small></span>
   <span className="social-row-meta">{time&&<time dateTime={new Date(time).toISOString()}>{new Date(time).toLocaleDateString(interfaceLanguage(),{month:'numeric',day:'numeric'})}</time>}{row.unread>0&&<b className="social-count">{row.unread>99?'99+':row.unread}</b>}</span>
  </button>;
 })}</div>;
}

interface InboxProps {
 data:SocialSnapshot|null;
 auth:'login'|'activate'|null;
 error:string;
 openContacts:(target:ContactTarget)=>void;
 choose:(id:string)=>void;
 refresh:()=>void;
}
export function SocialInbox({data,auth,error,openContacts,choose,refresh}:InboxProps){
 const hasChats=!!data?.conversations.length;
 const title=auth==='login'?'登录后查看消息':auth==='activate'?'激活账号后开始聊天':data?'还没有会话':error?'暂时无法连接':'正在打开邻里会馆';
 const hint=auth?(location.hash.startsWith('#fuel')?'登录后回到此页，点击刷新，继续连接燃料室。':'使用云舱账号收发消息，管理好友和群聊。'):data?(data.friends.length?'从通讯录选择一位好友，开始聊天。':'用好友号添加第一位好友，收到的消息会出现在这里。'):error||'正在同步账号和会话…';
 function action(target:ContactTarget,icon:IconName,label:string,description:string){
  return <button className="social-shortcut" onClick={()=>openContacts(target)}>
   <span className={'social-shortcut-icon '+target}><Icon name={icon} size={20}/></span>
   <span><strong>{uiText(label)}</strong><small>{uiText(description)}</small></span><Icon name="chevron" size={15}/>
  </button>;
 }
 return <div className="social-scroll"><section className="social-page social-inbox">
  <header className="social-page-title"><h2>{uiText('消息')}</h2>{hasChats&&<button className="social-primary" onClick={()=>openContacts('friends')}><Icon name="edit" size={16}/>{uiText('发起聊天')}</button>}</header>
  {hasChats&&data?<section className="social-card social-recent"><h3>{uiText('最近会话')}</h3><ConversationList rows={data.conversations} choose={choose}/></section>:
   <section className="social-inbox-banner">
    <div className="social-banner-copy"><h3>{uiText(title)}</h3><p role={error?'alert':undefined}>{uiText(hint)}</p>
     {auth?<a className="social-primary social-login" href="/account/" target={location.hash.startsWith('#fuel')?'_blank':undefined} rel="noopener">{auth==='activate'?uiText('激活云舱账号'):uiText('登录云舱账号')}<Icon name="forward" size={16}/></a>:
      data?<button className="social-primary" onClick={()=>openContacts(data.friends.length?'friends':'add')}><Icon name={data.friends.length?'chat':'plus'} size={16}/>{data.friends.length?uiText('选择好友'):uiText('添加好友')}</button>:
      error?<button className="social-primary" onClick={refresh}><Icon name="refresh" size={16}/>{uiText('重新连接')}</button>:null}
    </div>
    <div className="social-hall-art" aria-hidden="true"><img className="social-map-ground" src={grounds} alt=""/><img className="social-map-hall" src={hall} alt=""/></div>
   </section>}
  {data&&<section className="social-shortcuts" aria-label={uiText('常用操作')}>
   {action('profile','person','我的名片','查看或复制好友号')}
   {action('group','chat','新建群聊','邀请好友加入会话')}
  </section>}
 </section></div>;
}
