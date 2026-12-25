import {agentMessage,zcodeTurnSettingsSchema} from '../../shared/agent-connection.js';
import {sessionAgents} from '../../shared/agent-workspace.js';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, resolve } from 'node:path';
import type { SessionDetail, SessionImageSource, SessionItem, SessionPage, SessionSummary } from '../../shared/types.js';

type Row = Record<string, unknown>;
type ListOptions = { limit?: number; offset?: number; search?: string; archived?: boolean };
const MAX_JSON_CHARS = 131072;
const MAX_TEXT_CHARS = 32768;

function text(value: unknown, limit = 1024): string {
  return typeof value === 'string' ? value.slice(0, limit) : '';
}

function object(value: unknown): Row {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Row : {};
}

function date(value: unknown): string | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : null;
}

function bounded(value: number | undefined, fallback: number, max: number, min = 1): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(min, Math.min(max, Math.floor(value))) : fallback;
}

function readDatabase<T>(path: string, read: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec('PRAGMA query_only=ON');
    db.exec('BEGIN');
    return read(db);
  } finally { db.close(); }
}

function workspaceHash(row: Row): string {
  const key = typeof row.workspace_key === 'string' ? row.workspace_key : '';
  return createHash('sha256').update(key).digest('hex').slice(0, 16);
}

const desktopTypes=['interactive','fork','workflow_parent'];

function canonicalDirectory(cwd:string){
  try{return isAbsolute(cwd)&&realpathSync(cwd)===cwd&&lstatSync(cwd).isDirectory();}catch{return false;}
}

function summary(row: Row): SessionSummary {
  const sourceId = typeof row.task_id === 'string' ? row.task_id : '';
  return {
    id: `${sourceId}::${workspaceHash(row)}`, sourceId, provider: 'zcode', title: text(row.title, 500).trim() || '未命名会话',
    cwd: text(row.workspace_path, 2048), model: text(row.model, 200) || null,
    updatedAt: date(row.updated_at) ?? '', archived: row.archived === 1,
    state: text(row.task_status, 100) || 'unknown', stateSource: 'persisted',
    capabilities: {
      read: true, send: false, interrupt: false,
      reason: '本地记录可读取；继续原会话需连接 ZCode 官方远程控制页面。',
    },
  };
}

const imageExtensions: Record<string, string> = {
  'image/png': '.png', 'image/jpeg': '.jpg', 'image/jpg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp',
};

function ordinaryFile(path: string): boolean {
  try { return lstatSync(path).isFile() && realpathSync(path) === path; } catch { return false; }
}

function ownedImageDirectory(root: string, kind: 'artifacts' | 'image-cache', session: string): string | undefined {
  try {
    let directory = realpathSync(root);
    for (const component of ['cli', kind, session]) {
      directory = join(directory, component);
      // lstat rejects symlinked cache/artifact directories, including the session.
      if (!lstatSync(directory).isDirectory()) return;
    }
    return directory;
  } catch { return; }
}

