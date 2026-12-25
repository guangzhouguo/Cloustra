import {humanBrowserOwner} from './human-browser.js';
import type {LoginHandoffService} from '../browser/login-handoff.js';
import {BROWSER_PAGES_CONTRACTS,hostPagesSchema,sendPageSchema} from '../../shared/remote/browser-pages.js';
import type {NativeSessionGateway} from '../native-browser/session-gateway.js';
import {domainBuilder,json} from './domain.js';
export function createBrowserPagesHandlers(gateway?:NativeSessionGateway,login?:LoginHandoffService,pages?:import('../native-browser/page-gateway.js').PageGateway){
 const {handlers,register}=domainBuilder(BROWSER_PAGES_CONTRACTS);
 register('GET','/api/browser/pages',async(_call,context)=>{
  const owner=humanBrowserOwner(context);context.assertAuthorized();context.signal.throwIfAborted();
  if(!gateway?.connected)return json({error:'所选主机的浏览器尚未连接，请在该主机启动新版云舱。'},503,{'Cache-Control':'private, no-store'});
  const value=hostPagesSchema.parse(await gateway.callHost({kind:'pages'}));
  context.assertAuthorized();context.signal.throwIfAborted();await login?.observeCatalogue(value.epoch,new Set(value.pages.map(page=>page.id)));context.assertAuthorized();
  const overview=pages?.registry.overview();
  const directory=overview&&{localDelivery:overview.localDelivery,devices:overview.devices,pages:overview.pages.map(p=>({
   ...(p.postOffice?{postOffice:true}:{}),
   id:p.id,title:p.title,site:new URL(p.url).origin,deviceId:p.deviceId,originId:p.originId,originName:p.originName,
   moved:p.moved,online:p.online,profile:p.profile,transferring:p.transferring,transferExpiresAt:p.transferExpiresAt,canReturn:p.canReturn,
   transferable:p.online&&!p.transferring&&!p.blocked&&p.profile==='daily'&&p.kind!=='task'
  }))};
  const hostPages=value.pages.map(page=>({...page,...pages?.registry.hostPageFlags(page)}));
  return json({...value,pages:hostPages,...(directory?{directory}:{}),requests:login?.list(owner)??[]},200,{'Cache-Control':'private, no-store'});
 });
 register('POST','/api/browser/pages/send',async(call,context)=>{
  const owner=humanBrowserOwner(context);
  const guard=()=>{context.assertAuthorized();context.signal.throwIfAborted();};
  const headers={'Cache-Control':'private, no-store'};
  guard();
  if(!pages||!gateway?.connected)return json({error:'目标主机的网页目录暂不可用。'},503,headers);
  const {pageId,sourceId,destinationId}=sendPageSchema.parse(call.body);
  try{
   const result=await pages.registry.send({key:'web:'+owner,guard},pageId,sourceId,destinationId);
   guard();
   return json({state:result.state},200,headers);
  }catch{
   guard();
   return json({error:'网页位置或状态发生变化，请刷新目录核对。'},409,headers);
  }
 });
 return handlers;
}
