import {priorTurnBackground} from '../../shared/session-replies.js';
import {historySearchSnippet,searchableItemText,type NativeHistorySearchPage} from '../../shared/history-search.js';
import { EMPTY_SESSION_USAGE } from '../../shared/types.js';
import type { ActivityStep, SessionDetail, SessionHistoryPage, SessionItem, SessionPage, SessionSummary } from '../../shared/types.js';
import type {SessionReply,WorkerTurn} from '../../shared/session-replies.js';
import { DatabaseSync } from 'node:sqlite';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { assistantImageSources, historyImageSource, localImageSource, generatedImageSource, MAX_SESSION_ITEM_IMAGES } from './codex-images.js';
import {codexHistorySegments,type HistorySegment} from './codex-lineage.js';
import {withoutLegacyDevelopmentPolicy} from '../../shared/legacy-development-policy.js';
import { latestCodexTurns } from './codex-turns.js';

type Row = Record<string, unknown>;
export type CodexChangeSource='state'|'history';
type ListOptions = { limit?: number; offset?: number; search?: string; archived?: boolean };
export interface FileOutputCursor {revision:number;turnId:string;itemId:string}
/** The file catalogue needs to exclude questions without receiving their content. */
export type FileOutputMessage=SessionItem & {asyncPrompt?:true};
const MAX_MESSAGE_CHARS = 32768;
const MAX_ITEM_JSON_CHARS = 131072;
const FILE_OUTPUT_BATCH=64;
const MAX_USER_CONTENT_PARTS = 64;
// At most ten native image inputs (28M base64 characters each), plus text.
// Only the exact requested receipt may cross this larger bound into JS.
const MAX_RECEIPT_JSON_CHARS = 10 * 28_000_000 + 65536;
const VISIBLE_TYPES = [
  'userMessage', 'agentMessage', 'commandExecution', 'mcpToolCall', 'fileChange',
  'subAgentActivity', 'contextCompaction', 'collabAgentToolCall', 'dynamicToolCall',
  'functionCallOutput', 'imageGeneration', 'imageView', 'sleep', 'webSearch',
];
const HIDDEN_TYPES = ['reasoning', 'developerMessage', 'systemMessage'];
const placeholders = (values: unknown[]) => values.map(() => '?').join(',');

type HistoryBoundary = [number,number,number,string];
function historyCursor(id:string,row:Row):string {
  if(!Number.isSafeInteger(row.turn_ordinal)||!Number.isSafeInteger(row.item_ordinal)||typeof row.item_id!=='string')throw new Error('Unsupported history order');
  return Buffer.from(JSON.stringify([2,id,Number(row.depth??0),row.turn_ordinal,row.item_ordinal,row.item_id])).toString('base64url');
}
function historyBoundary(id:string,before:string|undefined):HistoryBoundary|undefined {
  if(before===undefined)return;
  try {
    if(!before||before.length>8192||!/^[A-Za-z0-9_-]+$/.test(before))throw new Error();
    const bytes=Buffer.from(before,'base64url');
    if(bytes.toString('base64url')!==before)throw new Error();
    const value:unknown=JSON.parse(bytes.toString('utf8'));
    if(!Array.isArray(value)||value[1]!==id)throw new Error();
    const parts=value.length===5&&value[0]===1?[0,...value.slice(2)]:value.length===6&&value[0]===2?value.slice(2):null;
    if(!parts||!Number.isSafeInteger(parts[0])||parts[0]<0||parts[0]>=32
      ||!Number.isSafeInteger(parts[1])||!Number.isSafeInteger(parts[2])
      ||typeof parts[3]!=='string'||!parts[3]||parts[3].length>4096)throw new Error();
    return parts as HistoryBoundary;
  } catch {throw Object.assign(new Error('历史分页位置无效，请重新读取会话。'),{status:400});}
}

/** Walk turns, then their items, in the same order as the history cursor.
 * A late write to an older turn must never displace a newer reply. Only
 * project JSON for the returned rows, not for the lookahead key. */
function indexedRecentRows(db:DatabaseSync,id:string,limit:number):Row[]|undefined {
  const indexes=db.prepare(`SELECT name FROM sqlite_schema WHERE type='index' AND name IN
    ('idx_thread_turns_page','idx_thread_items_by_turn_page','idx_thread_items_page')`).all();
  if(indexes.length!==3)return;
  // Native ordinals are unique. Custom/legacy layouts can have ties.
  const unique=(table:string,name:string)=>db.prepare(`PRAGMA index_list(${table})`).all()
    .some(index=>index.name===name&&index.unique===1&&!index.partial);
  if(!unique('thread_turns','idx_thread_turns_page')||!unique('thread_items','idx_thread_items_page'))return;
  const turns=db.prepare(`SELECT turn_id,rollout_ordinal FROM thread_turns INDEXED BY idx_thread_turns_page
    WHERE thread_id=? ORDER BY rollout_ordinal DESC`);
  const items=db.prepare(`SELECT item_id,rollout_ordinal FROM thread_items INDEXED BY idx_thread_items_by_turn_page
    WHERE thread_id=? AND turn_id=? AND item_type IN (${placeholders(VISIBLE_TYPES)})
    ORDER BY rollout_ordinal DESC LIMIT ?`);
  const keys:{turn:string;item:string;turnOrdinal:number;ordinal:number}[]=[];
  for(const t of turns.iterate(id)){
    if(typeof t.turn_id!=='string'||typeof t.rollout_ordinal!=='number')return;
    for(const i of items.all(id,t.turn_id,...VISIBLE_TYPES,limit+1-keys.length)){
      if(typeof i.item_id!=='string'||typeof i.rollout_ordinal!=='number')return;
      keys.push({turn:t.turn_id,item:i.item_id,turnOrdinal:t.rollout_ordinal,ordinal:i.rollout_ordinal});
    }
    if(keys.length>limit)break;
  }
  // The general query orders orphan items by their own ordinal. Only orphans
  // at or above the lookahead turn could change this window.
  const floor=keys[limit]?.turnOrdinal??Number.MIN_SAFE_INTEGER;
  if(db.prepare(`SELECT 1 FROM thread_items i INDEXED BY idx_thread_items_page
    WHERE i.thread_id=? AND i.rollout_ordinal>=?
    AND NOT EXISTS (SELECT 1 FROM thread_turns t WHERE t.thread_id=i.thread_id AND t.turn_id=i.turn_id)
    LIMIT 1`).get(id,floor))return;
  const project=db.prepare(`SELECT ${itemSelection(db)} FROM thread_items i
    JOIN thread_turns t ON t.thread_id=i.thread_id AND t.turn_id=i.turn_id
    WHERE i.thread_id=? AND i.turn_id=? AND i.item_id=?`);
  return keys.slice(0,limit).reverse().map(key=>({
    ...project.get(id,key.turn,key.item),depth:0,turn_ordinal:key.turnOrdinal,item_ordinal:key.ordinal,has_more:keys.length>limit
  }));
}

