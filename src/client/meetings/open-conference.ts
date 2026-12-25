import {conferenceHomePath} from '../../shared/conference-route';
import {apiGet,getAccessMode} from '../api';

export async function openConference(){
 const desktop=(window as Window & {cloustraDesktop?:{openConference?:()=>Promise<boolean>}}).cloustraDesktop;
 if(desktop?.openConference){
  if(!await desktop.openConference())throw Error('会议入口暂不可用，请检查云舱帐号连接。');
  return;
 }
 if(getAccessMode()==='public'){
  location.assign(conferenceHomePath);
  return;
 }
 // Local browser users and LAN connections need the configured cloud origin.
 const {origin:base}=await apiGet<{origin:string|null}>('/api/account-portal');
 if(!base)throw Error('主机尚未配置云舱帐号服务。');
 const server=new URL(base);
 if(server.protocol!=='https:'||server.username||server.password)throw Error('云舱帐号服务地址无效。');
 location.assign(new URL(conferenceHomePath,server.origin).href);
}
