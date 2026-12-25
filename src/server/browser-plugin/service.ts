import {randomUUID} from 'node:crypto';
import type {BrowserPluginStatus,BrowserPluginOpenResult} from '../../shared/browser-plugin.js';
import type {BrowserLabOwner as Owner} from '../browser-lab/types.js';
export type BrowserPluginRuntime={status():Promise<BrowserPluginStatus>;issue(owner:string):Promise<BrowserPluginOpenResult>;revoke(owner:string):Promise<void>;close():Promise<void>};
export type BrowserPluginService={status(owner:Owner):Promise<BrowserPluginStatus>;open(owner:Owner):Promise<BrowserPluginOpenResult>;stop(owner:Owner):Promise<BrowserPluginStatus>;closeInvalid():void;close():Promise<void>};
type Options={runtime:BrowserPluginRuntime;channel:()=>string|undefined;previewEnabled:()=>boolean;computerId:()=>string|null;publicOrigin:()=>string|null;isSessionValid:(id:string)=>boolean};
const key=(owner:Owner)=>owner.kind==='local'?'local':JSON.stringify([owner.principal.computerId,owner.principal.sessionId,owner.principal.origin,owner.principal.preview]);
export function createBrowserPluginService(options:Options):BrowserPluginService{
 type Connection={owner:Owner;id:string};const owners=new Map<string,Connection>();let closed=false;
 function assert(owner:Owner){if(closed||options.channel()!=='development')throw Object.assign(Error('新版浏览器目前仅供开发版使用。'),{status:403});if(owner.kind==='local')return;const p=owner.principal;if(!p.preview||!options.previewEnabled()||p.computerId!==options.computerId()||p.origin!==options.publicOrigin()||!options.isSessionValid(p.sessionId))throw Object.assign(Error('该电脑的开发预览配对已失效。'),{status:403});}
 const service:BrowserPluginService={
  async status(owner){if(options.channel()!=='development')return {available:false,state:'not-configured'};assert(owner);const value=await options.runtime.status();assert(owner);return value;},
  async open(owner){
   assert(owner);const principal=key(owner);let connection=owners.get(principal);
   if(!connection){connection={owner:structuredClone(owner),id:randomUUID()};owners.set(principal,connection);}
   try{const result=await options.runtime.issue(connection.id);assert(owner);if(owners.get(principal)!==connection)throw Error('浏览器连接已取消。');return result;}
   catch(error){if(owners.get(principal)===connection)owners.delete(principal);await options.runtime.revoke(connection.id).catch(()=>{});throw error;}
  },
  async stop(owner){assert(owner);const principal=key(owner),connection=owners.get(principal);owners.delete(principal);if(connection)await options.runtime.revoke(connection.id);return service.status(owner);},
  closeInvalid(){for(const [principal,connection] of owners){try{assert(connection.owner);}catch{owners.delete(principal);void options.runtime.revoke(connection.id).catch(()=>{});}}},
  async close(){closed=true;owners.clear();await options.runtime.close();},
 };return service;
}