/** Keyset selection stays lightweight; only the bounded page reaches JSON projection. */
function historyRows(db:DatabaseSync,id:string,limit:number,before:HistoryBoundary|undefined,segments:HistorySegment[],{types=VISIBLE_TYPES,search,assistantOnly=false,exact}:{types?:string[];search?:string;assistantOnly?:boolean;exact?:[string,string]}={}):Row[] {
  const bindings=segments.flatMap(segment=>[segment.id,segment.end,segment.depth]);
  const columns=itemColumns(db);
  const frozen=columns.has('updated_at_ordinal')?'(l.depth=0 OR i.updated_at_ordinal<l.end_ordinal)':'l.depth=0';
  // SQLite extracts only public dialogue text; the host matches beyond the display cap.
  // Hidden reasoning, tool arguments/results and image pixels are deliberately excluded.
  const publicText=`CASE WHEN json_valid(i.item_json) THEN CASE i.item_type
    WHEN 'userMessage' THEN (SELECT group_concat(json_extract(value,'$.text'),char(10)) FROM json_each(i.item_json,'$.content') WHERE type='object' AND json_extract(value,'$.type')='text' AND json_type(value,'$.text')='text')
    WHEN 'agentMessage' THEN CASE WHEN json_type(i.item_json,'$.text')='text' THEN json_extract(i.item_json,'$.text') ELSE '' END
    ELSE '' END ELSE '' END`;
  if(search!==undefined)db.function('history_search_snippet',{deterministic:true},(kind,text)=>historySearchSnippet(kind==='userMessage'?withoutLegacyDevelopmentPolicy(typeof text==='string'?text:''):typeof text==='string'?text:'',search));
  const searchProjection=search===undefined?'':`,history_search_snippet(i.item_type,(${publicText})) AS search_snippet`;
  return db.prepare(`WITH lineage(thread_id,end_ordinal,depth) AS (VALUES ${segments.map(()=>'(?,?,?)').join(',')}), selected AS MATERIALIZED (
    SELECT i.thread_id, i.turn_id, i.item_id, l.depth, i.rollout_ordinal AS item_ordinal,
      COALESCE(t.rollout_ordinal, i.rollout_ordinal) AS turn_ordinal
    FROM thread_items i JOIN lineage l ON i.thread_id=l.thread_id AND i.rollout_ordinal<l.end_ordinal
      LEFT JOIN thread_turns t ON t.thread_id=i.thread_id AND t.turn_id=i.turn_id
    WHERE i.item_type IN (${placeholders(types)}) AND ${frozen}
      ${exact?'AND i.turn_id=? AND i.item_id=?':''}
      ${before?'AND (-l.depth, COALESCE(t.rollout_ordinal, i.rollout_ordinal), i.rollout_ordinal, i.item_id) < (?, ?, ?, ?)':''}
    ORDER BY l.depth ASC, turn_ordinal DESC, item_ordinal DESC, i.item_id DESC LIMIT ?
  ), page AS MATERIALIZED (SELECT * FROM selected ORDER BY depth ASC, turn_ordinal DESC, item_ordinal DESC, item_id DESC LIMIT ?)
  SELECT ${itemSelection(db,columns)}${searchProjection}, s.depth, s.turn_ordinal, s.item_ordinal, (SELECT COUNT(*) FROM selected)>? AS has_more
    FROM page s JOIN thread_items i ON i.thread_id=s.thread_id AND i.turn_id=s.turn_id AND i.item_id=s.item_id
    LEFT JOIN thread_turns t ON t.thread_id=i.thread_id AND t.turn_id=i.turn_id
    ${assistantOnly?"WHERE i.item_type='agentMessage'":''}
    ORDER BY s.depth ASC, s.turn_ordinal DESC, s.item_ordinal DESC, s.item_id DESC`)
    .all(...bindings,...types,...(exact??[]),...(before?[-before[0],...before.slice(1)]:[]),limit+1,limit,limit).reverse();
}

function object(value: unknown): Row {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Row : {};
}

function string(value: unknown, max = 1024): string {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

function date(value: unknown): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : null;
}

function boundedInteger(value: number | undefined, fallback: number, minimum: number, maximum: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(minimum, Math.min(maximum, Math.floor(value))) : fallback;
}

function withDatabase<T>(path: string, read: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout=50; PRAGMA query_only=ON');
    db.exec('BEGIN');
    return read(db);
  } finally {
    db.close();
  }
}

function threadSelection(db: DatabaseSync, projection: 'session' | 'file-stamp' = 'session'): string {
  const columns = new Set(db.prepare('PRAGMA table_info(threads)').all().map((row) => row.name));
  if (!columns.has('id')) throw new Error('Unsupported Codex session index');
  const fields = projection === 'file-stamp' ? ['id', 'updated_at_ms', 'updated_at']
    : ['id', 'title', 'name', 'cwd', 'model', 'updated_at_ms', 'updated_at', 'archived', 'history_mode'];
  return fields.map((key) => columns.has(key) ? `"${key}"` : `NULL AS "${key}"`).join(', ');
}

function itemColumns(db: DatabaseSync) {
  return new Set(db.prepare('PRAGMA table_info(thread_items)').all().map(row => row.name));
}

function itemSelection(db: DatabaseSync, columns = itemColumns(db)): string {
  const revision = columns.has('updated_at_ordinal') ? 'i.updated_at_ordinal' : 'NULL AS updated_at_ordinal';
  const turnColumns = new Set(db.prepare('PRAGMA table_info(thread_turns)').all().map((row) => row.name));
  const turnMetadata = ['status', 'started_at', 'completed_at', 'duration_ms']
    .map(key => {
      // Filter unsupported numeric values before node:sqlite decodes INTEGERs,
      // since an out-of-range integer otherwise rejects the whole history read.
      const value = !turnColumns.has(key) ? 'NULL' : key === 'status' ? 't.status'
        : `CASE WHEN typeof(t.${key}) IN ('integer', 'real') AND t.${key} BETWEEN 0 AND ${Number.MAX_SAFE_INTEGER} THEN t.${key} ELSE NULL END`;
      return `${value} AS turn_${key}`;
    }).join(', ');
  // Inline image data can dwarf the surrounding user text. Project valid JSON
  // fields inside SQLite instead of truncating its serialization mid-string.
  // Only bounded text and image locators cross into JS; pixels remain in the DB.
  const userProjection = `CASE WHEN i.item_type = 'userMessage' AND json_valid(i.item_json)
    THEN CASE WHEN json_type(i.item_json, '$.content') = 'array' THEN json_object(
      'clientId', CASE WHEN json_type(i.item_json, '$.clientId') = 'text' AND length(json_extract(i.item_json, '$.clientId')) BETWEEN 1 AND 200 THEN json_extract(i.item_json, '$.clientId') END,
      'content', json((SELECT json_group_array(json_object(
        'type', substr(json_extract(body, '$.type'), 1, 100),
        'text', CASE WHEN json_type(body, '$.text') = 'text' THEN
          substr(json_extract(body, '$.text'), 1, max(0, ${MAX_MESSAGE_CHARS + 1} - text_offset)) END,
        'path', CASE WHEN json_type(body, '$.path') = 'text' THEN substr(json_extract(body, '$.path'), 1, 4097) END,
        'urlPrefix', CASE WHEN json_type(body, '$.url') = 'text' THEN substr(json_extract(body, '$.url'), 1, 80) END,
        'urlLength', CASE WHEN json_type(body, '$.url') = 'text' THEN length(json_extract(body, '$.url')) END,
        'contentIndex', content_index
      )) FROM (
        SELECT *, COALESCE(SUM(CASE WHEN json_extract(body, '$.type') = 'text' AND json_type(body, '$.text') = 'text'
          THEN length(json_extract(body, '$.text')) + 1 ELSE 0 END)
          OVER (ORDER BY content_index ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS text_offset
        FROM (SELECT CAST(key AS INTEGER) AS content_index, CASE WHEN type = 'object' THEN value ELSE '{}' END AS body
          FROM json_each(i.item_json, '$.content') WHERE CAST(key AS INTEGER) < ${MAX_USER_CONTENT_PARTS})
        ORDER BY content_index
      ))), 'contentTruncated', json_array_length(i.item_json, '$.content') > ${MAX_USER_CONTENT_PARTS}
    ) END END AS projected_user_json`;
  const generatedProjection=`CASE WHEN i.item_type='imageGeneration' AND json_valid(i.item_json) THEN json_object(
    'status',CASE WHEN json_type(i.item_json,'$.status')='text' THEN substr(json_extract(i.item_json,'$.status'),1,60) END,
    'savedPath',CASE WHEN json_type(i.item_json,'$.savedPath')='text' THEN substr(json_extract(i.item_json,'$.savedPath'),1,4097) END,
    'resultPrefix',CASE WHEN json_type(i.item_json,'$.result')='text' THEN substr(json_extract(i.item_json,'$.result'),1,80) END,
    'resultLength',CASE WHEN json_type(i.item_json,'$.result')='text' THEN length(json_extract(i.item_json,'$.result')) END
  ) END AS projected_image_json`;
  return `i.thread_id, i.item_id, i.turn_id, ${revision}, i.item_type, ${userProjection}, ${generatedProjection},
    CASE WHEN i.item_type NOT IN ('userMessage','imageGeneration') THEN substr(i.item_json, 1, ${MAX_ITEM_JSON_CHARS}) END AS item_json,
    ${columns.has('created_at_ms')?'i.created_at_ms':'NULL AS created_at_ms'}, ${turnMetadata}`;
}

function turnTimestamp(value: unknown): string | undefined {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) return;
  // Native thread_turns timestamps use Unix seconds; item timestamps use milliseconds.
  return date(value * 1000) ?? undefined;
}

function turnMetadata(row: Row): Partial<SessionItem> {
  const result: Partial<SessionItem> = {};
  if (row.turn_status === 'inProgress' || row.turn_status === 'completed'
    || row.turn_status === 'interrupted' || row.turn_status === 'failed') result.turnStatus = row.turn_status;
  const startedAt = turnTimestamp(row.turn_started_at);
  const completedAt = turnTimestamp(row.turn_completed_at);
  if (startedAt) result.turnStartedAt = startedAt;
  if (completedAt) result.turnCompletedAt = completedAt;
  if (typeof row.turn_duration_ms === 'number' && Number.isSafeInteger(row.turn_duration_ms) && row.turn_duration_ms >= 0) {
    result.turnDurationMs = row.turn_duration_ms;
  }
  return result;
}

