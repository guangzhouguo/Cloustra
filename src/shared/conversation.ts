import type { ActivityStep, SessionItem } from './types.js';

export type ActivityEntry = { type: 'activity'; key: string; items: SessionItem[] };
export type ConversationEntry = { type: 'message'; key: string; item: SessionItem } | ActivityEntry;

const isActivity = (item: SessionItem) => item.role === 'tool' || item.role === 'system';
export const isProcessCommentary = (item: SessionItem) => item.role === 'assistant'
  && item.assistantPhase === 'commentary' && !!item.turnId && !item.asyncQuestions?.length;
const isProcessItem = (item: SessionItem) => isActivity(item) || isProcessCommentary(item);

/** Expand only our valid one-level presentation groups; preserve unknown records. */
export function expandActivityItems(items: SessionItem[]): SessionItem[] {
  return items.flatMap(item => isActivity(item) && item.kind === 'activityGroup'
    && Array.isArray(item.activityItems) && item.activityItems.length > 0
    && item.activityItems.every(child => child && isProcessItem(child) && typeof child.id === 'string'
      && typeof child.text === 'string' && typeof child.kind === 'string'
      && child.kind !== 'activityGroup' && child.activityItems === undefined)
    ? item.activityItems : [item]);
}

// Native steering adds user messages to an existing turn. The first request
// can be on an earlier page, so a preceding record of that turn also counts.
function indexTurns(items: SessionItem[]) {
  const turns = new Map<string, {steered: boolean; lastFinal: number; awaitingReply: boolean}>();
  items.forEach(({turnId, role, assistantPhase, continuesTurn}, index) => {
    if (!turnId || role === 'system') return;
    const prior = turns.get(turnId);
    const state = prior ?? {steered: false, lastFinal: -1, awaitingReply: false};
    if ((prior || continuesTurn) && role === 'user') state.steered = true;
    if (assistantPhase === 'final') state.lastFinal = index;
    if (!prior) turns.set(turnId, state);
  });
  return turns;
}

// HTTP history and the live transcript must agree on ordering. Once a turn
// settles, keep the first public response to each input in the conversation.
// It remains commentary for notifications, completion and model context.
export function conversationEntries(items: SessionItem[]): ConversationEntry[] {
  const entries: ConversationEntry[] = [];
  const seenTurns = new Set<string>();
  const records = expandActivityItems(items);
  const turns = indexTurns(records);
  let group: ActivityEntry | undefined;
  let turn: string | undefined;
  let segmentBoundary: string | undefined;
  for (const [index, item] of records.entries()) {
    if (item.role === 'user' || item.turnId !== turn) group = undefined;
    if (item.turnId !== turn) segmentBoundary = undefined;
    turn = item.turnId;
    const state = turn ? turns.get(turn) : undefined;
    if (item.role === 'user') {
      segmentBoundary = `user:${item.id}`;
      if (state?.steered) state.awaitingReply = true;
    }
    const reply = state?.awaitingReply && item.role === 'assistant' && !item.asyncQuestions?.length
      && item.readWarning !== 'unreadable' && !!item.text.trim();
    if (reply) state.awaitingReply = false;
    // The final message can arrive before the native status catches up.
    const retain = reply && (item.turnStatus !== 'inProgress' || index < state.lastFinal);
    const key = `${item.turnId ?? ''}:${item.id}`;
    if (isProcessItem(item) && !retain) {
      if (!group) {
        const groupKey = item.turnId
          ? `turn:${item.turnId}${seenTurns.has(item.turnId) ? `:after:${segmentBoundary ?? item.id}` : ''}`
          : `record:${key}`;
        if (item.turnId) seenTurns.add(item.turnId);
        group = { type: 'activity', key: `activity:${groupKey}`, items: [] };
        entries.push(group);
      }
      group.items.push(item);
    } else {
      entries.push({ type: 'message', key: item.role==='user'&&item.clientRequestId?`message:request:${item.clientRequestId}`:`message:${key}`, item });
      if (!turn || reply || (item.asyncQuestions?.length && item.turnStatus !== 'inProgress') || item.assistantPhase === 'final') {
        group = undefined;
        segmentBoundary = item.assistantPhase === 'final' ? `final:${item.id}` : `message:${item.id}`;
      }
    }
  }
  return entries;
}

