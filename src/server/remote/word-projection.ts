import {domainBuilder,json,remoteBytes} from './domain.js';
import {WORD_PROJECTION_CONTRACTS,wordProjectionQuery,wordProjectionRequest} from '../../shared/remote/word-projection.js';
import type {WordProjectionProbe} from '../word-projection-probe.js';
export function createWordProjectionHandlers(service:WordProjectionProbe){
 const {handlers,register}=domainBuilder(WORD_PROJECTION_CONTRACTS),headers={'Cache-Control':'private, no-store'};
 for(const contract of WORD_PROJECTION_CONTRACTS)register(contract.method,contract.path,async(call,context)=>{
  context.assertAuthorized();context.signal.throwIfAborted();
  if(call.operation==='wordProjection.source'){const bytes=await service.source();context.assertAuthorized();return remoteBytes(bytes,'application/vnd.openxmlformats-officedocument.wordprocessingml.document',headers,'Word投影测试.docx');}
  const value=call.operation==='wordProjection.apply'?await service.apply(wordProjectionRequest.parse(call.body)):await (async()=>{const {since}=wordProjectionQuery.parse(call.query);return since?service.snapshot(since):service.snapshot();})();
  context.assertAuthorized();context.signal.throwIfAborted();return json(value,200,headers);
 });return handlers;
}