function summary(row: Row, state = 'unknown'): SessionSummary {
  return {
    id: string(row.id), provider: 'codex',
    title: string(row.name, 500).trim() || string(row.title, 500).trim() || '未命名会话',
    cwd: string(row.cwd, 2048), model: string(row.model, 200) || null,
    updatedAt: date(row.updated_at_ms ?? (typeof row.updated_at === 'number' ? row.updated_at * 1000 : null)) ?? '',
    archived: row.archived === 1, state, stateSource: 'persisted',
    capabilities: {
      read: true, send: false, interrupt: false,
      reason: '仅连接本地持久化记录；尚未验证可控制原会话运行时的通道。',
    },
  };
}

function readActionFile(value: unknown): { fileName: string; filePath: string } | undefined {
  if (typeof value !== 'string' || !value || value.length > 4096
    || /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(value)) return;
  const fileName = basename(value);
  if (!fileName || fileName === '.' || fileName === '..' || fileName.length > 80) return;
  return { fileName, filePath: value };
}

export function commandActivityLabel(body: Row): string | undefined {
  if (body.status !== 'inProgress' && body.status !== 'completed') return;
  if (body.exitCode != null && body.exitCode !== 0) return;
  if (!Array.isArray(body.commandActions) || !body.commandActions.length || body.commandActions.length > 32) return;
  const actions = body.commandActions.map(object);
  const type = actions[0].type;
  if (!actions.every(action => action.type === type)) return;
  const prefix = body.status === 'inProgress' ? '正在' : '已';
  if (type === 'search') return `${prefix}搜索文件`;
  if (type === 'listFiles') return `${prefix}列出文件`;
  if (type !== 'read') return;
  // These paths come from Codex's structured action classification. Never parse
  // shell command text or use an arbitrary command/display name as a filename.
  const paths: string[] = [];
  for (const action of actions) {
    const file = readActionFile(action.path);
    if (!file) return;
    paths.push(file.filePath);
  }
  const count = new Set(paths).size;
  return `${prefix}读取 ${basename(paths[0])}${count > 1 ? ` 等 ${count} 个文件` : ''}`;
}

export function commandActivitySteps(body: Row): ActivityStep[] {
  const failed = body.status === 'failed' || (typeof body.exitCode === 'number' && body.exitCode !== 0);
  const fallback: ActivityStep = { kind: 'command', label: failed ? '命令运行失败'
    : body.status === 'declined' ? '命令未获批准'
    : body.status === 'inProgress' ? '正在运行命令'
    : body.status === 'completed' && body.exitCode === 0 ? '已运行命令' : '运行命令（状态未提供）' };
  if (failed || (body.status !== 'inProgress' && body.status !== 'completed')
    || (body.exitCode != null && body.exitCode !== 0)
    || !Array.isArray(body.commandActions) || !body.commandActions.length || body.commandActions.length > 32) return [fallback];
  const prefix = body.status === 'inProgress' ? '正在' : '已';
  return body.commandActions.map(value => {
    const action = object(value);
    if (action.type === 'read') {
      const file = readActionFile(action.path);
      return file ? { kind: 'read', label: `${prefix}读取`, ...file } : { ...fallback };
    }
    if (action.type === 'search') return { kind: 'search', label: `${prefix}搜索文件` };
    if (action.type === 'listFiles') return { kind: 'list', label: `${prefix}列出文件` };
    return { ...fallback };
  });
}

function subAgentActivitySteps(body: Row): ActivityStep[] | undefined {
  if (typeof body.agentPath !== 'string' || body.agentPath.length > 4096) return;
  // Native agentPath is an explicit identity, not a tool prompt or inferred title.
  const match = /^\/root\/(?:[a-zA-Z0-9_-]+\/)*([a-zA-Z0-9_-]+)$/.exec(body.agentPath);
  if (!match || match[1].length > 80) return;
  const action = body.kind === 'started' ? '开始工作' : body.kind === 'completed' ? '完成工作'
    : body.kind === 'interacted' ? '参与协作' : undefined;
  if (!action) return;
  const name = match[1].replaceAll('_', ' ');
  return [{ kind: 'agent', label: `${name[0].toUpperCase()}${name.slice(1)} ${action}` }];
}

// Only a page starting exactly at a user message lacks the preceding turn
// context. Check for an earlier user key without loading its text or images.
function markLeadingSteer(db: DatabaseSync, first: Row | undefined, segments: HistorySegment[]) {
  if (!first?.has_more || first.item_type !== 'userMessage' || typeof first.turn_id !== 'string'
    || typeof first.item_id !== 'string' || typeof first.item_ordinal !== 'number') return;
  const segment = segments.find(s => s.id === first.thread_id);
  if (!segment) return;
  const earlier = db.prepare(`SELECT 1 FROM thread_items WHERE thread_id=? AND turn_id=? AND item_type='userMessage'
    AND (rollout_ordinal,item_id)<(?,?) ${segment.depth ? 'AND updated_at_ordinal<?' : ''} LIMIT 1`)
    .get(segment.id, first.turn_id, first.item_ordinal, first.item_id, ...(segment.depth ? [segment.end] : []));
  if (earlier) first.continues_turn = true;
}