/** Resolve only native file-part locators; never infer attachments from prose. */
function imageSource(body: Row, row: Row, root: string): SessionImageSource | undefined {
  const mime = text(body.mime, 80);
  const extension = Object.hasOwn(imageExtensions, mime) ? imageExtensions[mime] : undefined;
  if (!extension || (row.role !== 'user' && row.role !== 'assistant')) return;
  const metadata = object(body.metadata);
  const source = object(body.source);
  const url = typeof body.url === 'string' && body.url.length <= 4096 ? body.url : '';
  const id = text(row.id);
  const name = basename(text(body.filename, 500)) || `图片${extension}`;

  if (metadata.storageKind === 'local_ref' && source.type === 'file' && source.path === url
    && isAbsolute(url) && !url.includes('\0') && ordinaryFile(url)) {
    return { id, name: basename(text(body.filename, 500)) || basename(url), path: url };
  }
  if (metadata.storageKind !== 'artifact' || metadata.recoverability !== 'provider_ready'
    || metadata.artifactUri !== url || !url.startsWith('zcode-artifact://')) return;
  let session: string;
  let artifactId: string;
  try {
    const parsed = new URL(url);
    session = decodeURIComponent(parsed.hostname);
    artifactId = decodeURIComponent(parsed.pathname.slice(1));
    if (parsed.protocol !== 'zcode-artifact:' || parsed.username || parsed.password || parsed.port || parsed.search || parsed.hash
      || session !== row.session_id || !/^tool-result-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(artifactId)
      || url !== `zcode-artifact://${encodeURIComponent(session)}/${encodeURIComponent(artifactId)}`) return;
  } catch { return; }

  // Matches the installed native NodeToolArtifactStore cache layout. Read existing
  // files only: the adapter never materializes or modifies ZCode's cache/artifacts.
  const safeSession = session.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120) || 'unknown';
  if (safeSession === '.' || safeSession === '..') return;
  const cache = ownedImageDirectory(root, 'image-cache', safeSession);
  if (cache) {
    const path = join(cache, `image-${createHash('sha256').update(url).digest('hex').slice(0, 32)}${extension}`);
    if (ordinaryFile(path)) return { id, name, path };
  }
  const directory = ownedImageDirectory(root, 'artifacts', safeSession);
  if (!directory) return;
  try {
    const matches = readdirSync(directory).filter(entry => entry.endsWith(`-${artifactId}.txt`));
    if (matches.length !== 1) return;
    const path = join(directory, matches[0]);
    if (ordinaryFile(path)) return { id, name, path, encoding: 'image-data-url' };
  } catch { return; }
}

function formatPart(row: Row, root: string): { item: SessionItem; incomplete: boolean } {
  const role = row.role === 'user' ? 'user' : row.role === 'assistant' ? 'assistant' : 'system';
  const item: SessionItem = { id: text(row.id), role, kind: text(row.kind, 100), text: '', timestamp: date(row.time_created) };
  let body: Row;
  try {
    const decoded: unknown = JSON.parse(text(row.part_json, MAX_JSON_CHARS));
    if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded) || !row.role) throw new Error('Unsupported part');
    body = object(decoded);
  } catch {
    return { item: { ...item, role: 'system', text: '此条记录损坏或超过读取长度，正文未显示。', readWarning: 'unreadable' }, incomplete: true };
  }
  let incomplete = false;
  if (body.type === 'text' && (role === 'user' || role === 'assistant')) {
    if (typeof body.text === 'string') {
      item.text = body.text;
      // Parts keep their render identity. The completion marker belongs to
      // the containing assistant message, even when it has several text parts.
      if (role === 'assistant' && validMessageId(row.message_id)) item.turnId = row.message_id;
    }
    else { item.text = '此条消息格式无法读取。'; item.readWarning = 'unreadable'; incomplete = true; }
  } else if (body.type === 'tool') {
    const state = object(body.state);
    item.role = 'tool';
    // Tool input/output may contain credentials and instructions. Show metadata only.
    item.text = ['工具调用', text(body.tool, 100), text(state.status, 60)].filter(Boolean).join(' · ');
    // ZCode's native tool states differ from Codex; pending is not running or complete.
    if (state.status === 'running') item.activityStatus = 'inProgress';
    else if (state.status === 'completed') item.activityStatus = 'completed';
    else if (state.status === 'error') item.activityStatus = 'failed';
  } else if (body.type === 'timeline') {
    item.role = 'system';
    item.text = ['会话状态变化', text(body.timelineType, 100), text(body.status, 60)].filter(Boolean).join(' · ');
  } else if (body.type === 'file') {
    const image = imageSource(body, row, root);
    if (image) item.imageSources = [image];
    else {
      item.text = '[附件未展开]';
      item.readWarning = 'attachment';
      item.hasUnshownAttachments = true;
      incomplete = true;
    }
  } else {
    item.role = 'system';
    item.text = '此条记录格式尚不支持，正文未显示。';
    item.readWarning = 'unreadable';
    incomplete = true;
  }
  if (item.text.length > MAX_TEXT_CHARS) {
    item.text = item.text.slice(0, MAX_TEXT_CHARS) + '\n[正文超过读取长度，已截断]';
    item.readWarning = 'truncated';
    incomplete = true;
  }
  return { item, incomplete };
}

