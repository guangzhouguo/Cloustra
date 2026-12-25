import type {CodexServerService} from './service.js';
import type {UwHistoryPort,UwCodexPort} from '../uw/service.js';
/** UW keeps its own conversation; execution is selected by the App-owned session ID. */
export function createServerUwPorts(server:CodexServerService,desktop:UwHistoryPort,legacy:UwCodexPort):{adapter:UwHistoryPort;codexSync:UwCodexPort}{
 const owns=(id?:string)=>!!id&&server.hasSession(id);
 const send:UwCodexPort['send']=(id,request)=>owns(id)?server.sendDocument(id,request):legacy.send(id,request);
 return {adapter:{
  read:async(id,limit)=>owns(id)?server.fileDetail(id):desktop.read(id,limit),
  readTurn:async(id,turnId)=>{if(!owns(id))return desktop.readTurn(id,turnId);const s=server.session(id);return {status:s.turnId===turnId&&['running','sending','unknown'].includes(s.state)?'inProgress':s.turnId===turnId&&s.state==='failed'?'failed':'completed',items:server.fileDetail(id).items.filter(item=>item.turnId===turnId),observedAt:s.updatedAt};},
 },codexSync:{
  status:async id=>{if(!owns(id))return legacy.status(id);const c=server.catalog();return {state:c.connected?'ready':'unavailable',canSend:c.connected&&c.account!=='unavailable',reason:c.error||''};},
  list:id=>owns(id)?server.deliveries(id):legacy.list(id),send,
  submit:(id,request)=>owns(id)?server.sendDocument(id,request):(legacy.submit??legacy.send).call(legacy,id,request),
  receipt:(id,requestId)=>owns(id)?server.deliveries(id,[requestId])[0]??null:legacy.receipt?.(id,requestId)??null,
  reconcile:()=>legacy.reconcile(),
 }};
}