function formatItem(row: Row, historyPath: string): { item: SessionItem; incomplete: boolean } {
  const kind = string(row.item_type, 100);
  const item: SessionItem = {
    id: string(row.item_id), role: 'tool', text: '', kind,
    timestamp: date(row.created_at_ms), ...turnMetadata(row),
  };
  const turnId = string(row.turn_id);
  if (turnId) item.turnId = turnId;
  if (typeof row.updated_at_ordinal === 'number' && Number.isSafeInteger(row.updated_at_ordinal) && row.updated_at_ordinal >= 0) {
    item.revision = row.updated_at_ordinal;
  }
  let body: Row;
  try {
    const decoded: unknown = JSON.parse(typeof row.projected_user_json === 'string'
      ? row.projected_user_json : typeof row.projected_image_json === 'string' ? row.projected_image_json : string(row.item_json, MAX_ITEM_JSON_CHARS));
    if (decoded === null || typeof decoded !== 'object' || Array.isArray(decoded)) throw new Error('Invalid item');
    body = object(decoded);
  } catch {
    return { item: { ...item, role: kind === 'userMessage' ? 'user' : 'system', text: '此条持久化记录损坏或超过读取长度，正文未显示。', readWarning: 'unreadable' }, incomplete: true };
  }
  let incomplete = false;
  if (kind === 'userMessage') {
    item.role = 'user';
    if (row.continues_turn) item.continuesTurn = true;
    if(typeof body.clientId==='string'&&body.clientId.length>0&&body.clientId.length<=200)item.clientRequestId=body.clientId;
    if (!Array.isArray(body.content)) {
      item.text = '此条用户消息格式无法读取。';
      item.readWarning = 'unreadable';
      incomplete = true;
    } else {
      item.hasUnshownAttachments = false;
      item.text = body.content.flatMap((part: unknown, index: number) => {
        const content = object(part);
        if (content.type === 'text' && typeof content.text === 'string') return [withoutLegacyDevelopmentPolicy(content.text)];
        if (content.type === 'localImage' && (item.imageSources?.length ?? 0) < MAX_SESSION_ITEM_IMAGES) {
          const image = localImageSource(content.path, item, index);
          if (image) { (item.imageSources ??= []).push(image); return []; }
        }
        if (content.type === 'image' && (item.imageSources?.length ?? 0) < MAX_SESSION_ITEM_IMAGES) {
          const image = historyImageSource(content, historyPath, string(row.thread_id), item);
          if (image) { (item.imageSources ??= []).push(image); return []; }
        }
        incomplete = true;
        item.readWarning = 'attachment';
        item.hasUnshownAttachments = true;
        return ['[附件或非文本内容未展开]'];
      }).join('\n');
      if (body.contentTruncated === 1) {
        item.text += '\n[消息内容过多，仅显示前部分]';
        item.readWarning = 'truncated';
        incomplete = true;
      }
    }
  } else if (kind === 'agentMessage') {
    item.role = 'assistant';
    if (body.delivery === 'async' && Array.isArray(body.questions) && body.questions.length > 0 && body.questions.length <= 10
      && body.questions.every((value:unknown) => {
        const q=object(value);
        return typeof q.title==='string' && q.title.length<=12000 && (q.options===null || Array.isArray(q.options) && q.options.length<=20 && q.options.every((option:unknown)=>typeof option==='string' && option.length<=2000));
      })) item.asyncQuestions=body.questions.map((value:unknown)=>{const q=object(value);return {title:q.title as string,options:q.options as string[]|null};});
    if (body.phase === 'commentary') item.assistantPhase = 'commentary';
    // Native async prompts also use final_answer, but asking a question does not
    // end the running process. Keep the prompt visible without a final boundary.
    else if (body.phase === 'final_answer' && !item.asyncQuestions) item.assistantPhase = 'final';
    item.text = typeof body.text === 'string' ? body.text : '此条回复格式无法读取。';
    incomplete = typeof body.text !== 'string';
    if (incomplete) item.readWarning = 'unreadable';
  } else {
    // Tool arguments, outputs, agent prompts and compaction bodies can contain private
    // internals. Display only an explicit, bounded metadata projection.
    const status = string(body.status, 60);
    if (status === 'inProgress' || status === 'completed' || status === 'failed' || status === 'declined') {
      item.activityStatus = status;
    }
    if (kind === 'commandExecution' && typeof body.exitCode === 'number' && Number.isSafeInteger(body.exitCode)) {
      item.exitCode = body.exitCode;
    }
    if (kind === 'commandExecution') {
      const activityLabel = commandActivityLabel(body);
      if (activityLabel) item.activityLabel = activityLabel;
      item.activitySteps = commandActivitySteps(body);
    } else if (kind === 'subAgentActivity') {
      const steps = subAgentActivitySteps(body);
      if (steps) item.activitySteps = steps;
    }
    const labels: Record<string, string> = {
      commandExecution: '命令执行', mcpToolCall: '工具调用', fileChange: '文件修改',
      subAgentActivity: '子代理活动', contextCompaction: '上下文已压缩',
      collabAgentToolCall: '代理协作', dynamicToolCall: '动态工具调用',
      functionCallOutput: '工具返回', imageGeneration: '图片生成', imageView: '图片查看',
      sleep: '等待', webSearch: '网页搜索',
    };
    item.text = labels[kind] ?? '工具活动';
    if (kind === 'mcpToolCall') {
      const identity = [string(body.server, 100), string(body.tool, 100)].filter(Boolean).join('/');
      if (identity) item.text += ` · ${identity}`;
    }
    if (kind === 'commandExecution' && typeof body.exitCode === 'number') item.text += ` · 退出码 ${body.exitCode}`;
    if (kind === 'fileChange' && Array.isArray(body.changes)) item.text += ` · ${body.changes.length} 个文件`;
    if (status) item.text += ` · ${status}`;
    if (kind === 'contextCompaction') item.role = 'system';
  }
  if (item.text.length > MAX_MESSAGE_CHARS) {
    item.text = item.text.slice(0, MAX_MESSAGE_CHARS) + '\n[正文超过读取长度，已截断]';
    item.readWarning = 'truncated';
    incomplete = true;
  }
  if (kind === 'agentMessage') {
    const sources = assistantImageSources(item.text, item);
    if (sources.length) item.imageSources = sources;
  } else if (kind === 'imageGeneration' && body.status === 'completed') {
    const source=localImageSource(body.savedPath,item,0)??generatedImageSource(body,historyPath,string(row.thread_id),item);
    if(source)item.imageSources=[source];else item.hasUnshownAttachments=true;
  } else if (kind === 'imageView') {
    const source = localImageSource(body.path, item, 0);
    if (source) item.imageSources = [source];
    else item.hasUnshownAttachments = true;
  }
  return { item, incomplete };
}

type QuestionCursor = {projection:number; next:number; offset:number; revision:string};

/** Only trust a committed native projection with an indexed change sequence.
 * Older history layouts keep the complete, read-only query. */
function questionCursor(db:DatabaseSync,id:string):QuestionCursor|undefined {
  try{
    if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='index' AND tbl_name='thread_items' AND name='idx_thread_items_updated_page'").get())return;
    const row=db.prepare(`SELECT rowid AS projection,next_rollout_ordinal AS ordinal,next_rollout_byte_offset AS offset,
      hex(items_revision) AS revision FROM thread_history_projection_state
      WHERE thread_id=? AND items_revision_byte_offset=next_rollout_byte_offset`).get(id);
    if(!row||typeof row.projection!=='number'||!Number.isSafeInteger(row.projection)
      ||typeof row.ordinal!=='number'||!Number.isSafeInteger(row.ordinal)||row.ordinal<0
      ||typeof row.offset!=='number'||!Number.isSafeInteger(row.offset)||row.offset<0
      ||typeof row.revision!=='string'||!row.revision||row.revision.length>256)return;
    // A nullable or out-of-sync update sequence cannot safely partition the rows.
    // Both probes are seeks on (thread_id, updated_at_ordinal).
    if(db.prepare(`SELECT 1 FROM thread_items INDEXED BY idx_thread_items_updated_page
      WHERE thread_id=? AND updated_at_ordinal IS NULL LIMIT 1`).get(id)
      ||db.prepare(`SELECT 1 FROM thread_items INDEXED BY idx_thread_items_updated_page
      WHERE thread_id=? AND updated_at_ordinal>=? LIMIT 1`).get(id,row.ordinal))return;
    return {projection:row.projection,next:row.ordinal,offset:row.offset,revision:row.revision};
  }catch{return;} // Older schema or projection without rowid.
}

export class CodexAdapter {
  // Worker-local identities only. Re-read the matched rows and turn state in
  // the current transaction, never retain question text or approval state.
  private readonly questionKeys=new Map<string,QuestionCursor & {keys:string}>();
  private readonly codexHome: string;
  private readonly changeStamps=new Map<CodexChangeSource,Map<string,string>>();

  constructor({ codexHome = join(homedir(), '.codex') }: { codexHome?: string } = {}) {
    this.codexHome = resolve(codexHome);
  }

  available(): boolean {
    try {
      return withDatabase(join(this.codexHome, 'state_5.sqlite'), (db) =>
        Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='threads'").get()));
    } catch {
      return false;
    }
  }

  /** Compare only the native per-thread indexes. null requests a broad hint
   * when no reliable comparison is possible. Never walk turns or item bodies. */
  changedThreads(source:CodexChangeSource):string[]|null {
    const history=source==='history';
    const file=history?'thread_history_1.sqlite':'state_5.sqlite';
    const previous=this.changeStamps.get(source);
    this.changeStamps.delete(source);
    try{
      const current=withDatabase(join(this.codexHome,file),db=>{
        const table=history?'thread_history_projection_state':'threads';
        const id=history?'thread_id':'id';
        const columns=new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(row=>row.name));
        const supported=history?columns.has('next_rollout_ordinal'):columns.has('updated_at_ms')||columns.has('updated_at');
        if(!supported||!columns.has(id))return null;
        const fields=(history
          ?['next_rollout_ordinal','next_rollout_byte_offset','items_revision','items_revision_byte_offset']
          :['updated_at_ms','updated_at','recency_at_ms','tokens_used','archived','is_pinned','section_position']
        ).filter(field=>columns.has(field)).map(field=>field==='items_revision'?'hex(items_revision)':field);
        // A rename or model change need not advance the native activity clock.
        // Match the display bounds in summary() and keep metadata in the worker.
        if(!history)for(const [field,limit] of Object.entries({name:500,title:500,cwd:2048,model:200,project_id:128,thread_section_id:128})){
          if(columns.has(field))fields.push(`substr(${field},1,${limit})`);
        }
        const rows=db.prepare(`SELECT ${id} AS id,json_array(${fields.join(',')}) AS stamp FROM ${table} LIMIT 10001`).all();
        if(rows.length>10000)return null;
        const stamps=new Map<string,string>();
        for(const row of rows){
          if(typeof row.id!=='string'||!row.id||row.id.length>128||stamps.has(row.id)||typeof row.stamp!=='string')return null;
          stamps.set(row.id,row.stamp);
        }
        return stamps;
      });
      if(!current)return null;
      this.changeStamps.set(source,current);
      if(!previous)return null;
      const changed:string[]=[];
      for(const [id,stamp] of current)if(previous.get(id)!==stamp)changed.push(id);
      for(const id of previous.keys())if(!current.has(id))changed.push(id);
      return changed.length>64?null:changed;
    }catch{return null;}
  }

