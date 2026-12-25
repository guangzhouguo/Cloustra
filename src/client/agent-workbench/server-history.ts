import type {ServerSession} from '../../shared/agent-workbench';
/** Keep the oldest loaded boundary. Live items always replace their previous version by ID. */
export function mergeServerHistory(current:ServerSession|null,incoming:ServerSession,older=false):ServerSession{
 if(!current||current.id!==incoming.id)return incoming;
 if([...current.messages,...incoming.messages].every(m=>typeof m.ordinal==='number')){
  const messages=[...new Map([...(older?incoming:current).messages,...(older?current:incoming).messages].map(m=>[m.id,m])).values()].sort((a,b)=>a.ordinal!-b.ordinal!);
  const gap=messages.find((m,i)=>i>0&&m.ordinal!>messages[i-1].ordinal!+1);
  const before=gap?.id??(messages[0]?.ordinal?messages[0].id:null);
  return {...(older?current:incoming),messages,history:{before,total:Math.max(current.history?.total??0,incoming.history?.total??0)}};
 }
 const ids=new Set((older?current:incoming).messages.map(m=>m.id));
 return older?{...current,messages:[...incoming.messages.filter(m=>!ids.has(m.id)),...current.messages],history:{before:incoming.history?.before??null,total:Math.max(current.history?.total??0,incoming.history?.total??0)}}:{...incoming,messages:[...current.messages.filter(m=>!ids.has(m.id)),...incoming.messages],history:{before:current.history?.before??null,total:incoming.history?.total??current.history?.total??0}};
}
