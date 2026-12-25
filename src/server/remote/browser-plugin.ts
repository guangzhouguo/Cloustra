import {BROWSER_PLUGIN_CONTRACTS} from '../../shared/remote/browser-plugin.js';
import {domainBuilder,json} from './domain.js';
import {browserLabOwner} from '../browser-lab/authorization.js';
import type {BrowserPluginService} from '../browser-plugin/service.js';
import {readPluginConfig} from '../browser-plugin/runtime.js';
export function createBrowserPluginHandlers(service:BrowserPluginService,directory:string){
 const {handlers,register}=domainBuilder(BROWSER_PLUGIN_CONTRACTS);
 for(const contract of BROWSER_PLUGIN_CONTRACTS)register(contract.method,contract.path,async(call,context)=>{
  const owner=browserLabOwner(context);
  if(call.operation==='browserPlugin.certificate'){const status=await service.status(owner);if(!status.available)return json({error:'浏览器尚未配置。'},503);const config=await readPluginConfig(directory);context.assertAuthorized();context.signal.throwIfAborted();return {kind:'file',status:200,file:{bytes:config.certificate,name:'butler-browser-test.cer',mime:'application/x-x509-ca-cert',size:config.certificate.length},httpHeaders:{'Cache-Control':'no-store'}};}
  const result=call.operation==='browserPlugin.open'?await service.open(owner):call.operation==='browserPlugin.stop'?await service.stop(owner):await service.status(owner);
  context.assertAuthorized();context.signal.throwIfAborted();return json(result,200,{'Cache-Control':'no-store'});
 });return handlers;
}