  async list(options: ListOptions = {}): Promise<SessionPage> {
    const limit = boundedInteger(options.limit, 50, 1, 200);
    const offset = boundedInteger(options.offset, 0, 0, Number.MAX_SAFE_INTEGER);
    const observedAt = new Date().toISOString();
    try {
      const result = withDatabase(join(this.codexHome, 'state_5.sqlite'), (db) => {
        const selection = threadSelection(db);
        const clauses: string[] = [];
        const params: (string | number)[] = [];
        if (typeof options.archived === 'boolean') {
          clauses.push('COALESCE(archived, 0) = ?');
          params.push(Number(options.archived));
        }
        if (options.search?.trim()) {
          clauses.push("(COALESCE(name, '') LIKE ? ESCAPE '\\' OR COALESCE(title, '') LIKE ? ESCAPE '\\' OR COALESCE(cwd, '') LIKE ? ESCAPE '\\')");
          const search = '%' + options.search.trim().slice(0, 1000).replace(/[\\%_]/g, '\\$&') + '%';
          params.push(search, search, search);
        }
        const where = clauses.length ? ' WHERE ' + clauses.join(' AND ') : '';
        const source = `(SELECT ${selection} FROM threads)`;
        const total = Number(db.prepare(`SELECT COUNT(*) AS count FROM ${source}${where}`).get(...params)?.count ?? 0);
        const rows = db.prepare(`SELECT * FROM ${source}${where} ORDER BY COALESCE(updated_at_ms, updated_at * 1000, 0) DESC, id DESC LIMIT ? OFFSET ?`)
          .all(...params, limit, offset);
        return { rows, total };
      });
      const statuses = this.states(result.rows.map((row) => string(row.id)));
      return {
        items: result.rows.map((row) => summary(row, statuses.get(string(row.id)))),
        total: result.total, limit, offset, observedAt,
        scope: `本机 Codex 持久化索引；${options.archived === undefined ? '含已归档会话' : options.archived ? '仅已归档' : '仅未归档'}${options.search?.trim() ? '；已应用搜索' : ''}。总数对应当前筛选；运行状态为持久化快照。`,
      };
    } catch {
      return { items: [], total: 0, limit, offset, observedAt, scope: '本机 Codex 索引不可用，无法确定会话总数。' };
    }
  }

  fileThreads():Array<{id:string;stamp:string}>{
    return withDatabase(join(this.codexHome,'state_5.sqlite'),db=>(db.prepare(`SELECT ${threadSelection(db,'file-stamp')} FROM threads WHERE archived=0 ORDER BY COALESCE(updated_at_ms,updated_at,0) DESC LIMIT 10000`).all()).map(row=>({id:string(row.id),stamp:String(row.updated_at_ms??row.updated_at??'')})));
  }
  /** Producer events, not conversation search. Only new output metadata crosses into JS. */
  fileOutputs(id:string,cursor?:FileOutputCursor,mode?:'delivery-links'):{items:FileOutputMessage[];paths:string[];cursor?:FileOutputCursor;more:boolean}{
    if(cursor&&(!Number.isSafeInteger(cursor.revision)||cursor.revision<0||typeof cursor.turnId!=='string'||cursor.turnId.length>4096||typeof cursor.itemId!=='string'||cursor.itemId.length>4096))throw Error('Invalid file output cursor');
    return withDatabase(join(this.codexHome,'thread_history_1.sqlite'),db=>{
      const revisionColumn=db.prepare('PRAGMA table_info(thread_items)').all().find(column=>column.name==='updated_at_ordinal');
      const revised=revisionColumn!==undefined;
      // Native NOT NULL revisions can seek the index directly; COALESCE would
      // scan the thread again on every poll. Older nullable schemas still need it.
      const revision=revisionColumn?.notnull===1?'i.updated_at_ordinal':revised?'COALESCE(i.updated_at_ordinal,i.rollout_ordinal)':'i.rollout_ordinal';
      // Without item revisions an active item may change in place. Keep its prefix
      // unsealed until the turn/file event completes, rather than losing the final path.
      const pending=revised?undefined:db.prepare(`SELECT i.rollout_ordinal,i.turn_id,i.item_id FROM thread_items i LEFT JOIN thread_turns t ON t.thread_id=i.thread_id AND t.turn_id=i.turn_id
        WHERE i.thread_id=? AND i.item_type IN ('agentMessage','fileChange') AND
        (COALESCE(t.status,'unknown') NOT IN ('completed','interrupted','failed') OR (t.status='completed' AND i.item_type='fileChange' AND json_valid(i.item_json) AND json_extract(i.item_json,'$.status')='inProgress'))
        ORDER BY i.rollout_ordinal,i.turn_id,i.item_id LIMIT 1`).get(id);
      const rows=db.prepare(`SELECT i.item_id,i.turn_id,i.item_type,${revision} AS revision,
        CASE WHEN json_valid(i.item_json) THEN CASE WHEN i.item_type='agentMessage' THEN json_object(
          'text',CASE WHEN json_type(i.item_json,'$.text')='text' THEN substr(json_extract(i.item_json,'$.text'),1,131072) END,
          'phase',CASE json_extract(i.item_json,'$.phase') WHEN 'commentary' THEN 'commentary' WHEN 'final_answer' THEN 'final' END,
          'asyncPrompt',json_extract(i.item_json,'$.delivery')='async')
        ELSE json_object('status',json_extract(i.item_json,'$.status'),'paths',json((SELECT json_group_array(path) FROM (SELECT substr(json_extract(value,'$.path'),1,8192) AS path FROM json_each(i.item_json,'$.changes') WHERE json_type(value,'$.path')='text' LIMIT 1000)))) END ELSE '{}' END AS output_json
        FROM thread_items i WHERE i.thread_id=? AND i.item_type ${mode==='delivery-links'?"='agentMessage'":"IN ('agentMessage','fileChange')"} ${cursor?`AND (${revision},i.turn_id,i.item_id)>(?,?,?)`:''}
        ${pending?'AND (i.rollout_ordinal,i.turn_id,i.item_id)<(?,?,?)':''} ORDER BY ${revision},i.turn_id,i.item_id LIMIT ${FILE_OUTPUT_BATCH}`).all(id,...(cursor?[cursor.revision,cursor.turnId,cursor.itemId]:[]),...(pending?[pending.rollout_ordinal,pending.turn_id,pending.item_id]:[]));
      const items:FileOutputMessage[]=[],paths:string[]=[];
      for(const row of rows){
        const value=JSON.parse(String(row.output_json));
        // Advance the migration cursor even for a batch with no links. Keep
        // ordinary historical replies and patch metadata off the main thread.
        if(mode==='delivery-links'&&(typeof value.text!=='string'||!value.text.includes('](')&&!value.text.includes(':codex-file-citation{')))continue;
        if(row.item_type==='agentMessage'&&typeof value.text==='string')items.push({
          id:String(row.item_id),role:'assistant',kind:'agentMessage',text:value.text,timestamp:null,
          ...(value.asyncPrompt?{asyncPrompt:true}:value.phase?{assistantPhase:value.phase}:{})
        });
        else if(!['failed','declined','inProgress'].includes(value.status)&&Array.isArray(value.paths))paths.push(...value.paths.filter((path:unknown)=>typeof path==='string'));
      }
      const last=rows.at(-1);return {items,paths,cursor:last?{revision:Number(last.revision),turnId:String(last.turn_id),itemId:String(last.item_id)}:cursor,more:rows.length===FILE_OUTPUT_BATCH};
    });
  }
  readRecent(id:string,limit:number) {return this.read(id,limit,{recent:true});}
  async read(id: string, limit = 150, options:{metadataOnly?:boolean;fileReferences?:boolean|'visible-window';recent?:boolean}={}): Promise<SessionDetail> {
    const row = withDatabase(join(this.codexHome, 'state_5.sqlite'), (db) =>
      db.prepare(`SELECT ${threadSelection(db)} FROM threads WHERE id = ?`).get(id));
    if (!row) throw new Error('Session not found');
    const session = summary(row,options.metadataOnly||options.fileReferences?'unknown':this.states([id]).get(id));
    const fileMetadata={coverage:'partial' as const,coverageNote:'文件目录只读取会话身份及文件引用。',totalItems:null,usage:EMPTY_SESSION_USAGE};
    if(options.metadataOnly)return {session,items:[],...fileMetadata,observedAt:new Date().toISOString()};
    let segments:HistorySegment[];
    try{segments=await codexHistorySegments(this.codexHome,id,source=>withDatabase(join(this.codexHome,'state_5.sqlite'),db=>db.prepare('SELECT rollout_path FROM threads WHERE id=?').get(source)?.rollout_path));}
    catch{segments=[];}
    if(options.fileReferences){
      const visible=options.fileReferences==='visible-window';
      let items:SessionItem[]=[];
      try{
        if(!segments.length)throw Error('File reference history unavailable');
        const selection=visible?{assistantOnly:true}:{types:['agentMessage']};
        const path=join(this.codexHome,'thread_history_1.sqlite');
        items=withDatabase(path,db=>historyRows(db,id,boundedInteger(limit,200,1,200),undefined,segments,selection).map(row=>formatItem(row,path).item));
      }catch(error){if(!visible)throw error;}
      return {session,items,...fileMetadata,observedAt:new Date().toISOString()};
    }
    const history = segments.length?this.history(id, boundedInteger(limit, 150, 1, 200), row.history_mode,segments,options.recent):{items:[],latestTurn:null,totalItems:null,coverage:'unknown' as const,coverageNote:'分支历史来源无法完整核对，请在 Codex 中查看。'};
    const observedAt = new Date().toISOString();
    return {
      session, ...history, usage: EMPTY_SESSION_USAGE,
      observedAt,
    };
  }

