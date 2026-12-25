import {LOGIN_HANDOFF_CONTRACTS,loginClaimSchema,loginActionSchema} from '../../shared/remote/login-handoff.js';
import type {LoginHandoffService} from '../browser/login-handoff.js';
import {humanBrowserOwner} from './human-browser.js';import {domainBuilder,json} from './domain.js';
export function createLoginHandoffHandlers(service?:LoginHandoffService){
 const {handlers,register}=domainBuilder(LOGIN_HANDOFF_CONTRACTS);
 for(const contract of LOGIN_HANDOFF_CONTRACTS)register(contract.method,contract.path,async(call,context)=>{
  const owner=humanBrowserOwner(context),guard=()=>{context.assertAuthorized();context.signal.throwIfAborted();};guard();
  if(!service)return json({error:'请更新所选主机以使用登录交接。'},503,{'Cache-Control':'private, no-store'});
  let value:unknown;switch(call.operation){
   case 'loginHandoff.list':value={requests:service.list(owner)};break;
   case 'loginHandoff.claim':value=await service.claim(owner,loginClaimSchema.parse(call.body),guard);break;
   case 'loginHandoff.complete':value=await service.complete(owner,loginActionSchema.parse(call.body),guard);break;
   case 'loginHandoff.detach':value=await service.detach(owner,loginActionSchema.parse(call.body),guard);break;
   case 'loginHandoff.cancel':value=await service.cancel(owner,loginActionSchema.parse(call.body),guard);break;
  }
  guard();return json(value,200,{'Cache-Control':'private, no-store'});
 });return handlers;
}