// Restrict reads to the two documented-by-local-inspection history files. No
// configuration, login state, cookies, tool output or model I/O logs are read.
const HISTORY_SOURCE = `WITH candidates AS (
  SELECT p.id, p.session_id, p.sequence AS part_sequence, p.time_created, m.sequence AS message_sequence,
    m.time_created AS message_time, m.id AS message_id,
    CASE WHEN json_valid(m.data) THEN json_extract(m.data, '$.role') END AS role,
    CASE WHEN json_valid(m.data) THEN json_extract(m.data, '$.anchor.sourceCommandId') END AS command_id,
    CASE WHEN json_valid(m.data) THEN json_extract(m.data, '$.semantics.uiVisibility') END AS visibility,
    CASE WHEN json_valid(p.data) THEN json_extract(p.data, '$.type') END AS kind,
    CASE WHEN json_valid(p.data) THEN json_extract(p.data, '$.synthetic') END AS synthetic,
    substr(p.data, 1, ${MAX_JSON_CHARS}) AS part_json
  FROM part p JOIN message m ON m.id=p.message_id AND m.session_id=p.session_id
  WHERE p.session_id=?
), visible AS (
  SELECT * FROM candidates WHERE COALESCE(visibility, 'visible')='visible'
    AND COALESCE(kind, '') NOT IN ('reasoning', 'step-start', 'step-finish')
    AND NOT (COALESCE(kind, '')='text' AND COALESCE(synthetic, 0)=1)
)`;

type History = Pick<SessionDetail, 'items' | 'totalItems' | 'coverage' | 'coverageNote' | 'latestTurn' | 'desktopIndex' | 'zcodeModel'>;

// A tool preamble can be the last visible text long before the turn finishes.
// Check the raw tail, its parent and the final step in this same transaction,
// independent of the requested page size or the desktop index's update time.
function nativeTurn(db:DatabaseSync,id:string,activeInput?:string):History['latestTurn'] {
  try {
    const [prompt,prior]=db.prepare(`SELECT id,sequence,
      json_extract(data,'$.anchor.turnId') AS turn_id,
      json_extract(data,'$.anchor.sourceCommandId') AS command_id
      FROM message WHERE session_id=? AND json_extract(data,'$.role')='user'
        AND json_extract(data,'$.semantics.kind')='user_prompt'
        AND json_extract(data,'$.semantics.uiVisibility')='visible'
        AND COALESCE(json_extract(data,'$.synthetic'),0)=0
      ORDER BY sequence DESC LIMIT 2`).all(id);
    if(!prompt||!validStep(prompt)||prior?.sequence===prompt.sequence||
      typeof prompt.turn_id!=='string'||!prompt.turn_id)return;
    // Only a verified in-flight command can establish running state. A stored
    // user prompt by itself may also represent an interrupted or failed turn.
    if(activeInput!==undefined)return activeInput===prompt.command_id
      ?{id:prompt.id,status:'inProgress',ordinal:prompt.sequence}:undefined;
    const [tail,previous]=db.prepare(`SELECT id,sequence,time_created,
      json_extract(data,'$.time.completed') AS completed,
      json_extract(data,'$.parentID') AS parent_id,json_extract(data,'$.anchor.turnId') AS turn_id,
      json_extract(data,'$.role')='assistant' AND json_extract(data,'$.semantics.kind')='assistant_response'
        AND json_extract(data,'$.semantics.uiVisibility')='visible' AND json_extract(data,'$.finish')='stop'
        AND json_extract(data,'$.error') IS NULL AS terminal
      FROM message WHERE session_id=? ORDER BY sequence DESC LIMIT 2`).all(id);
    if(!tail||!validStep(tail)||previous?.sequence===tail.sequence||tail.sequence<=prompt.sequence||
      tail.terminal!==1||tail.parent_id!==prompt.id||tail.turn_id!==prompt.turn_id||
      typeof tail.completed!=='number'||!Number.isSafeInteger(tail.completed)||typeof tail.time_created!=='number'||
      tail.completed<tail.time_created)return;
    const completedAt=date(tail.completed);
    if(!completedAt)return;
    const parts=db.prepare(`SELECT sequence,json_extract(data,'$.type') AS kind,
      json_extract(data,'$.type')='step-finish' AND json_extract(data,'$.reason')='stop' AS stopped,
      json_extract(data,'$.type')='text' AND COALESCE(json_extract(data,'$.synthetic'),0)=0
        AND json_type(data,'$.text')='text' AND trim(json_extract(data,'$.text'))<>'' AS visible
      FROM part WHERE session_id=? AND message_id=? ORDER BY sequence DESC`).all(id,tail.id);
    if(parts[0]?.stopped!==1||!parts.some(part=>part.visible===1)||
      parts.some((part,i)=>i>0&&(part.sequence===parts[i-1].sequence||!['text','step-start','reasoning'].includes(String(part.kind)))))return;
    return {id:tail.id,status:'completed',ordinal:tail.sequence,completedAt};
  } catch { return; } // Unknown or malformed native metadata cannot establish a turn.
}