  /** Background notifications need the latest native lifecycle and a result
   * marker, not conversation pagination, inherited history, images or usage. */
  async readNotificationState(id:string):Promise<Pick<SessionDetail,'session'|'latestTurn'> & {hasResult:boolean}> {
    const {session}=await this.read(id,1,{metadataOnly:true});
    try{return withDatabase(join(this.codexHome,'thread_history_1.sqlite'),db=>{
      const latestTurn=latestCodexTurns(db,[id]).get(id)??null;
      if(!latestTurn)return {session,latestTurn,hasResult:false};
      const rows=db.prepare(`SELECT ${itemSelection(db)} FROM thread_items i
        LEFT JOIN thread_turns t ON t.thread_id=i.thread_id AND t.turn_id=i.turn_id
        WHERE i.thread_id=? AND i.turn_id=? AND i.item_type='agentMessage'
        ORDER BY i.rollout_ordinal DESC,i.item_id DESC`).iterate(id,latestTurn.id);
      let hasResult=false;
      for(const row of rows){
        const {item}=formatItem(row,join(this.codexHome,'thread_history_1.sqlite'));
        if(item.role==='assistant'&&item.readWarning!=='unreadable'&&item.assistantPhase!=='commentary'&&!item.asyncQuestions?.length&&item.text.trim()){hasResult=true;break;}
      }
      return {session,latestTurn,hasResult};
    });}catch{
      // Lifecycle failure must not prevent the caller collecting live approvals.
      return {session,latestTurn:null,hasResult:false};
    }
  }

  async readHistoryPage(id:string,options:{before?:string;limit?:number;turnId?:string;itemId?:string}={}):Promise<SessionHistoryPage> {
    const before=historyBoundary(id,options.before);
    try {
      const thread=withDatabase(join(this.codexHome,'state_5.sqlite'),db=>db.prepare(`SELECT ${threadSelection(db)} FROM threads WHERE id=?`).get(id));
      if(!thread)throw Object.assign(new Error('Session not found'),{status:404});
      if(thread.history_mode!=='paginated')throw new Error('Unsupported history mode');
      const segments=await codexHistorySegments(this.codexHome,id,source=>withDatabase(join(this.codexHome,'state_5.sqlite'),db=>db.prepare('SELECT rollout_path FROM threads WHERE id=?').get(source)?.rollout_path));
      return withDatabase(join(this.codexHome,'thread_history_1.sqlite'),db=>{
        const exact:[string,string]|undefined=options.turnId&&options.itemId?[options.turnId,options.itemId]:undefined;
        const rows=historyRows(db,id,exact?1:boundedInteger(options.limit,100,1,200),before,segments,{exact});
        markLeadingSteer(db,rows[0],segments);
        const hasMore=!!rows[0]?.has_more;
        return {threadId:id,items:rows.map(row=>{const item=formatItem(row,join(this.codexHome,'thread_history_1.sqlite')).item;if(row.thread_id!==id)for(const source of item.imageSources??[])if(source.encoding==='codex-history-image')source.inheritedForThreadId=id;return item;}),
          nextCursor:hasMore?historyCursor(id,rows[0]):null,hasMore,observedAt:new Date().toISOString()};
      });
    } catch(error) {
      if((error as {status?:number}).status===404)throw error;
      throw Object.assign(new Error('本地会话历史暂不可读取，请稍后重试。'),{status:503});
    }
  }

  async searchHistoryPage(id:string,options:{query:string;before?:string;limit?:number}):Promise<NativeHistorySearchPage> {
    const query=options.query.trim();if(!query||query.length>200)throw Object.assign(Error('请填写 1–200 字的搜索内容。'),{status:400});
    const before=historyBoundary(id,options.before);
    try{
      const thread=withDatabase(join(this.codexHome,'state_5.sqlite'),db=>db.prepare(`SELECT ${threadSelection(db)} FROM threads WHERE id=?`).get(id));
      if(!thread)throw Object.assign(Error('Session not found'),{status:404});
      if(thread.history_mode!=='paginated')throw Error('Unsupported history mode');
      const segments=await codexHistorySegments(this.codexHome,id,source=>withDatabase(join(this.codexHome,'state_5.sqlite'),db=>db.prepare('SELECT rollout_path FROM threads WHERE id=?').get(source)?.rollout_path));
      return withDatabase(join(this.codexHome,'thread_history_1.sqlite'),db=>{
        const rows=historyRows(db,id,boundedInteger(options.limit,200,1,200),before,segments,{search:query});
        const hasRevision=db.prepare('PRAGMA table_info(thread_items)').all().some(column=>column.name==='updated_at_ordinal');
        const omitted=hasRevision?'(i.updated_at_ordinal IS NULL OR i.updated_at_ordinal>=l.end_ordinal)':'1';
        const known=[...VISIBLE_TYPES,...HIDDEN_TYPES];
        let partial=!!db.prepare(`WITH lineage(thread_id,end_ordinal,depth) AS (VALUES ${segments.map(()=>'(?,?,?)').join(',')}) SELECT 1 FROM thread_items i JOIN lineage l ON i.thread_id=l.thread_id AND i.rollout_ordinal<l.end_ordinal WHERE (l.depth>0 AND ${omitted}) OR i.item_type NOT IN (${placeholders(known)}) LIMIT 1`).get(...segments.flatMap(s=>[s.id,s.end,s.depth]),...known);
        const hits=rows.flatMap(row=>{
          const {item,incomplete}=formatItem(row,join(this.codexHome,'thread_history_1.sqlite'));
          const full=typeof row.search_snippet==='string'?row.search_snippet:null;
          const snippet=full??historySearchSnippet(searchableItemText(item),query);
          if(incomplete&&!full&&item.readWarning!=='truncated')partial=true;
          return snippet?[{itemId:item.id,...(item.turnId?{turnId:item.turnId}:{}),role:item.kind==='agentMessage'?'assistant' as const:item.role,kind:item.kind,timestamp:item.timestamp,snippet,before:options.before??null}]:[];
        });
        return {threadId:id,hits,nextCursor:rows[0]?.has_more?historyCursor(id,rows[0]):null,scanned:rows.length,partial};
      });
    }catch(error){if([400,404].includes((error as {status?:number}).status??0))throw error;throw Object.assign(Error('原生会话历史暂不可搜索。'),{status:503});}
  }