/** Display-only placement; native grouping and service projection retain their order. */
export function conversationDisplayEntries(items: SessionItem[]): ConversationEntry[] {
  const entries = conversationEntries(items);
  // A background command can finish after its turn's final reply, even while
  // a different turn is running. Only fold the tail after the last such reply.
  const finals = new Map<string, number>();
  entries.forEach((entry, index) => {
    if (entry.type !== 'message') return;
    const { turnId, role, assistantPhase, turnStatus } = entry.item;
    if (!turnId) return;
    if (role === 'user' || assistantPhase === 'final') finals.delete(turnId);
    if (role === 'assistant' && assistantPhase === 'final' && turnStatus && turnStatus !== 'inProgress') finals.set(turnId, index);
  });
  if (!finals.size) return entries;

  const groups = new Map<string, ActivityEntry>();
  const insertBefore = new Map<ConversationEntry, ActivityEntry>();
  const visible = entries.filter((entry, index) => {
    if (entry.type === 'message') {
      // Late tools belong to the last reply segment, never a previous steer.
      const turn = entry.item.turnId;
      if (turn && index < (finals.get(turn) ?? -1)) groups.delete(turn);
      return true;
    }
    const turn = entry.items[0].turnId;
    if (!turn) return true;
    const final = finals.get(turn);
    if (final === undefined) return true;
    if (index < final) {
      groups.set(turn, entry);
      return true;
    }
    if (entry.items.some(item => item.turnStatus === 'inProgress' || item.activityStatus === 'inProgress')) return true;
    const group = groups.get(turn);
    // conversationEntries creates fresh arrays. Never modify the native items.
    if (group) {
      for (const item of entry.items) group.items.push(item);
    } else {
      // The original disclosure may be outside the loaded history window.
      insertBefore.set(entries[final], entry);
      groups.set(turn, entry);
    }
    return false;
  });
  if (!insertBefore.size) return visible;
  return visible.flatMap(entry => {
    const group = insertBefore.get(entry);
    return group ? [group, entry] : [entry];
  });
}

export function didActivityFail(item: SessionItem): boolean {
  return item.activityStatus === 'failed' || item.activityStatus === 'declined'
    || (item.exitCode !== undefined && item.exitCode !== 0);
}

/** Native actions are presentation metadata; unknown source summaries remain readable. */
export function activityDisplaySteps(item: SessionItem): ActivityStep[] {
  if (item.activitySteps?.length) return item.activitySteps;
  if (item.activityLabel) return [{ kind: 'tool', label: item.activityLabel }];
  if (item.kind === 'commandExecution') {
    const label = item.activityStatus === 'declined' ? '命令未获执行'
      : didActivityFail(item) ? '命令运行失败'
      : item.activityStatus === 'inProgress' ? '正在运行命令'
      : item.activityStatus === 'completed' ? '已运行命令'
      : /^命令执行(?: ·|$)/u.test(item.text) ? '运行命令'
      : item.text || '命令记录';
    return [{ kind: 'command', label }];
  }
  if (item.kind === 'subAgentActivity') return [{ kind: 'agent', label: '子助手活动' }];
  const nativeKinds = ['fileChange', 'mcpToolCall', 'dynamicToolCall', 'collabAgentToolCall',
    'functionCallOutput', 'contextCompaction', 'imageGeneration', 'imageView', 'sleep', 'webSearch'];
  const text = nativeKinds.includes(item.kind) && item.activityStatus
    ? item.text.replace(new RegExp(` · ${item.activityStatus}$`, 'u'), '') : item.text;
  return [{ kind: item.kind === 'fileChange' ? 'edit' : 'tool', label: text || '此记录没有文本内容。' }];
}

export function activitySummary(items: SessionItem[]) {
  const nativeTurn = items.find(item => item.turnStatus);
  const runningItem = items.findLast(item => item.activityStatus === 'inProgress');
  const running = nativeTurn ? nativeTurn.turnStatus === 'inProgress' : !!runningItem;
  const durationMs = nativeTurn?.turnStatus === 'completed'
    ? items.find(item => Number.isSafeInteger(item.turnDurationMs) && item.turnDurationMs! >= 0)?.turnDurationMs : undefined;
  const elapsed = durationMs === undefined ? undefined : formatProcessDuration(durationMs);
  const label = elapsed ? `用时 ${elapsed}`
    : nativeTurn?.turnStatus === 'interrupted' ? '处理已中断'
    : nativeTurn?.turnStatus === 'failed' ? '处理未成功'
    : running ? runningItem?.activityLabel || '正在处理'
    : nativeTurn ? '处理过程' : items.at(-1)?.activityLabel || '执行过程';
  return {
    count: items.reduce((total, item) => total + activityDisplaySteps(item).length, 0),
    label,
    timed: elapsed !== undefined,
    failed: items.filter(didActivityFail).length,
    incomplete: items.some(item => item.readWarning),
    running,
  };
}

function formatProcessDuration(milliseconds: number): string {
  const seconds = Math.floor(milliseconds / 1000);
  if (seconds < 1) return '不到1秒';
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds % 3600 / 60);
  return `${hours ? `${hours}小时` : ''}${minutes ? `${minutes}分` : ''}${seconds % 60 || (!hours && !minutes) ? `${seconds % 60}秒` : ''}`;
}
