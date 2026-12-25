import type {RemoteHandlers} from './types.js';
export function createFuelHandlers(origin:()=>string|undefined,deviceId?:()=>string|null|undefined):RemoteHandlers {
 return {'fuel.portal':async(_call,context)=>{
  context.assertAuthorized();context.signal.throwIfAborted();
  const base=origin(),url=base?new URL('/social/#fuel',base):null,id=deviceId?.();
  if(url&&id&&context.accessMode==='local')url.searchParams.set('device',id);
  return {kind:'json',status:200,body:{url:url?.href??null}};
 }};
}