  /** Question state has a separate bounded history window: execution activity and
   * ordinary chat must not evict an unanswered native question from its controls. */
  async readInteractionHistory(id: string): Promise<SessionDetail> {
    const detail = await this.read(id, 1, {metadataOnly:true});
    const limit = 1000;
    try {
      const history = withDatabase(join(this.codexHome, 'thread_history_1.sqlite'), (db) => {
        const turn = db.prepare(`SELECT turn_id, status FROM thread_turns WHERE thread_id = ?
          ORDER BY rollout_ordinal DESC, turn_id DESC LIMIT 1`).get(id);
        const status = turn?.status;
        const latestTurn: SessionDetail['latestTurn'] = turn ? {
          id: string(turn.turn_id),
          status: status === 'inProgress' || status === 'completed' || status === 'interrupted' || status === 'failed' ? status : 'unknown',
        } : null;
        const relevant = `CASE
          WHEN i.item_type = 'agentMessage' THEN CASE WHEN json_valid(i.item_json) THEN
            json_extract(i.item_json, '$.delivery') = 'async'
            AND json_type(i.item_json, '$.questions') = 'array'
            AND json_array_length(i.item_json, '$.questions') > 0
            ELSE 0 END
          WHEN i.item_type = 'userMessage'
            AND instr(i.item_json, '<send_user_message_question_reply>') > 0
            AND instr(i.item_json, '</send_user_message_question_reply>') > 0
          THEN CASE WHEN json_valid(i.item_json) THEN EXISTS (
            SELECT 1 FROM json_each(i.item_json, '$.content') AS part
            WHERE CASE WHEN part.type = 'object' THEN
              json_extract(part.value, '$.type') = 'text'
              AND instr(json_extract(part.value, '$.text'), '<send_user_message_question_reply>') > 0
              AND instr(json_extract(part.value, '$.text'), '</send_user_message_question_reply>') > 0
            ELSE 0 END
          ) ELSE 0 END ELSE 0 END`;
        const cursor=questionCursor(db,id),previous=this.questionKeys.get(id);
        this.questionKeys.delete(id);
        // A rewind, replacement at the same position, or missing checkpoint
        // invalidates the index. A late edit to an old item advances its update
        // ordinal, so it participates in the same range as appended items.
        const reuse=cursor&&previous&&cursor.projection===previous.projection&&(
          (cursor.next===previous.next&&cursor.offset===previous.offset&&cursor.revision===previous.revision)
          ||(cursor.next>previous.next&&cursor.offset>previous.offset)
        );
        const fields='i.thread_id,i.turn_id,i.item_id,i.rollout_ordinal';
        const matches=reuse?`
          SELECT ${fields} FROM thread_items i INDEXED BY idx_thread_items_updated_page
          WHERE i.thread_id=? AND i.updated_at_ordinal>=? AND ${relevant}
          UNION ALL
          SELECT ${fields} FROM json_each(?) k CROSS JOIN thread_items i
          WHERE i.thread_id=? AND i.turn_id=json_extract(k.value,'$[0]') AND i.item_id=json_extract(k.value,'$[1]')
            AND i.updated_at_ordinal<? AND ${relevant}`
          :`SELECT ${fields} FROM thread_items i WHERE i.thread_id=? AND ${relevant}`;
        const args=reuse?[id,previous.next,previous.keys,id,previous.next]:[id];
        const rows = db.prepare(`WITH matched AS MATERIALIZED (${matches}
        ), selected AS MATERIALIZED (
          SELECT m.*,COALESCE(t.rollout_ordinal,m.rollout_ordinal) AS turn_ordinal FROM matched m
          LEFT JOIN thread_turns t ON t.thread_id=m.thread_id AND t.turn_id=m.turn_id
          ORDER BY turn_ordinal DESC,m.rollout_ordinal DESC,m.item_id DESC LIMIT ?
        ) SELECT ${itemSelection(db)},(SELECT COUNT(*) FROM matched) AS matching_count FROM selected s
          JOIN thread_items i ON i.thread_id=s.thread_id AND i.turn_id=s.turn_id AND i.item_id=s.item_id
          LEFT JOIN thread_turns t ON t.thread_id = i.thread_id AND t.turn_id = i.turn_id
          ORDER BY s.turn_ordinal DESC,s.rollout_ordinal DESC,s.item_id DESC`)
          .all(...args, limit).reverse();
        const totalItems=Number(rows[0]?.matching_count??0);
        if(cursor&&totalItems===rows.length){
          const keys=JSON.stringify(rows.map(row=>[row.turn_id,row.item_id]));
          if(keys.length<=65536){
            if(this.questionKeys.size>=128)this.questionKeys.delete(this.questionKeys.keys().next().value!);
            this.questionKeys.set(id,{...cursor,keys});
          }
        }
        const parsed = rows.map((row) => formatItem(row, join(this.codexHome, 'thread_history_1.sqlite')));
        const partial = totalItems > parsed.length || parsed.some((entry) => entry.incomplete);
        return { items: parsed.map(({ item }) => item), latestTurn, totalItems, coverage: partial ? 'partial' as const : 'complete' as const,
          coverageNote: `已读取 ${parsed.length} / ${totalItems} 条原生问题及回答记录；仅保留最近 ${limit} 条相关记录，执行过程和普通消息不占用此范围。${parsed.some((entry) => entry.incomplete) ? '部分记录无法完整读取。' : ''}` };
      });
      return { ...detail, ...history };
    } catch {
      return { ...detail, items: [], latestTurn: null, totalItems: null, coverage: 'unknown', coverageNote: '原生问题及回答记录暂不可读取。' };
    }
  }

  /** Read one exact native client receipt without transporting unrelated image history. */
  async readReceipt(threadId: string, clientId: string): Promise<{threadId:string;turnId:string;item:{type:string;clientId:string;content:unknown[]}}|null> {
    if (!threadId || !clientId) return null;
    try {
      return withDatabase(join(this.codexHome, 'thread_history_1.sqlite'), db => {
        // The cheap substring filter skips large unrelated image JSON before
        // decoding it. Exact JSON identity and thread scope still decide receipt.
        const matches = db.prepare(`SELECT turn_id,item_id,length(item_json) AS chars FROM thread_items
          WHERE thread_id=? AND item_type='userMessage' AND instr(item_json,?)>0
          AND CASE WHEN json_valid(item_json) THEN json_extract(item_json,'$.type')='userMessage'
            AND json_extract(item_json,'$.clientId')=? ELSE 0 END
          LIMIT 2`).all(threadId,clientId,clientId);
        // A duplicate identity or oversized/malformed record is not proof.
        if (matches.length !== 1 || typeof matches[0].turn_id !== 'string' || typeof matches[0].item_id !== 'string'
          || typeof matches[0].chars !== 'number' || matches[0].chars > MAX_RECEIPT_JSON_CHARS) return null;
        const row = db.prepare(`SELECT item_json FROM thread_items
          WHERE thread_id=? AND turn_id=? AND item_id=?`).get(threadId,matches[0].turn_id,matches[0].item_id);
        if (typeof row?.item_json !== 'string') return null;
        const item = object(JSON.parse(row.item_json));
        if (item.type !== 'userMessage' || item.clientId !== clientId || !Array.isArray(item.content)) return null;
        return {threadId,turnId:matches[0].turn_id,item:{type:'userMessage',clientId,content:item.content}};
      });
    } catch {
      // An unreadable/missing index leaves delivery unconfirmed; never replay.
      return null;
    }
  }

