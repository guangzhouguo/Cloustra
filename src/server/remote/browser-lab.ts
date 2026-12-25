import {BROWSER_LAB_CONTRACTS} from '../../shared/remote/browser-lab.js';
import {domainBuilder,json} from './domain.js';
import {browserLabOwner} from '../browser-lab/authorization.js';
import type {BrowserLabService} from '../browser-lab/service.js';
export function createBrowserLabHandlers(service?:BrowserLabService){
 const {handlers,register}=domainBuilder(BROWSER_LAB_CONTRACTS);
 for(const contract of BROWSER_LAB_CONTRACTS)register(contract.method,contract.path,async(call,context)=>{
  const owner=browserLabOwner(context);if(!service)return json({available:false,state:'not-installed',separateLogin:true},503,{'Cache-Control':'no-store'});
  await service.status(owner);
  return call.operation==='browserLab.status'?json({available:false,state:'stopped',separateLogin:true},200,{'Cache-Control':'no-store'}):json({error:'旧版浏览器已移除，请从应用中心打开新版浏览器。'},410,{'Cache-Control':'no-store'});
 });return handlers;
}
