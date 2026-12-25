import type { SessionDetail, SessionItem } from '../shared/types.js';
import { prepareSyncedUserText } from '../shared/synced-user-content.js';
import { conversationEntries, activitySummary, activityDisplaySteps, didActivityFail, type ActivityEntry } from '../shared/conversation.js';

function presentItem(item: SessionItem): SessionItem {
  if (item.role !== 'user') return item;
  const raw = item.sourceText ?? item.text;
  const prepared = prepareSyncedUserText(raw, item.readWarning === 'attachment');
  const presented = { ...item, text: prepared.text };
  if (prepared.cleaned) presented.sourceText = raw;
  else delete presented.sourceText;
  return presented;
}

function presentActivity(entry: ActivityEntry): SessionItem {
  const { label, count, failed, incomplete, running } = activitySummary(entry.items);
  const summary = [label, `${count} 项`, running ? '进行中' : '',
    failed ? `${failed} 项未成功` : '', incomplete ? '部分内容未展开' : ''].filter(Boolean).join(' · ');
  return {
    id: entry.key, role: 'tool', kind: 'activityGroup', turnId: entry.items[0].turnId,
    timestamp: entry.items[0].timestamp,
    text: `${summary}\n\n${entry.items.flatMap(item => [
      ...activityDisplaySteps(item).map(step => [step.label, step.fileName].filter(Boolean).join(' ')),
      ...(didActivityFail(item) || item.readWarning ? [item.text] : []),
    ]).join('\n')}`,
    activityItems: entry.items,
  };
}

/** Shared by recent snapshots and older pages; no private image locator escapes. */
export function presentSessionItems(items:SessionItem[]):SessionItem[] {
  const withoutImageSources = ({ imageSources: _private, activityItems, ...item }: SessionItem): SessionItem =>
    activityItems ? { ...item, activityItems: activityItems.map(withoutImageSources) } : item;
  return conversationEntries(items.map(withoutImageSources)).map(entry => entry.type === 'message' ? presentItem(entry.item) : presentActivity(entry));
}

/** HTTP display projection only; adapters and model context keep source content. */
export function presentSessionDetail(detail: SessionDetail): SessionDetail {
  return {
    ...detail,
    session: { ...detail.session, capabilities: { ...detail.session.capabilities } },
    items: presentSessionItems(detail.items),
  };
}

/** Bound the serialized display (including grouped source copies), not raw model
 * context. Re-read a smaller native page so its cursor remains the exact oldest
 * retained source row. Never slice a grouped presentation or discard history.
 * Leave room for sync/transport wrappers inside the unchanged 8 MiB envelope. */
export async function readBoundedSessionPresentation<T>(limit:number, read:(limit:number)=>Promise<T>):Promise<T> {
  let count=Math.max(1,Math.min(200,Math.floor(limit)));
  for (;;) {
    const value=await read(count);
    if(Buffer.byteLength(JSON.stringify(value),'utf8')<=4*1024*1024)return value;
    if(count===1)throw Object.assign(new Error('此历史项目超出可显示范围。'),{status:413});
    count=Math.max(1,Math.floor(count/2));
  }
}