  /** Assignment results are original dialogue, independently of the bounded UI history page. */
  async readWorkerTurn(threadId:string,turnId:string|null):Promise<WorkerTurn>{
    await this.read(threadId,1,{metadataOnly:true});
    return withDatabase(join(this.codexHome,'thread_history_1.sqlite'),db=>{
      const turn=latestCodexTurns(db,[threadId]).get(threadId)??null;
      if(!turnId){
        if(turn?.status!=='completed')return {turn,replies:[],repliesReady:false};
        // Read the previous visible question and answer inside the existing local lookup.
        const selection=itemSelection(db);
        const prior=(kind:string)=>db.prepare(`SELECT ${selection} FROM thread_items i LEFT JOIN thread_turns t
          ON t.thread_id=i.thread_id AND t.turn_id=i.turn_id
          WHERE i.thread_id=? AND i.turn_id=? AND i.item_type=? AND CASE WHEN json_valid(i.item_json) THEN
           coalesce(json_extract(i.item_json,'$.moderation.moderated'),0)<>1 AND coalesce(json_extract(i.item_json,'$.moderation.display.mode'),'') NOT IN ('hide','block')
           AND coalesce(json_extract(i.item_json,'$.phase'),'') IN ('','final','final_answer') END
          ORDER BY i.rollout_ordinal DESC,i.item_id DESC LIMIT 1`).get(threadId,turn.id,kind);
        const items=[prior('userMessage'),prior('agentMessage')].flatMap(row=>row?[formatItem(row,join(this.codexHome,'thread_history_1.sqlite')).item]:[]);
        return {turn,replies:[],repliesReady:false,background:priorTurnBackground(items,turn.id)};
      }
      const rows=db.prepare(`SELECT item_id,json_extract(item_json,'$.text') AS text,
        json_extract(item_json,'$.phase') AS phase,json_extract(item_json,'$.delivery') AS delivery
        FROM thread_items WHERE thread_id=? AND turn_id=? AND item_type='agentMessage'
        AND CASE WHEN json_valid(item_json) THEN
          json_type(item_json,'$.text')='text'
          AND coalesce(json_extract(item_json,'$.type'),'agentMessage')='agentMessage'
          AND coalesce(json_extract(item_json,'$.phase'),'') IN ('','commentary','final','final_answer')
          AND coalesce(json_extract(item_json,'$.moderation.moderated'),0)<>1
          AND coalesce(json_extract(item_json,'$.moderation.display.mode'),'') NOT IN ('hide','block')
        END ORDER BY rollout_ordinal,item_id`).all(threadId,turnId);
      const replies:SessionReply[]=[];let hasAnswer=false;
      for(const row of rows){
        if(typeof row.item_id!=='string'||!row.item_id||typeof row.text!=='string'||!row.text.trim())continue;
        const phase=row.phase==='commentary'?'commentary':row.phase==='final'||row.phase==='final_answer'?'final':undefined;
        replies.push({id:row.item_id,text:row.text,...(phase?{phase}:{})});
        if(phase!=='commentary'&&row.delivery!=='async')hasAnswer=true;
      }
      // A terminal status and an earlier answer can both be present before the
      // native projection reaches the end of this turn.
      const columns=new Set(db.prepare('PRAGMA table_info(thread_turns)').all().map(row=>row.name));
      if(columns.has('rollout_end_ordinal')&&columns.has('final_agent_item_id')&&
        db.prepare("SELECT 1 FROM pragma_table_info('thread_history_projection_state') WHERE name='next_rollout_ordinal'").get()){
        const boundary=db.prepare(`SELECT 1 FROM thread_turns t JOIN thread_history_projection_state p ON p.thread_id=t.thread_id
          WHERE t.thread_id=? AND t.turn_id=? AND t.status='completed' AND p.next_rollout_ordinal>t.rollout_end_ordinal
          AND (t.final_agent_item_id IS NULL OR EXISTS (SELECT 1 FROM thread_items i WHERE i.thread_id=t.thread_id
            AND i.turn_id=t.turn_id AND i.item_id=t.final_agent_item_id AND i.item_type='agentMessage'))`).get(threadId,turnId);
        return {turn,replies,repliesReady:!!boundary};
      }
      const status=turn?.id===turnId?turn.status:db.prepare('SELECT status FROM thread_turns WHERE thread_id=? AND turn_id=?').get(threadId,turnId)?.status;
      return {turn,replies,repliesReady:status==='completed'&&hasAnswer};
    });
  }
  /** Delivery reconciliation needs a turn status, never message/image projection. */
  async readTurnStatus(threadId:string,turnId:string):Promise<{status:string;observedAt:string;latestTurn:SessionDetail['latestTurn']}>{
    const observedAt=new Date().toISOString();
    try{return withDatabase(join(this.codexHome,'thread_history_1.sqlite'),db=>({status:string(db.prepare('SELECT status FROM thread_turns WHERE thread_id=? AND turn_id=?').get(threadId,turnId)?.status,100)||'unknown',observedAt,latestTurn:latestCodexTurns(db,[threadId]).get(threadId)??null}));}
    catch{return {status:'unknown',observedAt,latestTurn:null};}
  }

  async readTurn(threadId: string, turnId: string): Promise<{ status: string; items: SessionItem[]; observedAt: string }> {
    const observedAt = new Date().toISOString();
    try {
      return withDatabase(join(this.codexHome, 'thread_history_1.sqlite'), (db) => {
        const turn = db.prepare('SELECT status FROM thread_turns WHERE thread_id = ? AND turn_id = ?').get(threadId, turnId);
        if (!turn) return { status: 'unknown', items: [], observedAt };
        const rows = db.prepare(`SELECT ${itemSelection(db)} FROM thread_items i
          LEFT JOIN thread_turns t ON t.thread_id = i.thread_id AND t.turn_id = i.turn_id
          WHERE i.thread_id = ? AND i.turn_id = ? AND i.item_type IN (${placeholders(VISIBLE_TYPES)})
          ORDER BY i.rollout_ordinal DESC, i.item_id DESC LIMIT 200`)
          .all(threadId, turnId, ...VISIBLE_TYPES).reverse();
        return { status: string(turn.status, 100) || 'unknown', items: rows.map((row) => formatItem(row, join(this.codexHome, 'thread_history_1.sqlite')).item), observedAt };
      });
    } catch {
      return { status: 'unknown', items: [], observedAt };
    }
  }

  private states(ids: string[]): Map<string, string> {
    if (!ids.length) return new Map();
    try {
      return withDatabase(join(this.codexHome, 'thread_history_1.sqlite'), (db) => {
        const rows = db.prepare(`SELECT thread_id, status FROM (
          SELECT thread_id, status, ROW_NUMBER() OVER (PARTITION BY thread_id ORDER BY rollout_ordinal DESC, turn_id DESC) AS rank
          FROM thread_turns WHERE thread_id IN (${placeholders(ids)})
        ) WHERE rank = 1`).all(...ids);
        return new Map(rows.map((row) => [string(row.thread_id), string(row.status, 100) || 'unknown']));
      });
    } catch { return new Map(); }
  }

  private history(id: string, limit: number, historyMode: unknown,segments:HistorySegment[],recent=false): Pick<SessionDetail, 'items' | 'latestTurn' | 'totalItems' | 'coverage' | 'coverageNote' | 'historyPage'> {
    try {
      return withDatabase(join(this.codexHome, 'thread_history_1.sqlite'), (db) => {
        const lineage=`WITH lineage(thread_id,end_ordinal,depth) AS (VALUES ${segments.map(()=>'(?,?,?)').join(',')})`;
        const bindings=segments.flatMap(segment=>[segment.id,segment.end,segment.depth]);
        const display=recent&&historyMode==='paginated';
        const indexed=display&&segments.length===1?indexedRecentRows(db,id,limit):undefined;
        const rows=indexed??historyRows(db,id,limit,undefined,segments);
        markLeadingSteer(db,rows[0],segments);
        const more=!!rows[0]?.has_more;
        const knownTypes=[...VISIBLE_TYPES,...HIDDEN_TYPES];
        let totalItems:number|null=null,unsupported=0;
        if(display){
          // Only a fully exhausted window can assert a total. Preserve unknown
          // type warnings on small histories without counting older pages.
          if(!more){
            totalItems=rows.length;
            unsupported=Number(!!db.prepare(`${lineage} SELECT 1 FROM thread_items i
              JOIN lineage l ON i.thread_id=l.thread_id AND i.rollout_ordinal<l.end_ordinal
              WHERE i.item_type NOT IN (${placeholders(knownTypes)}) LIMIT 1`).get(...bindings,...knownTypes));
          }
        }else{
          // Explicit archive/export reads still require exact coverage.
          const counts=db.prepare(`${lineage}
            SELECT COUNT(*) FILTER (WHERE i.item_type IN (${placeholders(VISIBLE_TYPES)})) AS visible,
                   COUNT(*) FILTER (WHERE i.item_type NOT IN (${placeholders(knownTypes)})) AS unsupported
              FROM thread_items i JOIN lineage l ON i.thread_id=l.thread_id AND i.rollout_ordinal<l.end_ordinal`)
            .get(...bindings,...VISIBLE_TYPES,...knownTypes);
          totalItems=Number(counts?.visible??0);
          unsupported=Number(counts?.unsupported??0);
        }
        const parsed=rows.map(row=>{
          const result=formatItem(row,join(this.codexHome,'thread_history_1.sqlite'));
          if(row.thread_id!==id)for(const source of result.item.imageSources??[])if(source.encoding==='codex-history-image')source.inheritedForThreadId=id;
          return result;
        });
        const partial = totalItems===null || totalItems > parsed.length || parsed.some((item) => item.incomplete) || unsupported>0 || historyMode !== 'paginated';
        return {
          ...(historyMode==='paginated'?{historyPage:{before:rows[0]?.has_more?historyCursor(id,rows[0]):null,hasMore:!!rows[0]?.has_more}}:{}),
          items: parsed.map(({ item }) => item), latestTurn: latestCodexTurns(db,[id]).get(id) ?? null,
          totalItems, coverage: partial ? 'partial' : 'complete',
          coverageNote: `已读取本地持久化记录中 ${parsed.length}${totalItems===null?'':' / '+totalItems} 条可显示项目${totalItems===null?'（可向上加载更早历史）':totalItems > parsed.length ? '（仅最近部分，可请求最多 200 条）' : ''}。工具为摘要；内部推理及基础指令不展示。${parsed.some((item) => item.incomplete) ? '部分内容损坏、截断或包含未展开附件。' : ''}${unsupported ? (display?'另有未知类型未显示。':`另有 ${unsupported} 条未知类型未显示。`) : ''}${historyMode !== 'paginated' ? '此会话不是已验证的分页历史格式，覆盖范围可能不完整。' : ''}此范围不代表运行时的实时状态。`,
        };
      });
    } catch {
      return { items: [], latestTurn: null, totalItems: null, coverage: 'unknown', coverageNote: '本地历史数据库缺失、不可读取或格式不支持；会话索引仍可查看。' };
    }
  }
}