function validMessageId(id:unknown):id is string {
  return typeof id==='string'&&/^[a-zA-Z0-9_.:-]{1,200}$/.test(id);
}

function validStep(row:Row):row is Row & {id:string;sequence:number} {
  return validMessageId(row.id)&&
    typeof row.sequence==='number'&&Number.isSafeInteger(row.sequence)&&row.sequence>=0;
}

export class ZCodeAdapter {
  private readonly root: string;
  private readonly indexPath: string;
  private readonly historyPath: string;

  constructor({ zcodeHome = join(homedir(), '.zcode') }: { zcodeHome?: string } = {}) {
    const root = resolve(zcodeHome);
    this.root = root;
    this.indexPath = join(root, 'v2', 'tasks-index.sqlite');
    this.historyPath = join(root, 'cli', 'db', 'db.sqlite');
  }

  available(): boolean {
    try {
      return readDatabase(this.indexPath, (db) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='tasks'").get()));
    } catch { return false; }
  }

  async list(options: ListOptions = {}): Promise<SessionPage> {
    const limit = bounded(options.limit, 50, 200);
    const offset = bounded(options.offset, 0, Number.MAX_SAFE_INTEGER, 0);
    const observedAt = new Date().toISOString();
    try {
      const result = readDatabase(this.indexPath, (db) => {
        const clauses = ['COALESCE(deleted, 0)=0'];
        const params: (string | number)[] = [];
        if (typeof options.archived === 'boolean') { clauses.push('COALESCE(archived, 0)=?'); params.push(Number(options.archived)); }
        if (options.search?.trim()) {
          clauses.push("(COALESCE(title, '') LIKE ? ESCAPE '\\' OR COALESCE(workspace_path, '') LIKE ? ESCAPE '\\')");
          const search = '%' + options.search.trim().slice(0, 1000).replace(/[\\%_]/g, '\\$&') + '%';
          params.push(search, search);
        }
        const where = clauses.join(' AND ');
        const total = Number(db.prepare(`SELECT COUNT(*) AS count FROM tasks WHERE ${where}`).get(...params)?.count ?? 0);
        const rows = db.prepare(`SELECT task_id, workspace_key, workspace_path, title, model, updated_at, archived, task_status
          FROM tasks WHERE ${where} ORDER BY updated_at DESC, task_id DESC, workspace_key DESC LIMIT ? OFFSET ?`).all(...params, limit, offset);
        return { total, items: rows.map(summary) };
      });
      return { ...result, offset, limit, observedAt,
        scope: `本机 ZCode 持久化索引；${options.archived === undefined ? '含已归档会话' : options.archived ? '仅已归档' : '仅未归档'}；已排除删除记录。总数对应当前筛选，状态为落盘快照。` };
    } catch {
      return { items: [], total: 0, offset, limit, observedAt, scope: '本机 ZCode 索引不可用，无法确定会话总数。' };
    }
  }

  async read(id: string, limit = 150): Promise<SessionDetail> {
    const selector = /^(.*)::([a-f0-9]{16})$/.exec(id);
    const sourceId = selector?.[1] ?? id;
    const matches = readDatabase(this.indexPath, (db) => db.prepare(`SELECT task_id, workspace_key, workspace_path, title, model,
      updated_at, archived, task_status FROM tasks WHERE task_id=? AND COALESCE(deleted, 0)=0`).all(sourceId))
      .filter((row) => !selector || workspaceHash(row) === selector[2]);
    // Legacy raw task IDs are accepted only when their workspace is unambiguous.
    if (matches.length > 1) throw new Error('Ambiguous session; choose a workspace-specific session');
    const row = matches[0];
    if (!row) throw new Error('Session not found');
    const history=this.history(String(row.task_id), bounded(limit, 150, 200));
    return {
      session: {...summary(row),...(history.latestTurn?{latestTurn:history.latestTurn}:{})}, ...history, observedAt: new Date().toISOString(),
      usage: { contextWindow: null, contextUsed: null, lastInputTokens: null, lastOutputTokens: null,
        cumulativeTokens: null, observedAt: null, source: 'ZCode 本地记录', note: '此接口未核验上下文与用量；未知值不以零替代。' },
    };
  }

  /** CLI history alone cannot prove that the desktop owns a conversation.
   * Both files are queried on the same read-only SQLite connection. */
  private desktopCatalog<T>(read:(db:DatabaseSync,query:string)=>T):T{
    for(const path of [this.indexPath,this.historyPath]){
      if(!lstatSync(path).isFile()||realpathSync(path)!==path)throw Error('Invalid ZCode store');
    }
    return readDatabase(this.historyPath,db=>{
      db.prepare('ATTACH DATABASE ? AS desktop').run(this.indexPath);
      const cliDeleted=db.prepare('PRAGMA desktop.table_info(tasks)').all().some(column=>column.name==='cli_deleted');
      const query=`SELECT s.id,s.directory,COALESCE(NULLIF(trim(t.title),''),s.title) AS title,
        t.workspace_key,t.updated_at,s.time_updated
        FROM desktop.tasks t JOIN main.session s ON s.id=t.task_id AND s.directory=t.workspace_path
        WHERE t.host_id='local' AND COALESCE(t.workspace_identity,'')='' AND t.archived=0 AND t.deleted=0
          ${cliDeleted?'AND COALESCE(t.cli_deleted,0)=0':''}
          AND s.parent_id IS NULL AND s.time_archived IS NULL AND s.time_deleted IS NULL
          AND s.task_type IN ('${desktopTypes.join("','")}')`;
      return read(db,query);
    });
  }
  desktopCatalogAvailable():boolean{
    try{return this.desktopCatalog((db,query)=>{db.prepare(query+' LIMIT 0').all();return true;});}
    catch{return false;}
  }
  private desktopSessions(cwd?:string){
    const paths=new Map<string,boolean>();
    return this.desktopCatalog((db,query)=>db.prepare(query+(cwd===undefined?'':' AND s.directory=?')+
      ' GROUP BY s.id HAVING COUNT(*)=1 ORDER BY MAX(t.updated_at,s.time_updated) DESC,s.id')
      .all(...(cwd===undefined?[]:[cwd])).flatMap(row=>{
        const path=row.directory;
        if(typeof row.id!=='string'||!sessionAgents.zcode.sourceId.test(row.id)||typeof path!=='string')return [];
        if(!paths.has(path))paths.set(path,canonicalDirectory(path));
        return paths.get(path)?[{id:row.id,title:text(row.title,200).trim()||'未命名会话',cwd:path}]:[];
      }));
  }
  // New local tasks appear in the CLI store first. The desktop mirrors
  // sessions-index when it next subscribes to this workspace. Only the
  // deterministic ID reserved by this room may bridge that short gap.
  nativeBinding(id:string,cwd:string,workspaceId?:string):'existing'|'new'|'blocked'{
    if(!sessionAgents.zcode.sourceId.test(id)||!canonicalDirectory(cwd))return 'blocked';
    try{
      return this.desktopCatalog((db,query)=>this.binding(db,query,id,cwd,workspaceId));
    }catch{return 'blocked';}
  }
  private binding(db:DatabaseSync,query:string,id:string,cwd:string,workspaceId?:string){
    const indexed=db.prepare('SELECT 1 FROM desktop.tasks WHERE task_id=? LIMIT 1').get(id);
    if(indexed){
      const rows=db.prepare(query+' AND s.id=? AND s.directory=? LIMIT 2').all(id,cwd);
      return rows.length===1?'existing':'blocked';
    }
    if(!workspaceId||id!=='sess_'+workspaceId)return 'blocked';
    const row=db.prepare('SELECT directory,parent_id,time_archived,time_deleted,task_type FROM session WHERE id=?').get(id);
    if(!row)return 'new';
    return row.directory===cwd&&row.parent_id==null&&row.time_archived==null&&row.time_deleted==null&&
      row.task_type==='interactive'?'existing':'blocked';
  }
  // ZCode 4.2 stores the last model independently from message history.
  // Read only public selection fields, never raw provider or tool settings.
  private selectedModel(db:DatabaseSync,id:string):SessionDetail['zcodeModel']{
    try{
      const row=db.prepare(`SELECT json_extract(data,'$.modelSelection.providerId') AS provider,
        json_extract(data,'$.modelSelection.modelId') AS model,
        json_extract(data,'$.modelSelection.options.reasoningLevel') AS effort
        FROM main.session_entry WHERE session_id=? AND type='runtime/model_selection'
        ORDER BY time_updated DESC,time_created DESC,id DESC LIMIT 1`).get(id);
      if(!row||typeof row.provider!=='string'||!row.provider||row.provider.includes('/')||
        typeof row.model!=='string'||!row.model)return;
      const model=row.provider+'/'+row.model;
      const parsed=zcodeTurnSettingsSchema.safeParse({model,reasoningLevel:row.effort??undefined});
      if(parsed.success&&parsed.data.model===model)return {model,...(parsed.data.reasoningLevel?{reasoningLevel:parsed.data.reasoningLevel}:{})};
    }catch{/* Older desktop catalogs may not have session_entry. */}
  }
  // Read the actual messages and validate their desktop identity in the same
  // read-only transaction, including any archive or host changes since linking.
  nativeHistory(id:string,cwd:string,limit:number,workspaceId?:string,activeInput?:string):History|undefined{
    if(!sessionAgents.zcode.sourceId.test(id)||!canonicalDirectory(cwd))return;
    try{
      return this.desktopCatalog((db,query)=>{
        const binding=this.binding(db,query,id,cwd,workspaceId);
        if(binding==='new')return {items:[],coverage:'visible' as const,totalItems:0,coverageNote:''};
        if(binding==='existing'){
          // A newly saved CLI session can precede the desktop's workspace
          // subscription. Never report it as indexed on CLI evidence alone.
          const desktopIndex:SessionDetail['desktopIndex']=db.prepare(
            'SELECT 1 FROM desktop.tasks WHERE task_id=? AND workspace_path=? LIMIT 1'
          ).get(id,cwd)?'indexed':'pending';
          const zcodeModel=this.selectedModel(db,id);
          return {...this.readHistory(db,id,limit,!!workspaceId,activeInput),desktopIndex,...(zcodeModel?{zcodeModel}:{})};
        }
      });
    }catch{return;}
  }
  // Verify the first submitted input after a lost acknowledgement. Never
  // recover from a session name, a modification time or an old user turn.
  hasInput(id:string,cwd:string,inputId:string){
    if(!inputId||!canonicalDirectory(cwd))return undefined;
    try{
      return readDatabase(this.historyPath,db=>!!db.prepare(`SELECT 1 FROM message m JOIN session s ON s.id=m.session_id
        WHERE s.id=? AND s.directory=? AND s.parent_id IS NULL AND s.time_archived IS NULL AND s.time_deleted IS NULL
          AND json_valid(m.data) AND json_extract(m.data,'$.role')='user'
          AND json_extract(m.data,'$.anchor.sourceCommandId')=? LIMIT 1`).get(id,cwd,inputId));
    }catch{return undefined;} // Cannot rule out an already persisted input.
  }
  /** Poll only the selected session's metadata. A WAL or file timestamp would
   * invalidate every active session when another conversation is edited. */
  desktopSnapshot(id:string,cwd:string):string|null{
    if(!sessionAgents.zcode.sourceId.test(id)||!canonicalDirectory(cwd))return null;
    try{
      return this.desktopCatalog((db,query)=>{
        const rows=db.prepare(query+' AND s.id=? AND s.directory=? LIMIT 2').all(id,cwd);
        if(rows.length!==1)return null;
        const digest=createHash('sha256').update(JSON.stringify([rows[0],this.selectedModel(db,id)]));
        for(const table of ['message','part']){
          const columns=db.prepare('PRAGMA main.table_info('+table+')').all().map(row=>row.name);
          if(!columns.length)continue;
          const revisions=['time_updated','time_created','sequence'].filter(key=>columns.includes(key)).map(key=>'MAX('+key+')');
          // Streaming can append several fragments before timestamps advance.
          // SQLite reads the byte length from metadata, without returning bodies.
          if(columns.includes('data'))revisions.push('SUM(octet_length(data))');
          const revision=db.prepare('SELECT '+['COUNT(*)',...revisions].join(',')+' FROM main.'+table+' WHERE session_id=?').get(id);
          digest.update(JSON.stringify(revision));
        }
        return digest.digest('hex');
      });
    }catch{return null;}
  }
  hasDesktopHistory(){
    try{return this.desktopSessions().length>0;}catch{return false;}
  }
  /** Only directory metadata is needed for the import picker. */
  importSessions(){
    try{
      return this.desktopSessions();
    }catch(error){
      if((error as NodeJS.ErrnoException).code==='ENOENT')return [];
      throw Object.assign(Error('暂时无法读取 ZCode 会话。'),{status:503});
    }
  }
  /** Only top-level, live interactive sessions from this exact host directory. */
  localSessions(cwd:string){
    try{return this.desktopSessions(cwd).map(({id,title})=>({id,title}));}catch{return [];}
  }
  localState(id:string,cwd:string){
    return readDatabase(this.historyPath,db=>{
      const row=db.prepare('SELECT directory,parent_id,time_archived,time_deleted,task_type FROM session WHERE id=?').get(id);
      if(!row)return 'missing';
      if(row.directory!==cwd||row.parent_id!=null||row.time_archived!=null||row.time_deleted!=null||!desktopTypes.includes(String(row.task_type)))return 'blocked';
      return 'ready';
    });
  }
  history(id: string, limit: number): History {
    try {
      return readDatabase(this.historyPath, (db) => {
        if (!db.prepare('SELECT 1 FROM session WHERE id=?').get(id)) throw new Error('History missing');
        return this.readHistory(db,id,limit);
      });
    } catch {
      return { items: [], totalItems: null, coverage: 'unknown', coverageNote: 'ZCode 历史数据库缺失、不可读取或格式不支持；会话目录仍可查看。' };
    }
  }
  private readHistory(db:DatabaseSync,id:string,limit:number,bound=false,activeInput?:string):History{
    const totalItems = Number(db.prepare(`${HISTORY_SOURCE} SELECT COUNT(*) AS count FROM visible`).get(id)?.count ?? 0);
    const rows = db.prepare(`${HISTORY_SOURCE} SELECT * FROM visible ORDER BY message_sequence DESC,
      message_time DESC, message_id DESC, part_sequence DESC, time_created DESC, id DESC LIMIT ?`).all(id, limit).reverse();
    const parts = rows.map(row => {
      const part=formatPart(row,this.root);
      // Every visible part of a native user message shares its command ID.
      // The workspace must still match this candidate to its delivery journal.
      if(bound&&part.item.role==='user'&&typeof row.command_id==='string'&&
        row.command_id.length===36&&agentMessage.shape.requestId.safeParse(row.command_id).success)
        part.item.clientRequestId=row.command_id;
      return part;
    });
    const partial = totalItems > parts.length || parts.some((part) => part.incomplete);
    const latestTurn=nativeTurn(db,id,activeInput);
    return { items: parts.map((part) => part.item), totalItems, coverage: partial ? 'partial' : 'visible', ...(latestTurn?{latestTurn}:{}),
      coverageNote: `已读取本地记录中 ${parts.length} / ${totalItems} 条可显示项目${totalItems > parts.length ? '（仅最近部分，最多 200 条）' : ''}。内部推理、隐藏消息及合成提醒不显示，工具仅显示摘要。${parts.some((part) => part.incomplete) ? '部分内容损坏、截断、格式不支持或含未展开附件。' : ''}此范围为已落盘可见记录，不代表原应用的全部实时状态。` };
  }
}
