import type {SessionDetail,SessionItem} from '../shared/types';
import {expandActivityItems} from '../shared/conversation';

/** Whether the bounded native window needs earlier context before presentation. */
export function needsEarlierMessageContext(detail:SessionDetail,receipts:readonly SessionItem[]=[]):boolean {
  if(!detail.historyPage?.hasMore)return false;
  const items=expandActivityItems(detail.items),native=items.filter(item=>!item.receiptPending);
  if(!native.length)return false;
  // A tool-heavy recent window can otherwise show replies without the user's
  // request. Fetch real pages instead of treating optimistic receipts as context.
  if(!native.some(item=>item.role==='user'))return native.some(item=>Number.isFinite(Date.parse(item.timestamp??'')));
  const dates=native.flatMap(item=>{const time=Date.parse(item.timestamp??'');return Number.isFinite(time)?[time]:[];});
  if(!dates.length)return false;
  const earliest=Math.min(...dates);
  return [...items,...receipts].some(item=>{
    if(item.role!=='user'||!item.receiptPending)return false;
    if(item.receiptPending.state?item.receiptPending.state!=='received':!item.turnId)return false;
    const time=Date.parse(item.timestamp??'');
    return Number.isFinite(time)&&time<earliest;
  });
}
