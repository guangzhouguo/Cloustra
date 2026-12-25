import {apiGet,getAccessMode} from './api';
import {personalMessagesUrl} from './account-social/route';

export async function openAccountPage(path:'/social/'|'/social/conferences/'){
 if(getAccessMode()==='public'){
  location.assign(path);
  return;
 }
 const {origin}=await apiGet<{origin:string|null}>('/api/account-portal');
 if(!origin)throw Error('主机尚未配置云舱账号服务。');
 const server=new URL(origin);
 if(server.protocol!=='https:'||server.username||server.password)throw Error('云舱账号服务地址无效。');
 location.assign(new URL(path,server.origin).href);
}

export async function openAccountMessages(){
 const bar=window.cloustraWorkspaceBar;
 if(bar?.openMessages){
  if(!await bar.openMessages())throw Error('请从当前工作区打开消息与好友。');
  return;
 }
 // Older desktop shells own the account session and expose it through their menu.
 if(bar?.openMenu&&await bar.openMenu('more'))return;
 const personal=getAccessMode()==='public'&&personalMessagesUrl();
 if(personal){location.assign(personal);return;}
 await openAccountPage('/social/');
}
