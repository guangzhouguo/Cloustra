import type {ServerSession} from './agent-workbench.js';
import type {SessionTurn} from './types.js';

/** A paginated response must use the host's ordinal. Only full store history can use its array index. */
export function serverLastCompletedTurn(session:Pick<ServerSession,'messages'|'state'|'turnId'|'updatedAt'>,fullHistory=false):SessionTurn|undefined{
 const index=session.messages.findLastIndex(item=>item.role==='assistant'&&item.assistantPhase!=='commentary'&&
  (item.completedItem||session.state==='completed'&&item.turnId===session.turnId));
 if(index<0)return;
 const item=session.messages[index],ordinal=item.ordinal??(fullHistory?index:undefined);
 if(ordinal===undefined)return;
 return {id:item.turnId??item.id,ordinal,status:'completed',completedAt:item.timestamp??session.updatedAt};
}
