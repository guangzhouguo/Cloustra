import {createHash} from 'node:crypto';
import {z} from 'zod';
import type {RemoteContext} from './types.js';
import {domainBuilder,json} from './domain.js';
import {chatGptWindowOwner} from './chatgpt-browser.js';
import {HUMAN_BROWSER_CONTRACTS} from '../../shared/remote/human-browser.js';
import {nativeExchangeSchema} from '../../shared/human-browser.js';
import type {HumanBrowserService} from '../browser/human/service.js';

// The entry selects the UI build. Pairing comes from the authenticated
// session. Neither a local identity nor a scoped paired-room receipt is a
// public device session, even on a development host.
const publicDevice=z.object({computerId:z.string().uuid(),sessionId:z.string().uuid(),origin:z.string().url().startsWith('https://')});
export function humanBrowserOwner(context:RemoteContext){
 const owner=chatGptWindowOwner(context);
 if(context.accessMode==='public'&&!publicDevice.safeParse(owner).success)
  throw Object.assign(Error('请从已配对的设备接管。'),{status:403});
 return createHash('sha256').update(JSON.stringify(owner)).digest('hex');
}
export function createHumanBrowserHandlers(service?:HumanBrowserService){
 const {handlers,register}=domainBuilder(HUMAN_BROWSER_CONTRACTS);
 for(const c of HUMAN_BROWSER_CONTRACTS)register(c.method,c.path,async(call,context)=>{
  const owner=humanBrowserOwner(context),guard=()=>{context.assertAuthorized();context.signal.throwIfAborted();};guard();
  if(!service)return json({error:'此主机尚未提供原网页接管，请更新主机。'},503,{'Cache-Control':'private, no-store'});
  let value:unknown;
  switch(call.operation){
   case 'humanBrowser.list':value={requests:service.list()};break;
   case 'humanBrowser.client':
    if(context.accessMode!=='local')return json({error:'此连接仅供主机浏览器使用。'},403);
    value=service.exchange(owner,nativeExchangeSchema.parse(call.body));break;
  }
  guard();return json(value,200,{'Cache-Control':'private, no-store'});
 });return handlers;
}
