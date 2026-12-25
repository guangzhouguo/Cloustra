import {createHash,randomUUID} from 'node:crypto';
import {chmod,lstat,mkdir,open,readFile,rename,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {z} from 'zod';
import {prepareSyncedUserText} from '../shared/synced-user-content.js';
import type {WorkspaceStore} from './agent-workspace.js';
import type {AppWorkspaceSession} from '../shared/agent-workspace.js';
import type {SessionDetail,SessionHistoryPage,SessionItem} from '../shared/types.js';
import type {DialogueMessage,SessionDialogueSnapshot} from '../shared/session-dialogue.js';
import type {ManagedSessionDriver} from './app-workspace-service.js';

interface Options {
  workspace:WorkspaceStore;
  directory:string;
  read:(nativeId:string,limit?:number)=>Promise<SessionDetail>;
  readHistory:(nativeId:string,before:string,limit:number)=>Promise<SessionHistoryPage>;
}

const PAGE_SIZE=200;
const PAGES_PER_SYNC=32;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const identityError=()=>Object.assign(new Error('主会话历史来源身份不匹配。'),{status:409});
const messageSchema=z.object({
  id:z.string(),role:z.enum(['user','assistant']),text:z.string(),timestamp:z.string().nullable(),
  phase:z.enum(['commentary','final']).optional(),sourceItemId:z.string().optional(),turnId:z.string().optional(),
  revision:z.number().int().nonnegative().optional(),attachmentsUnread:z.boolean().optional(),
  contentUnavailable:z.enum(['unreadable','truncated']).optional(),
}).strict();
const snapshotSchema=z.object({sessionId:z.string().regex(uuid),messages:z.array(messageSchema),complete:z.boolean(),note:z.string(),revision:z.string(),observedAt:z.string()}).strict();
const rowSchema=z.object({key:z.string(),message:messageSchema.nullable(),revision:z.number().nullable(),observedAt:z.string()}).strict();
const scanSchema=z.object({head:z.string(),cursor:z.string().nullable(),visited:z.array(z.string()),rows:z.array(rowSchema),readable:z.boolean(),ended:z.boolean(),totalItems:z.number().int().nonnegative().nullable()}).strict();
const storedSchema=z.object({version:z.literal(1),nativeId:z.string().nullable(),provider:z.enum(['codex','zcode','antigravity','deepseek']),snapshot:snapshotSchema,scan:scanSchema.nullable(),lastComplete:snapshotSchema.nullable()}).strict();
type Row=z.infer<typeof rowSchema>;
type Scan=z.infer<typeof scanSchema>;
type Stored=z.infer<typeof storedSchema>;

/** Only adapter-projected text is admitted. Do not expand activityItems, inspect
 * sourceText, image locators, or copy arbitrary native fields into this stream. */
function project(item:SessionItem,provider:AppWorkspaceSession['agent']):DialogueMessage|null {
  const allowed=provider==='codex'||provider==='deepseek'
    ?item.role==='user'&&item.kind==='userMessage'||item.role==='assistant'&&item.kind==='agentMessage'
    :item.kind==='text'&&(item.role==='user'||item.role==='assistant');
  if(!allowed)return null;
  const prepared=item.role==='user'?prepareSyncedUserText(item.text,item.readWarning==='attachment'):null;
  const message:DialogueMessage={id:digest([item.turnId??'',item.id]),sourceItemId:item.id,
    role:item.role as 'user'|'assistant',text:prepared?.text??item.text,timestamp:typeof item.timestamp==='string'?item.timestamp:null};
  if(typeof item.turnId==='string')message.turnId=item.turnId;
  if(Number.isSafeInteger(item.revision)&&item.revision!>=0)message.revision=item.revision;
  if(item.role==='assistant'&&(item.assistantPhase==='commentary'||item.assistantPhase==='final'))message.phase=item.assistantPhase;
  if(prepared?.hasAttachments||item.hasUnshownAttachments||item.imageSources?.length||item.images?.length||item.readWarning==='attachment')message.attachmentsUnread=true;
  if(item.readWarning==='unreadable'||item.readWarning==='truncated')message.contentUnavailable=item.readWarning;
  return message;
}

function rows(items:SessionItem[],provider:AppWorkspaceSession['agent'],observedAt:string):Row[] {
  if(!Array.isArray(items))throw new Error('主会话历史格式不可读取。');
  const result:Row[]=[];
  for(const item of items){
    if(!item||typeof item.id!=='string'||!item.id||typeof item.text!=='string'||(item.turnId!==undefined&&typeof item.turnId!=='string'))throw new Error('主会话历史格式不可读取。');
    result.push({key:digest([item.turnId??'',item.id]),message:project(item,provider),
      revision:Number.isSafeInteger(item.revision)&&item.revision!>=0?item.revision!:null,observedAt});
  }
  return merge([],result);
}

function newest(a:Row,b:Row):Row {
  if(a.revision!==null&&b.revision!==null&&a.revision!==b.revision)return a.revision>b.revision?a:b;
  return a.observedAt>b.observedAt?a:b;
}

/** Pages arrive newest to oldest, while rows within each page are chronological.
 * Overlap belongs at the newer segment's position; revisions choose its value. */
function merge(older:Row[],newer:Row[]):Row[] {
  const values=new Map<string,Row>();
  for(const row of [...older,...newer])values.set(row.key,values.has(row.key)?newest(values.get(row.key)!,row):row);
  const newerKeys=new Set(newer.map(row=>row.key)),seen=new Set<string>();
  return [...older.filter(row=>!newerKeys.has(row.key)),...newer].flatMap(row=>{
    if(seen.has(row.key))return [];seen.add(row.key);return [values.get(row.key)!];
  });
}

function validBoundary(cursor:unknown,hasMore:unknown):boolean {
  return typeof hasMore==='boolean'&&(hasMore?typeof cursor==='string'&&cursor.length>0&&cursor.length<=8192:cursor===null);
}

function readable(detail:SessionDetail):boolean {
  if(detail.items.some(item=>item.readWarning==='unreadable'||item.readWarning==='truncated'))return false;
  if(detail.coverage==='complete')return true;
  // The Codex adapter uses partial for a bounded window. A terminal cursor AND
  // the native visible-row count are required before this can become complete.
  // Its legacy coverage note also carries unsupported-format warnings that are
  // not yet represented by a separate typed field; preserve those limitations.
  return detail.coverage==='partial'&&detail.historyPage?.hasMore===true
    &&detail.totalItems!==null&&detail.totalItems>detail.items.length
    &&!/(未知类型|损坏|截断|格式不支持|覆盖范围可能不完整)/u.test(detail.coverageNote);
}

function snapshot(sessionId:string,scan:Scan,observedAt:string,note:string):SessionDialogueSnapshot {
  const messages=scan.rows.flatMap(row=>row.message?[row.message]:[]);
  const complete=scan.ended&&scan.readable&&(scan.totalItems===null||scan.rows.length===scan.totalItems);
  const attachments=messages.some(message=>message.attachmentsUnread)?' 附件内容未读取。':'';
  const coverage=complete?'已同步适配器可读取的全部可见文本对话。':note;
  return {sessionId,messages,complete,note:coverage+attachments,revision:digest(messages),observedAt};
}

/** Host-owned, read-only projection of native main dialogue. This class has no
 * UW store or execution dependency, and checkpoints contain only safe rows. */
export class SessionDialogueSource {
  private managed?:ManagedSessionDriver;
  registerManaged(driver:ManagedSessionDriver){this.managed=driver;}
  private syncing=new Map<string,Promise<SessionDialogueSnapshot>>();
  constructor(private options:Options){}

  sync(sessionId:string):Promise<SessionDialogueSnapshot>{
    let record:AppWorkspaceSession;
    try{record=this.record(sessionId);}catch(error){return Promise.reject(error);}
    const pending=this.syncing.get(record.id);if(pending)return pending;
    const work=this.synchronize(record).finally(()=>{this.syncing.delete(record.id);});
    this.syncing.set(record.id,work);return work;
  }

  async read(sessionId:string):Promise<SessionDialogueSnapshot|null>{
    const record=this.record(sessionId),saved=await this.load(record);
    return saved?.snapshot??null;
  }

  private record(sessionId:string):AppWorkspaceSession {
    const record=this.options.workspace.getSession(sessionId);
    if(!record)throw Object.assign(new Error('App Session 不存在。'),{status:404});
    if(!uuid.test(record.id))throw identityError();
    return record;
  }

  private async load(record:AppWorkspaceSession):Promise<Stored|null>{
    const filename=join(this.options.directory,'sessions',record.id,'main.json');
    let value:unknown;
    try{
      const info=await lstat(filename);if(!info.isFile()||info.isSymbolicLink())throw new Error('Invalid file');
      value=JSON.parse(await readFile(filename,'utf8'));
    }catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return null;throw new Error('主机已保存的主会话记录不可读取。');}
    const parsed=storedSchema.safeParse(value);
    if(!parsed.success||parsed.data.snapshot.sessionId!==record.id||parsed.data.lastComplete&&parsed.data.lastComplete.sessionId!==record.id)throw identityError();
    // A future rebind must never attach the previous engine's stream to this one.
    if(parsed.data.nativeId!==record.nativeThreadId||parsed.data.provider!==record.agent)return null;
    return parsed.data;
  }

  private async save(record:AppWorkspaceSession,stored:Stored):Promise<void>{
    const current=this.record(record.id);
    if(current.id!==record.id||current.nativeThreadId!==record.nativeThreadId||current.agent!==record.agent)throw identityError();
    const folder=join(this.options.directory,'sessions',record.id);
    for(const path of [this.options.directory,join(this.options.directory,'sessions'),folder]){
      await mkdir(path,{recursive:true,mode:0o700});
      const info=await lstat(path);if(!info.isDirectory()||info.isSymbolicLink())throw new Error('主会话保存目录无效。');
      await chmod(path,0o700);
    }
    const temporary=join(folder,`.main-${randomUUID()}.tmp`);
    try{
      const handle=await open(temporary,'wx',0o600);
      try{await handle.writeFile(JSON.stringify(stored));await handle.sync();}finally{await handle.close();}
      await rename(temporary,join(folder,'main.json'));
    }finally{await rm(temporary,{force:true});}
  }

  private async unavailable(record:AppWorkspaceSession,saved:Stored|null,note:string):Promise<SessionDialogueSnapshot>{
    const previous=saved?.snapshot;
    const result:SessionDialogueSnapshot={sessionId:record.id,messages:previous?.messages??[],complete:false,
      note:note+(previous?' 显示主机已保存的记录，尚未核验当前完整性。':''),revision:previous?.revision??digest([]),observedAt:previous?.observedAt??new Date().toISOString()};
    await this.save(record,{version:1,nativeId:record.nativeThreadId,provider:record.agent,snapshot:result,scan:saved?.scan??null,lastComplete:saved?.lastComplete??null});
    return result;
  }

  private async synchronize(record:AppWorkspaceSession):Promise<SessionDialogueSnapshot>{
    const saved=await this.load(record);
    const managed=record.agent==='deepseek'?this.managed:undefined,sourceId=managed?record.id:record.nativeThreadId;
    if(!sourceId)return this.unavailable(record,saved,'主 Session 对话来源尚未连接。');
    let detail:SessionDetail;
    try{detail=await (managed?managed.read(sourceId,PAGE_SIZE):this.options.read(sourceId,PAGE_SIZE));}catch{return this.unavailable(record,saved,'主会话来源暂不可用。');}
    if(detail?.session?.id!==sourceId||detail.session.provider!==record.agent
      ||detail.workspace&&detail.workspace.sessionId!==record.id)throw identityError();
    if(detail.workspace?.source==='saved'||detail.coverage==='unknown'&&!detail.items.length)return this.unavailable(record,saved,'主会话来源暂不可用。');
    let headRows:Row[];
    try{headRows=rows(detail.items,record.agent,detail.observedAt);}catch{return this.unavailable(record,saved,'主会话来源格式暂不可读取。');}
    const boundary=detail.historyPage;
    const valid=boundary===undefined||validBoundary(boundary.before,boundary.hasMore);
    const head=digest([headRows.map(({key,message,revision})=>({key,message,revision})),boundary??null,detail.coverage,detail.coverageNote,detail.totalItems]);
    // Completed cycles are deliberately rescanned. Historical pages can change
    // or disappear, and native IDs/revisions are not an immutability guarantee.
    const scan:Scan=saved?.scan?.head===head&&!saved.scan.ended?saved.scan:{
      head,cursor:valid&&boundary?.hasMore?boundary.before:null,visited:[],rows:headRows,
      readable:readable(detail)&&valid,ended:valid&&(!boundary||!boundary.hasMore),totalItems:detail.totalItems,
    };
    let lastComplete=saved?.lastComplete??null;
    const persist=async(note:string)=>{
      const scanned=snapshot(record.id,scan,detail.observedAt,note);
      if(scanned.complete)lastComplete=scanned;
      // A rescan is checkpointed separately. Publishing its newer-only prefix
      // would delete previously read rows and reset paginated readers on every
      // scan cycle. Keep the last coherent view until this scan reaches its end.
      const result=!scan.ended&&lastComplete?{...lastComplete,complete:false,
        note:`${note} 暂时显示上次完整可见对话；刷新完成后更新。`}:scanned;
      await this.save(record,{version:1,nativeId:record.nativeThreadId,provider:record.agent,snapshot:result,scan,lastComplete});
      return result;
    };
    await persist(valid?'主会话历史同步进行中，当前仅有部分记录。':'主会话历史分页边界缺失，当前仅有部分记录。');
    for(let count=0;scan.cursor&&count<PAGES_PER_SYNC;count++){
      const before=scan.cursor;
      let page:SessionHistoryPage;
      try{page=await (managed?managed.history(sourceId,before,PAGE_SIZE):this.options.readHistory(sourceId,before,PAGE_SIZE));}catch{return persist('更早的主会话来源暂不可用，当前仅有部分记录；下次同步将继续。');}
      if(page?.threadId!==sourceId)throw identityError();
      if(!validBoundary(page.nextCursor,page.hasMore)||page.nextCursor===before||page.nextCursor!==null&&scan.visited.includes(page.nextCursor))return persist('主会话历史分页未前进，当前仅有部分记录。');
      let pageRows:Row[];
      try{pageRows=rows(page.items,record.agent,page.observedAt);}catch{return persist('更早的主会话记录格式不可读取，当前仅有部分记录。');}
      if(page.hasMore&&!pageRows.length)return persist('主会话历史分页未前进，当前仅有部分记录。');
      scan.rows=merge(pageRows,scan.rows);
      scan.readable&&=!page.items.some(item=>item.readWarning==='unreadable'||item.readWarning==='truncated');
      scan.visited.push(before);scan.cursor=page.nextCursor;scan.ended=!page.hasMore;
      await persist('主会话历史同步进行中，当前仅有部分记录。');
    }
    return persist(scan.cursor?'主会话历史同步进行中，当前仅有部分记录；下次同步将继续。':'已读取来源可提供的记录，但来源覆盖范围或内容不完整。');
  }
}
