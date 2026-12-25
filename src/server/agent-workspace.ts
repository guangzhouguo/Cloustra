import {isAntigravityModel,zcodeTurnSettingsSchema,type ZCodeTurnSettings} from '../shared/agent-connection.js';
import {isCodexLinkSummary} from './codex-room-link.js';
import {uuidParams} from '../shared/remote/contracts.js';
import {sessionReadsWriteSchema,type SessionRead} from '../shared/session-reads.js';
import {COLLABORATION_BUILDING_ID,COLLABORATION_BUILDING_POSITION} from '../shared/collaboration.js';
import {isLegacyTownBuilding,isPostalTownBuilding} from '../shared/town-layout-compat.js';
import {isBuiltinBuilding,resolveTownBuildings,type TownBuildingId} from '../shared/town-buildings.js';
import {FUEL_BUILDING_ID} from '../shared/fuel.js';
import {roomLayoutWriteSchema,ensureRoomPositions,syncRoomAnchors,type RoomAnchors,type RoomLayout,type RoomLayoutSnapshot} from '../shared/town-room-layout.js';
import {townLayoutWriteSchema,materializeTownLayout,emptyTownLayout,type TownLayoutSnapshot} from '../shared/town-layout.js';
import {createHash,randomUUID} from 'node:crypto';
import {chmodSync,mkdirSync} from 'node:fs';
import {dirname} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {WorkspaceCapturePort,type WorkspaceCaptureCommand} from './workspace-capture-port.js';
import type {SessionDetail,SessionHistoryPage,SessionItem,SessionSummary} from '../shared/types.js';
import type {CodexSidebar} from '../shared/codex-sidebar.js';
import type {SessionCreationSettings} from '../shared/codex-settings.js';
import {sidebarProjectSource} from './workspace-imports.js';
import type {AgentSessionSettings,AgentSessionSettingsUpdate,StoredWorkspaceProject,StoredWorkspaceSession,AppWorkspaceSession,AppWorkspaceDirectory} from '../shared/agent-workspace.js';

import {isManagedSessionAgent,sessionAgents,importAgents,type ManagedSessionAgent,agentSettingsUpdateSchema,workspaceProjectOrderSchema,UNGROUPED_PROJECT_ID,type WorkspaceProjectState,type WorkspaceProjectOrder} from '../shared/agent-workspace.js';
export {agentSettingsUpdateSchema} from '../shared/agent-workspace.js';
const conflict=(message='会话设置已变化，请刷新后重试。')=>Object.assign(new Error(message),{status:409});
type ProjectRow={collaboration?:number;id:string;name:string;roots:string;nativeProjectId:string|null};
type SessionRow=StoredWorkspaceSession&{agent:AgentSessionSettings['agent'];collaboration:AgentSessionSettings['collaboration'];revision:number;archived:number;workspaceArchived:number;updatedAt:string;summary:string|null;desktopLinked?:number;antigravityTitle?:string|null;linkedProjectIds?:string};
const project=(row:ProjectRow):StoredWorkspaceProject=>({id:row.id,name:row.name,nativeProjectId:row.nativeProjectId,roots:JSON.parse(row.roots) as string[],...(row.collaboration?{collaboration:true}:{})});
export function archivedSummary(summary:SessionSummary):SessionSummary {
  return {...summary,archived:true,capabilities:{...summary.capabilities,send:false,interrupt:false}};
}
function sessionFromRow(row:SessionRow):AppWorkspaceSession {
  const summary:SessionSummary|null=row.summary?JSON.parse(row.summary):null;
  return {...(row.executionDriver?{executionDriver:row.executionDriver}:{}),id:row.id,projectId:row.projectId,title:row.title,cwd:row.cwd,
    nativeThreadId:row.nativeThreadId,agent:row.agent,collaboration:row.collaboration,archived:!!row.archived,updatedAt:row.updatedAt,
    ...(row.nativeThreadId&&row.archived&&(!row.workspaceArchived||summary?.archived)?{sourceArchived:true}:{}),
    ...(row.desktopLinked?{desktopLinked:true}:{}),
    ...(row.desktopLinked&&row.agent==='antigravity'&&row.antigravityTitle?{antigravityTitle:row.antigravityTitle}:{}),
    ...(row.linkedProjectIds&&row.linkedProjectIds!=='[]'?{linkedProjectIds:JSON.parse(row.linkedProjectIds) as string[]}:{}),
    summary:summary&&row.archived?archivedSummary(summary):summary};
}
const projectOrderRevision=(ids:string[])=>createHash('sha256').update(JSON.stringify(ids)).digest('hex');
// Keep immutable creation receipts intact. NULL means no desktop attempt yet,
// '' reserves the first prompt until the desktop acknowledges its real id.
// Preserve the existing SQLite columns and immutable ZCode receipts. New
// bindings use the provider's own key, never an ID from another provider.
const desktopSource="COALESCE(NULLIF(zcodeDesktopId,''),json_extract(input,'$.'||agent||'.sessionId'))";
const desktopId="COALESCE("+desktopSource+",json_extract(zcodeReservation,'$.candidate.id'),CASE WHEN agent='zcode' THEN 'sess_'||id ELSE id END)";
const sessionColumns="*,CASE WHEN published=1 AND archived=0 AND nativeThreadId IS NULL THEN "+desktopSource+" IS NOT NULL END AS desktopLinked"+`
  ,CASE WHEN archived=0 AND ((agent IN ('zcode','antigravity') AND published=1 AND nativeThreadId IS NULL)
    OR (agent='codex' AND nativeThreadId IS NOT NULL AND executionDriver IS NULL)) THEN
    (SELECT json_group_array(DISTINCT l.projectId) FROM desktop_session_links l
      JOIN projects p ON p.id=l.projectId WHERE l.sessionId=sessions.id AND l.projectId<>sessions.projectId
      AND p.collaboration=0 AND NOT EXISTS(SELECT 1 FROM removed_workspace_projects r WHERE r.projectId=l.projectId)
      AND EXISTS(SELECT 1 FROM projects owner WHERE owner.id=sessions.projectId
        AND owner.collaboration=0 AND NOT EXISTS(SELECT 1 FROM removed_workspace_projects r WHERE r.projectId=owner.id)))
    END AS linkedProjectIds`;

/** App-owned records; native IDs are bindings, never inferred from display names. */
export class WorkspaceStore {
  onReadsChange?:()=>void;
  onLayoutChange?:(kind:'town'|'rooms',snapshot:TownLayoutSnapshot|RoomLayoutSnapshot)=>void;
  private layoutChanges:{town?:TownLayoutSnapshot;rooms?:RoomLayoutSnapshot;membership?:boolean}={};
  private db:DatabaseSync;
  private closed=false;
  private captures:WorkspaceCapturePort|undefined;
  private closing:Promise<void>|undefined;
  private mirrorFailed=false;
  // A stable host must not load, route or create room mains. Never delete the
  // original records when the same workspace was opened by an older build.
  private roomMainsEnabled=true;
  disableRoomMains(){this.roomMainsEnabled=false;}
  constructor(private filename:string,private options:{captureInWorker?:boolean}={}){
    mkdirSync(dirname(filename),{recursive:true,mode:0o700});
    this.db=new DatabaseSync(filename);chmodSync(filename,0o600);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY,sourceKey TEXT UNIQUE,creationId TEXT UNIQUE,input TEXT,name TEXT NOT NULL,roots TEXT NOT NULL,nativeProjectId TEXT UNIQUE);
      CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY,projectId TEXT NOT NULL,creationId TEXT UNIQUE,input TEXT,title TEXT NOT NULL,cwd TEXT NOT NULL,nativeThreadId TEXT UNIQUE,agent TEXT NOT NULL DEFAULT 'codex',collaboration TEXT NOT NULL DEFAULT 'no_execute',revision INTEGER NOT NULL DEFAULT 0,archived INTEGER NOT NULL DEFAULT 0,updatedAt TEXT NOT NULL DEFAULT '');
      CREATE TABLE IF NOT EXISTS snapshots(threadId TEXT PRIMARY KEY,observedAt TEXT NOT NULL,detail TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS workspace_observations(threadId TEXT NOT NULL,kind TEXT NOT NULL,turnId TEXT NOT NULL,itemId TEXT NOT NULL,observedAt TEXT NOT NULL,PRIMARY KEY(threadId,kind,turnId,itemId));
      CREATE TABLE IF NOT EXISTS messages(threadId TEXT NOT NULL,turnId TEXT NOT NULL,itemId TEXT NOT NULL,revision INTEGER NOT NULL,observedAt TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(threadId,turnId,itemId));
      CREATE TABLE IF NOT EXISTS history_pages(threadId TEXT NOT NULL,pageKey TEXT NOT NULL,observedAt TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(threadId,pageKey));
      CREATE INDEX IF NOT EXISTS sessions_project ON sessions(projectId);
      CREATE TABLE IF NOT EXISTS desktop_session_links(creationId TEXT PRIMARY KEY,sessionId TEXT NOT NULL,projectId TEXT NOT NULL,title TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS desktop_link_session ON desktop_session_links(sessionId,projectId);
      CREATE TABLE IF NOT EXISTS history_boundaries(threadId TEXT NOT NULL,beforeCursor TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(threadId,beforeCursor));
      CREATE TABLE IF NOT EXISTS workspace_aliases(id TEXT PRIMARY KEY,target TEXT NOT NULL,kind TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS native_session_deletions(threadId TEXT PRIMARY KEY,deletedAt TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS removed_workspace_projects(projectId TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS town_room_layout(id INTEGER PRIMARY KEY CHECK(id=1),revision INTEGER NOT NULL,body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS session_reads(sessionId TEXT PRIMARY KEY,turnId TEXT NOT NULL,ordinal INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS town_layout(id INTEGER PRIMARY KEY CHECK(id=1),revision INTEGER NOT NULL,body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS workspace_project_order(id INTEGER PRIMARY KEY CHECK(id=1),ids TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS workspace_import_state(id INTEGER PRIMARY KEY CHECK(id=1),completed INTEGER NOT NULL);
      INSERT OR IGNORE INTO workspace_import_state(id,completed) VALUES(1,CASE WHEN EXISTS(SELECT 1 FROM projects) OR EXISTS(SELECT 1 FROM sessions) THEN 1 ELSE 0 END);`);
    for(const table of ['projects','sessions']){
      const columns=this.db.prepare(`PRAGMA table_info(${table})`).all().map(row=>row.name);
      if(!columns.includes('published'))this.db.exec(`ALTER TABLE ${table} ADD COLUMN published INTEGER NOT NULL DEFAULT 0`);
      if(table==='projects'&&!columns.includes('userNamed'))this.db.exec('ALTER TABLE projects ADD COLUMN userNamed INTEGER NOT NULL DEFAULT 0');
      if(table==='projects'&&!columns.includes('collaboration'))this.db.exec('ALTER TABLE projects ADD COLUMN collaboration INTEGER NOT NULL DEFAULT 0');
      if(table==='sessions'&&!columns.includes('executionDriver'))this.db.exec('ALTER TABLE sessions ADD COLUMN executionDriver TEXT');
      if(table==='sessions'&&!columns.includes('summary'))this.db.exec('ALTER TABLE sessions ADD COLUMN summary TEXT');
      // Existing archived rows came from the source. Keep its original summary
      // separate from the workspace flag, including in the mirror worker.
      if(table==='sessions'&&!columns.includes('workspaceArchived'))this.db.exec('ALTER TABLE sessions ADD COLUMN workspaceArchived INTEGER NOT NULL DEFAULT 0');
      if(table==='sessions'&&!columns.includes('zcodeDesktopId'))this.db.exec('ALTER TABLE sessions ADD COLUMN zcodeDesktopId TEXT');
      if(table==='sessions'&&!columns.includes('antigravityTitle'))this.db.exec('ALTER TABLE sessions ADD COLUMN antigravityTitle TEXT');
      if(table==='sessions'&&!columns.includes('zcodeReservation'))this.db.exec('ALTER TABLE sessions ADD COLUMN zcodeReservation TEXT');
    }
  }
  /** One host-owned receipt per original session, shared by its authorized devices. */
  sessionReads():{receipts:SessionRead[]} {
    return {receipts:this.db.prepare('SELECT sessionId,turnId,ordinal FROM session_reads ORDER BY rowid DESC LIMIT 10000').all() as SessionRead[]};
  }
  mergeSessionReads(value:unknown):{receipts:SessionRead[]} {
    const {receipts}=sessionReadsWriteSchema.parse(value);
    let changed=false;
    const result=this.transaction(()=>{
      const write=this.db.prepare('INSERT INTO session_reads(sessionId,turnId,ordinal) VALUES(?,?,?) ON CONFLICT(sessionId) DO UPDATE SET turnId=excluded.turnId,ordinal=excluded.ordinal WHERE excluded.ordinal>session_reads.ordinal');
      for(const r of receipts)if(write.run(r.sessionId,r.turnId,r.ordinal).changes)changed=true;
      return this.sessionReads();
    });
    if(changed)this.onReadsChange?.();
    return result;
  }
  townLayout():TownLayoutSnapshot {
    const row=this.db.prepare('SELECT revision,body FROM town_layout WHERE id=1').get();
    return row?{revision:Number(row.revision),layout:materializeTownLayout(JSON.parse(String(row.body)))}:{revision:0,layout:null};
  }
  updateTownLayout(value:unknown,legacy=false,postOffice=true,marketPosition=!legacy,hiddenBuildings=!legacy):TownLayoutSnapshot {
    const parsed=townLayoutWriteSchema.parse(value),input={...parsed,layout:materializeTownLayout(parsed.layout)};
    return this.transaction(()=>{
      const current=this.townLayout();
      if(input.revision!==current.revision)throw conflict('办公室布局已在其他设备更新，正在合并。');
      if(!hiddenBuildings||legacy){
        if(current.layout?.hiddenBuildings)input.layout.hiddenBuildings=current.layout.hiddenBuildings;
        else delete input.layout.hiddenBuildings;
      }
      if(!marketPosition){
        if(current.layout?.marketPosition)input.layout.marketPosition=current.layout.marketPosition;
        else delete input.layout.marketPosition;
      }
      if(legacy&&current.layout){
        input.layout.buildings=current.layout.buildings;
        for(const [id,building] of Object.entries(current.layout.assignments))if(!isLegacyTownBuilding(building)&&!Object.hasOwn(input.layout.assignments,id))input.layout.assignments[id]=building;
      }
      if(!postOffice&&current.layout){
        const saved=current.layout;
        for(const [id,building] of Object.entries(saved.buildings??{}))if(isPostalTownBuilding(id,saved.buildings)){input.layout.buildings??={};input.layout.buildings[id]=building;}
        for(const [id,building] of Object.entries(saved.assignments))if(isPostalTownBuilding(building,saved.buildings))input.layout.assignments[id]=building;
      }
      for(const [id,building] of Object.entries(input.layout.buildings??{}))if(isBuiltinBuilding(id)&&building.kind!==id)throw Object.assign(Error('默认建筑的类型不能更改。'),{status:400});
      for(const building of Object.values(input.layout.assignments))if(!isBuiltinBuilding(building)&&!input.layout.buildings?.[building])throw Object.assign(Error('目标建筑不存在，请刷新后重试。'),{status:400});
      return this.saveTownLayout(current.revision+1,input.layout);
    });
  }
  private saveTownLayout(revision:number,layout:NonNullable<TownLayoutSnapshot['layout']>):TownLayoutSnapshot {
    this.db.prepare('INSERT INTO town_layout(id,revision,body) VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,body=excluded.body').run(revision,JSON.stringify(layout));
    this.layoutChanges.town={revision,layout};
    return this.layoutChanges.town;
  }
  townRoomLayout():RoomLayoutSnapshot {return this.transaction(()=>this.ensureTownRooms());}
  private roomSnapshot():RoomLayoutSnapshot {
    const row=this.db.prepare('SELECT revision,body FROM town_room_layout WHERE id=1').get();
    if(!row)return {revision:0,layout:{}};
    const body=JSON.parse(String(row.body));return {revision:Number(row.revision),...(body.layout?body:{layout:body})};
  }
  private saveTownRooms(revision:number,layout:RoomLayout,anchors:RoomAnchors):RoomLayoutSnapshot {
    this.db.prepare('INSERT INTO town_room_layout(id,revision,body) VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,body=excluded.body').run(revision,JSON.stringify({layout,anchors}));
    this.layoutChanges.rooms={revision,layout,anchors};
    return this.layoutChanges.rooms;
  }
  /** Called inside the same SQLite transaction as assignment changes or room writes. */
  private ensureTownRooms():RoomLayoutSnapshot {
    const current=this.roomSnapshot(),projects=this.projectOrder().projectIds.map(id=>({id}));
    if(!projects.length&&!current.anchors&&!Object.keys(current.layout).length)return current;
    const assignments=this.townLayout().layout?.assignments??{},layout=ensureRoomPositions(current.layout,projects,assignments),anchors=syncRoomAnchors(current.anchors??{},layout,projects,assignments);
    return JSON.stringify(layout)===JSON.stringify(current.layout)&&JSON.stringify(anchors)===JSON.stringify(current.anchors)?current:this.saveTownRooms(current.revision+1,layout,anchors);
  }
  updateTownRoomLayout(value:unknown,legacy=false,postOffice=true):RoomLayoutSnapshot {
    const input=roomLayoutWriteSchema.parse(value);
    return this.transaction(()=>{
      const current=this.ensureTownRooms();
      if(input.revision!==current.revision)throw conflict('房间布局已在其他设备更新，正在合并。');
      const town=this.townLayout().layout,assignments=town?.assignments??{},layout={...input.layout};
      if(legacy)for(const [id,position] of Object.entries(current.layout))if(!isLegacyTownBuilding(position.building))layout[id]=position;
      if(!postOffice)for(const [id,position] of Object.entries(current.layout))if(isPostalTownBuilding(position.building,town?.buildings))layout[id]=position;
      for(const position of Object.values(layout))if(!isBuiltinBuilding(position.building)&&!town?.buildings?.[position.building])throw Object.assign(Error('目标建筑不存在，请刷新后重试。'),{status:400});
      // Geometry edits cannot undo authoritative project classification.
      for(const id of this.projectOrder().projectIds)if(layout[id])layout[id]={...layout[id],building:assignments[id]??'office'};
      return this.saveTownRooms(current.revision+1,layout,syncRoomAnchors(current.anchors??{},layout,this.projectOrder().projectIds.map(id=>({id})),assignments));
    });
  }
  private canonical(id:string,kind:'project'|'session'):string {
    const seen=new Set<string>();
    while(!seen.has(id)){seen.add(id);const row=this.db.prepare('SELECT target FROM workspace_aliases WHERE id=? AND kind=?').get(id,kind);if(!row)return id;id=String(row.target);}
    throw conflict('会话映射无效。');
  }
  private alias(id:string,target:string,kind:'project'|'session'){
    if(kind==='project'){
      this.db.prepare('UPDATE desktop_session_links SET projectId=? WHERE projectId=?').run(target,id);
      this.db.prepare('INSERT OR IGNORE INTO removed_workspace_projects(projectId) SELECT ? FROM removed_workspace_projects WHERE projectId=?').run(target,id);
      this.db.prepare('DELETE FROM removed_workspace_projects WHERE projectId=?').run(id);
    }else this.db.prepare('UPDATE desktop_session_links SET sessionId=? WHERE sessionId=?').run(target,id);
    this.db.prepare('UPDATE workspace_aliases SET target=? WHERE target=? AND kind=?').run(target,id,kind);
    this.db.prepare('INSERT INTO workspace_aliases(id,target,kind) VALUES(?,?,?)').run(id,target,kind);
  }
  getProject(id:string):StoredWorkspaceProject|null {
    const row=this.db.prepare('SELECT * FROM projects WHERE id=?').get(this.canonical(id,'project')) as unknown as ProjectRow|undefined;return row?project(row):null;
  }
  getSession(id:string):AppWorkspaceSession|null {
    const row=this.db.prepare('SELECT '+sessionColumns+' FROM sessions WHERE id=?').get(this.canonical(id,'session')) as unknown as SessionRow|undefined;
    return row&&(this.roomMainsEnabled||row.agent!=='deepseek')?sessionFromRow(row):null;
  }
  /** Display identity only; execution and saved-history cursors keep getSession's original binding. */
  displaySession(id:string):AppWorkspaceSession|null {
    const value=this.getSession(id);return value?{...value,projectId:this.displayProjectId(value.projectId)}:null;
  }
  displayProjectId(id:string):string {
    id=this.canonical(id,'project');return this.db.prepare('SELECT 1 FROM removed_workspace_projects WHERE projectId=?').get(id)?UNGROUPED_PROJECT_ID:id;
  }
  publishProject(id:string){
    this.changeMembership(()=>{
      this.db.prepare('UPDATE projects SET published=1 WHERE id=?').run(this.canonical(id,'project'));
      this.completeImport();
    });
  }
  publishSession(id:string){
    this.changeMembership(()=>{
      const key=this.canonical(id,'session');
      // Imports can publish a selection made before another session bound its id.
      const binding=this.db.prepare("SELECT agent,"+desktopId+" AS source FROM sessions WHERE id=? AND published=0").get(key);
      if(typeof binding?.agent==='string'&&isManagedSessionAgent(binding.agent))this.assertDesktopAvailable(key,String(binding.source),binding.agent);
      this.db.prepare("UPDATE sessions SET published=1,updatedAt=CASE WHEN updatedAt='' THEN ? ELSE updatedAt END WHERE id=?").run(new Date().toISOString(),key);
    });
  }
  sessionCreatedBy(requestId:string):AppWorkspaceSession|null {
    const row=this.db.prepare('SELECT id FROM sessions WHERE creationId=?').get(requestId);
    return row?this.getSession(String(row.id)):null;
  }
  creationId(id:string,kind:'project'|'session'):string {
    const table=kind==='project'?'projects':'sessions',key=this.canonical(id,kind);
    const row=this.db.prepare(`SELECT * FROM ${table} WHERE id=?`).get(key);
    if(!row)throw conflict('记录不存在。');
    if(row.creationId)return String(row.creationId);
    const input=kind==='project'?JSON.stringify({name:row.name,roots:JSON.parse(String(row.roots))}):JSON.stringify({projectId:row.projectId,title:row.title,cwd:row.cwd});
    this.db.prepare(`UPDATE ${table} SET creationId=?,input=? WHERE id=?`).run(key,input,key);return key;
  }
  private orderedProjectRows():ProjectRow[]{
    const rows=this.db.prepare('SELECT * FROM projects WHERE published=1 OR sourceKey IS NOT NULL OR nativeProjectId IS NOT NULL OR id IN (SELECT projectId FROM sessions WHERE nativeThreadId IS NOT NULL OR published=1) ORDER BY rowid').all() as unknown as ProjectRow[];
    const saved=this.db.prepare('SELECT ids FROM workspace_project_order WHERE id=1').get();
    const ids=saved?JSON.parse(String(saved.ids)) as string[]:[],byId=new Map(rows.map(row=>[row.id,row])),seen=new Set<string>(),ordered:ProjectRow[]=[];
    for(const id of ids){const row=byId.get(id)??byId.get(this.canonical(id,'project'));if(row&&!seen.has(row.id)){seen.add(row.id);ordered.push(row);}}
    for(const row of rows)if(!seen.has(row.id))ordered.push(row);
    return ordered;
  }
  projectOrder():WorkspaceProjectOrder {
    const removed=new Set(this.db.prepare('SELECT projectId FROM removed_workspace_projects').all().map(row=>String(row.projectId)));
    const projectIds=this.orderedProjectRows().filter(row=>!removed.has(row.id)).map(row=>row.id);
    return {projectIds,revision:projectOrderRevision(projectIds)};
  }
  reorderProjects(value:WorkspaceProjectOrder):WorkspaceProjectOrder {
    const input=workspaceProjectOrderSchema.parse(value);
    return this.changeMembership(()=>{
      const current=this.projectOrder();
      if(input.revision!==current.revision)throw conflict('项目排序已变化，请刷新后重试。');
      const visible=new Set(current.projectIds);
      if(input.projectIds.length!==visible.size||input.projectIds.some(id=>!visible.has(id)))throw conflict('项目目录已变化，请刷新后重试。');
      let index=0;const ids=this.orderedProjectRows().map(row=>visible.has(row.id)?input.projectIds[index++]:row.id);
      this.db.prepare('INSERT INTO workspace_project_order(id,ids) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET ids=excluded.ids').run(JSON.stringify(ids));
      return this.projectOrder();
    });
  }
  private get listedSessions(){
    return "(published=1 OR nativeThreadId IS NOT NULL)"+(this.roomMainsEnabled?"":" AND agent!='deepseek'");
  }
  directorySessionOrder():string[] {
    return this.db.prepare('SELECT id FROM sessions WHERE '+this.listedSessions+' ORDER BY updatedAt DESC,rowid DESC').all().map(row=>String(row.id));
  }
  directory():AppWorkspaceDirectory {
    const removed=new Set(this.db.prepare('SELECT projectId FROM removed_workspace_projects').all().map(row=>String(row.projectId)));
    const rows=this.db.prepare('SELECT '+sessionColumns+' FROM sessions WHERE '+this.listedSessions+' ORDER BY updatedAt DESC,rowid DESC').all() as unknown as SessionRow[];
    const sessions=rows.map(row=>{
      const session=sessionFromRow(row);
      if(removed.has(session.projectId))session.projectId=UNGROUPED_PROJECT_ID;
      return session;
    });
    const projects=this.orderedProjectRows().filter(row=>!removed.has(row.id)).map(project);
    const revision=projectOrderRevision(projects.map(row=>row.id));
    if(sessions.some(row=>row.projectId===UNGROUPED_PROJECT_ID))projects.push({id:UNGROUPED_PROJECT_ID,name:'未分组',roots:[],nativeProjectId:null,systemGroup:'ungrouped'});
    return {projects,sessions,projectOrderRevision:revision,capabilities:{projectRemoval:true,projectRename:true,sessionArchive:true,projectOrdering:true,selectiveImport:true},importState:{completed:!!this.db.prepare('SELECT completed FROM workspace_import_state WHERE id=1').get()!.completed},observedAt:new Date().toISOString(),sync:{available:false,note:'App 已保存的项目与会话'}};
  }
  /** A room name is a display label. Keep the native project, creation receipt, roots and chat bindings intact. */
  renameProject(id:string,{name,expectedName}:{name:string;expectedName:string}){
    return this.transaction(()=>{
      if(id===UNGROUPED_PROJECT_ID)throw conflict('此房间无法重命名。');
      const current=this.getProject(id);
      if(!current)throw Object.assign(Error('App 项目不存在。'),{status:404});
      if(current.collaboration||current.id!==id||this.displayProjectId(id)===UNGROUPED_PROJECT_ID)throw conflict('此房间无法重命名。');
      if(current.name!==name){
        if(current.name!==expectedName)throw conflict('房间名称已变化，请刷新后重试。');
        this.db.prepare('UPDATE projects SET name=?,userNamed=1 WHERE id=?').run(name,id);
      }
      return {projectId:id,name};
    });
  }
  private projectState(id:string,removed:boolean):WorkspaceProjectState {
    if(id===UNGROUPED_PROJECT_ID)throw conflict('系统分组不能作为普通项目操作。');
    const value=this.getProject(id);if(!value)throw Object.assign(new Error('App 项目不存在。'),{status:404});
    if(removed)this.db.prepare('INSERT OR IGNORE INTO removed_workspace_projects(projectId) VALUES(?)').run(value.id);
    else this.db.prepare('DELETE FROM removed_workspace_projects WHERE projectId=?').run(value.id);
    return {projectId:value.id,...(id!==value.id?{requestedProjectId:id}:{}),removed,preservedSessions:Number(this.db.prepare('SELECT COUNT(*) AS count FROM sessions WHERE projectId=?').get(value.id)!.count)};
  }
  removeProject(id:string){return this.changeMembership(()=>this.projectState(id,true));}
  restoreProject(id:string){return this.changeMembership(()=>this.projectState(id,false));}
  close(){
    if(this.closed)return this.closing;this.closed=true;
    if(this.captures)return this.closing=this.captures.close().finally(()=>this.db.close());
    this.db.close();
  }
  private async persistCapture(command:WorkspaceCaptureCommand){
    if(this.closed)throw Object.assign(Error('App 会话记录已关闭。'),{status:503});
    if(this.options.captureInWorker){this.captures??=new WorkspaceCapturePort(this.filename);return this.captures.request(command);}
    // Existing embedded/legacy callers retain their synchronous store lifecycle.
    switch(command.method){case 'capture':return this.capture(...command.args);case 'captureKnown':return this.captureKnown(...command.args);case 'capturePage':return this.capturePage(...command.args);}
  }
  captureAsync(detail:SessionDetail){return this.persistCapture({method:'capture',args:[detail]});}
  captureKnownAsync(detail:SessionDetail){return this.persistCapture({method:'captureKnown',args:[detail]});}
  /** Display observations use the existing bounded FIFO writer. They are not
   * a commit barrier for the live reply; close() still drains accepted writes. */
  mirrorLive(detail:SessionDetail,knownOnly=false):void {
    void this.mirror(()=>this.persistCapture({method:knownOnly?'captureKnown':'capture',args:[detail]}));
  }
  /** All best-effort mirrors share one failure warning, including history/sidebar. */
  async mirror(write:()=>unknown|Promise<unknown>):Promise<void> {
    try{await write();this.mirrorFailed=false;}catch{
      if(!this.mirrorFailed)console.warn('App session history mirror unavailable; native conversation remains available.');
      this.mirrorFailed=true;
    }
  }
  capturePageAsync(page:SessionHistoryPage,before?:string){return this.persistCapture({method:'capturePage',args:[page,before]});}
  /** An import can enroll many projects. Rebuild the room map once, after all assignments are known. */
  private changeMembership<T>(work:()=>T):T {
    const update=()=>{this.layoutChanges.membership=true;return work();};
    return this.db.isTransaction?update():this.transaction(update);
  }
  private transaction<T>(work:()=>T):T {
    this.db.exec('BEGIN IMMEDIATE');
    const changes=this.layoutChanges;
    let result:T;
    try{
      result=work();
      if(changes.town||changes.membership)this.ensureTownRooms();
      this.db.exec('COMMIT');
    }catch(error){
      this.db.exec('ROLLBACK');
      throw error;
    }finally{
      this.layoutChanges={};
    }
    // A disconnected observer cannot undo a committed edit or make its caller retry the write.
    for(const kind of ['town','rooms'] as const){
      const snapshot=changes[kind];
      if(snapshot)try{this.onLayoutChange?.(kind,snapshot);}catch{console.warn('Layout notification failed after commit.');}
    }
    return result;
  }
  importProject(sourceKey:string,name:string,roots:string[],nativeProjectId:string|null=null):StoredWorkspaceProject{
    const matches=this.db.prepare('SELECT * FROM projects WHERE sourceKey=? OR (? IS NOT NULL AND nativeProjectId=?)').all(sourceKey,nativeProjectId,nativeProjectId) as unknown as ProjectRow[];
    const existing=matches[0];
    if(matches.length>1||existing?.nativeProjectId&&nativeProjectId&&existing.nativeProjectId!==nativeProjectId)throw conflict('项目来源与已有绑定不匹配。');
    if(existing){
      const updated=this.db.prepare('UPDATE projects SET name=CASE WHEN userNamed=1 THEN name ELSE ? END,roots=? WHERE id=? RETURNING *').get(name,JSON.stringify(roots),existing.id);
      return project(updated as unknown as ProjectRow);
    }
    const value={id:randomUUID(),name,roots,nativeProjectId};
    return this.changeMembership(()=>{
      this.db.prepare('INSERT INTO projects(id,sourceKey,name,roots,nativeProjectId) VALUES(?,?,?,?,?)').run(value.id,sourceKey,name,JSON.stringify(roots),nativeProjectId);
      return value;
    });
  }
  createProjectDraft(creationId:string,name:string,roots:string[],collaboration=false):StoredWorkspaceProject{
    const input=JSON.stringify({name,roots,...(collaboration?{collaboration:true}:{})});
    const row=this.db.prepare('SELECT * FROM projects WHERE creationId=?').get(creationId) as unknown as (ProjectRow&{input:string})|undefined;
    if(row){if(row.input!==input)throw conflict('项目创建编号已被其他内容使用。');return project(row);}
    const value:StoredWorkspaceProject={id:randomUUID(),name,roots,nativeProjectId:null,...(collaboration?{collaboration:true}:{})};
    this.db.prepare('INSERT INTO projects(id,creationId,input,name,roots,collaboration) VALUES(?,?,?,?,?,?)').run(value.id,creationId,input,name,JSON.stringify(roots),collaboration?1:0);return value;
  }
  placeCollaborationRoom(id:string){
    if(!this.getProject(id)?.collaboration)throw conflict('协作房间不存在。');
    const current=this.townLayout(),layout=current.layout??emptyTownLayout();
    if(layout.assignments[id]===COLLABORATION_BUILDING_ID&&layout.buildings?.[COLLABORATION_BUILDING_ID])return;
    this.updateTownLayout({revision:current.revision,layout:{...layout,buildings:{...layout.buildings,[COLLABORATION_BUILDING_ID]:layout.buildings?.[COLLABORATION_BUILDING_ID]??{name:'协作中心',kind:'research',...COLLABORATION_BUILDING_POSITION}},assignments:{...layout.assignments,[id]:COLLABORATION_BUILDING_ID}}});
  }
  bindServerSession(id:string){
    const row=this.getSession(id);if(!row||row.nativeThreadId||row.agent!=='codex')throw conflict('会话已有其他执行绑定。');
    this.db.prepare("UPDATE sessions SET executionDriver='codex-server' WHERE id=?").run(row.id);
  }
  private checkLinkedRoomMerge(left:string,right:string){
    // A later native project reconciliation must not transfer a linked
    // conversation across the personal/collaboration boundary.
    if(this.db.prepare(`SELECT 1 FROM projects a,projects b WHERE a.id=? AND b.id=? AND a.collaboration<>b.collaboration
      AND EXISTS(SELECT 1 FROM desktop_session_links l JOIN sessions s ON s.id=l.sessionId
        WHERE s.projectId IN (a.id,b.id) OR l.projectId IN (a.id,b.id))`).get(left,right))
      throw conflict('请在普通项目房间中关联会话。');
  }
  private mergeProjectInto(from:string,target:string){
    this.db.prepare('UPDATE sessions SET projectId=? WHERE projectId=?').run(target,from);
    // An explicit label on the surviving project wins when two identities merge.
    this.db.prepare(`UPDATE projects SET name=(SELECT name FROM projects WHERE id=?),userNamed=1
      WHERE id=? AND userNamed=0 AND EXISTS(SELECT 1 FROM projects WHERE id=? AND userNamed=1)`).run(from,target,from);
    this.db.prepare('DELETE FROM projects WHERE id=?').run(from);
    this.alias(from,target,'project');
  }
  bindProject(id:string,nativeId:string){
    this.changeMembership(()=>{
      const row=this.db.prepare('SELECT * FROM projects WHERE id=?').get(id);
      if(!row||row.nativeProjectId&&row.nativeProjectId!==nativeId)throw conflict('项目已绑定到其他 Agent 项目。');
      const imported=this.db.prepare('SELECT * FROM projects WHERE nativeProjectId=? AND id<>?').get(nativeId,id);
      if(imported)this.checkLinkedRoomMerge(id,String(imported.id));
      if(imported&&row.published){
        if(imported.creationId)throw conflict('项目已有另一条创建记录。');
        this.mergeProjectInto(String(imported.id),id);
        this.db.prepare('UPDATE projects SET nativeProjectId=?,sourceKey=COALESCE(sourceKey,?) WHERE id=?').run(nativeId,`codex:${nativeId}`,id);
      }else if(imported){
        if(imported.creationId)throw conflict('项目已有另一条创建记录。');
        this.mergeProjectInto(id,String(imported.id));
        this.db.prepare('UPDATE projects SET creationId=?,input=? WHERE id=?').run(row.creationId,row.input,imported.id);
      }else this.db.prepare('UPDATE projects SET nativeProjectId=?,sourceKey=COALESCE(sourceKey,?) WHERE id=?').run(nativeId,`codex:${nativeId}`,id);
    });
  }
  projectForNative(nativeId:string):StoredWorkspaceProject|null{
    const row=this.db.prepare('SELECT * FROM projects WHERE nativeProjectId=?').get(nativeId) as unknown as ProjectRow|undefined;return row?project(row):null;
  }
  resolveNativeProjectId(id:string):string|null{
    const row=this.db.prepare('SELECT nativeProjectId FROM projects WHERE sourceKey=? OR nativeProjectId=?').get(`codex:${id}`,id);
    return row?.nativeProjectId?String(row.nativeProjectId):null;
  }
  /** Called only for an explicit desktop-to-app-server mapping, inside importSidebar's transaction. */
  private reconcileProjectIdentity(sidebarId:string,nativeId:string){
    const row=this.db.prepare('SELECT * FROM projects WHERE sourceKey=?').get(`codex:${sidebarId}`);
    if(!row||row.nativeProjectId===nativeId)return;
    if(row.nativeProjectId&&row.nativeProjectId!==sidebarId)throw conflict('项目来源与已有绑定不匹配。');
    const duplicate=this.db.prepare('SELECT * FROM projects WHERE nativeProjectId=? AND id<>?').get(nativeId,row.id);
    if(duplicate){
      this.checkLinkedRoomMerge(String(row.id),String(duplicate.id));
      if(row.creationId&&duplicate.creationId)throw conflict('项目已有另一条创建记录。');
      this.mergeProjectInto(String(duplicate.id),String(row.id));
      this.layoutChanges.membership=true;
      if(duplicate.creationId)this.db.prepare('UPDATE projects SET creationId=?,input=?,published=MAX(published,?) WHERE id=?').run(duplicate.creationId,duplicate.input,duplicate.published,row.id);
    }
    this.db.prepare('UPDATE projects SET nativeProjectId=? WHERE id=?').run(nativeId,row.id);
  }
  private fallbackProject(cwd:string){return this.importProject(`cwd:${cwd}`,cwd.split(/[\\/]/).filter(Boolean).at(-1)||'未分组项目',cwd?[cwd]:[]);}
  /** Native creation retries must keep their original arguments after a room is renamed. */
  creationProjectName(id:string):string{
    const row=this.db.prepare("SELECT COALESCE(json_extract(input,'$.name'),name) AS name FROM projects WHERE id=?").get(this.canonical(id,'project'));
    if(!row)throw conflict('App 项目不存在。');
    return String(row.name);
  }
  /** The initial title is part of the immutable creation receipt, even after a rename. */
  creationTitle(id:string):string{
    const row=this.db.prepare("SELECT COALESCE(json_extract(input,'$.title'),title) AS title FROM sessions WHERE id=?").get(this.canonical(id,'session'));
    if(!row)throw conflict('会话不存在。');
    return String(row.title);
  }
  creationSettings(id:string):SessionCreationSettings|undefined {
    const row=this.db.prepare("SELECT json_extract(input,'$.settings') AS settings FROM sessions WHERE id=?").get(this.canonical(id,'session'));
    return typeof row?.settings==='string'?JSON.parse(row.settings) as SessionCreationSettings:undefined;
  }
  createSessionDraft(creationId:string,projectId:string,title:string,cwd:string,mode?:'native',settings?:SessionCreationSettings,desktop?:{sessionId?:string;folderSessionId?:string;agent?:ManagedSessionAgent}&ZCodeTurnSettings):StoredWorkspaceSession{
    projectId=this.canonical(projectId,'project');
    const agent=desktop?(desktop.agent??'zcode'):'codex';
    if(desktop&&(desktop.model!==undefined||desktop.reasoningLevel!==undefined||desktop.access!==undefined)&&
      (desktop.sessionId!==undefined||(agent==='antigravity'
        ?!desktop.model||!isAntigravityModel(desktop.model)||desktop.reasoningLevel!==undefined||desktop.access!==undefined
        :!zcodeTurnSettingsSchema.safeParse({model:desktop.model,reasoningLevel:desktop.reasoningLevel,access:desktop.access}).success)))
      throw conflict('会话与所选 Agent 不匹配。');
    const input=JSON.stringify({projectId,title,cwd,...mode?{mode}:{},...settings?{settings}:{},...desktop?{[agent]:{sessionId:desktop.sessionId,folderSessionId:desktop.folderSessionId,model:desktop.model,reasoningLevel:desktop.reasoningLevel,access:desktop.access}}:{}});
    if(this.db.prepare('SELECT 1 FROM desktop_session_links WHERE creationId=?').get(creationId))throw conflict('会话创建编号已被其他内容使用。');
    const row=this.db.prepare('SELECT * FROM sessions WHERE creationId=?').get(creationId) as unknown as (SessionRow&{input:string})|undefined;
    if(row){const saved=JSON.parse(row.input) as {projectId:string;title:string;cwd:string};if(JSON.stringify({...saved,projectId:this.canonical(saved.projectId,'project')})!==input)throw conflict('会话创建编号已被其他内容使用。');return row;}
    if(!this.db.prepare('SELECT id FROM projects WHERE id=?').get(projectId))throw conflict('项目不存在。');
    const value={id:randomUUID(),projectId,title,cwd,nativeThreadId:null};
    this.db.prepare('INSERT INTO sessions(id,projectId,creationId,input,title,cwd,agent) VALUES(?,?,?,?,?,?,?)').run(value.id,projectId,creationId,input,title,cwd,agent);return value;
  }
  /** A second room is a display reference, never a second execution or file binding. */
  linkDesktopSession(creationId:string,projectId:string,title:string,cwd:string,source:string,agent:ManagedSessionAgent){
    return this.changeMembership(()=>{
      const room=this.getProject(projectId);
      if(!room||room.collaboration||this.displayProjectId(room.id)!==room.id)throw conflict('请在普通项目房间中关联会话。');
      const existing=this.db.prepare('SELECT id,creationId FROM sessions WHERE agent=? AND published=1 AND '+desktopId+'=?').get(agent,source);
      if(!existing){
        const draft=this.createSessionDraft(creationId,room.id,title,cwd,undefined,undefined,{agent,sessionId:source});
        this.publishSession(draft.id);
        return draft.id;
      }
      const session=this.managedSession(String(existing.id));
      const owner=session&&this.getProject(session.projectId);
      if(!session?.desktopLinked||session.agent!==agent||session.cwd!==cwd||!owner||owner.collaboration||this.displayProjectId(owner.id)!==owner.id)throw conflict('此会话不可关联或已在房间中。');
      if(existing.creationId===creationId){
        // Reuse the immutable creation receipt, including its original title.
        return this.createSessionDraft(creationId,room.id,title,cwd,undefined,undefined,{agent,sessionId:source}).id;
      }
      const receipt=this.db.prepare('SELECT sessionId,projectId,title FROM desktop_session_links WHERE creationId=?').get(creationId);
      if(receipt){
        if(receipt.sessionId!==session.id||receipt.projectId!==room.id||receipt.title!==title)throw conflict('会话创建编号已被其他内容使用。');
        return session.id;
      }
      if(this.db.prepare('SELECT 1 FROM sessions WHERE creationId=?').get(creationId))throw conflict('会话创建编号已被其他内容使用。');
      if(session.projectId===room.id||session.linkedProjectIds?.includes(room.id))throw conflict('此会话不可关联或已在房间中。');
      this.db.prepare('INSERT INTO desktop_session_links(creationId,sessionId,projectId,title) VALUES(?,?,?,?)').run(creationId,session.id,room.id,title);
      return session.id;
    });
  }
  codexLinkRoom(projectId:string){
    const room=this.getProject(projectId);
    if(!room||room.collaboration||room.id===UNGROUPED_PROJECT_ID||!this.projectOrder().projectIds.includes(room.id))
      throw conflict('请在普通项目房间中关联会话。');
    return room.id;
  }
  private codexLinkSource(nativeThreadId:string,summary?:SessionSummary){
    const invalid=()=>conflict('此会话不可关联或已在房间中。');
    if(!uuidParams.safeParse({id:nativeThreadId}).success||this.nativeSessionDeleted(nativeThreadId)||
       summary&&!isCodexLinkSummary(summary,nativeThreadId))throw invalid();
    const stored=this.db.prepare('SELECT id FROM sessions WHERE nativeThreadId=?').get(nativeThreadId);
    if(!stored)return;
    const row=this.getSession(String(stored.id));
    if(!row||row.agent!=='codex'||row.executionDriver||row.archived||row.nativeThreadId!==nativeThreadId||
       !row.cwd.trim()||row.cwd.includes('\0')||summary&&row.cwd!==summary.cwd||
       row.summary&&!isCodexLinkSummary(row.summary,nativeThreadId))throw invalid();
    this.codexLinkRoom(row.projectId);
    return row;
  }
  codexLinkReplay(creationId:string,projectId:string,title:string,nativeThreadId:string):StoredWorkspaceSession|undefined{
    const reused=()=>conflict('会话创建编号已被其他内容使用。');
    const receipt=this.db.prepare('SELECT sessionId,projectId,title FROM desktop_session_links WHERE creationId=?').get(creationId);
    if(!receipt){
      if(this.db.prepare('SELECT 1 FROM sessions WHERE creationId=?').get(creationId))throw reused();
      return;
    }
    if(receipt.projectId!==this.codexLinkRoom(projectId)||receipt.title!==title)throw reused();
    const row=this.codexLinkSource(nativeThreadId);
    if(!row||receipt.sessionId!==row.id)throw reused();
    return row;
  }
  /** Store a display membership, never a new native creation or execution grant.
   * Only the host's validated sidebar may introduce a previously unknown thread. */
  linkCodexSession(creationId:string,projectId:string,title:string,nativeThreadId:string,summary?:SessionSummary):StoredWorkspaceSession{
    return this.changeMembership(()=>{
      const replay=this.codexLinkReplay(creationId,projectId,title,nativeThreadId);
      if(replay)return replay;
      const roomId=this.codexLinkRoom(projectId);
      const prior=this.codexLinkSource(nativeThreadId,summary);
      if(prior?.projectId===roomId||prior?.linkedProjectIds?.includes(roomId)||!prior&&!summary)
        throw conflict('此会话不可关联或已在房间中。');
      const session=prior??this.importSession(summary!,roomId);
      this.db.prepare('INSERT INTO desktop_session_links(creationId,sessionId,projectId,title) VALUES(?,?,?,?)').run(creationId,session.id,roomId,title);
      return this.getSession(session.id)!;
    });
  }
  /** Only published bindings may be read. Execution always requires an active binding. */
  managedSession(id:string,mode:'active'|'history'='active'){
    const row=this.getSession(id);
    if(!row||!isManagedSessionAgent(row.agent))return;
    if(row.id!==id||row.archived&&mode!=='history'||row.nativeThreadId||!this.db.prepare(
      'SELECT 1 FROM sessions WHERE id=? AND published=1 AND agent=?'
    ).get(id,row.agent))throw conflict('会话与所选 Agent 不匹配。');
    return {...row,agent:row.agent};
  }
  desktopBinding(id:string,agent:ManagedSessionAgent){
    const row=this.db.prepare("SELECT "+desktopSource+" AS source,zcodeDesktopId,published,json_extract(zcodeReservation,'$.requestId') AS requestId,json_extract(zcodeReservation,'$.candidate.id') AS candidateId,json_extract(zcodeReservation,'$.candidate.fingerprint') AS fingerprint,json_extract(input,'$.'||agent||'.model') AS initialModel,json_extract(input,'$.zcode.reasoningLevel') AS initialReasoning,json_extract(input,'$.zcode.access') AS zcodeAccess FROM sessions WHERE id=? AND agent=? AND nativeThreadId IS NULL").get(id,agent);
    if(!row)throw conflict('会话与所选 Agent 不匹配。');
    return {id:typeof row.source==='string'?row.source:agent==='zcode'?'sess_'+id:id,linked:!!row.source,published:!!row.published,creating:row.zcodeDesktopId==='',
      ...(agent==='zcode'&&row.zcodeAccess!=null?{zcodeAccess:zcodeTurnSettingsSchema.shape.access.parse(row.zcodeAccess)}:{}),
      ...(!row.source&&typeof row.initialModel==='string'?{initialModel:row.initialModel,
        initialReasoning:typeof row.initialReasoning==='string'?row.initialReasoning:undefined}:{}),
      ...(typeof row.candidateId==='string'&&typeof row.fingerprint==='string'?{candidate:{id:row.candidateId,fingerprint:row.fingerprint}}:{}),
      requestId:typeof row.requestId==='string'?row.requestId:undefined};
  }
  private assertDesktopAvailable(id:string,source:string,agent:ManagedSessionAgent){
    if(!sessionAgents[agent].sourceId.test(source)||this.db.prepare("SELECT 1 FROM sessions WHERE id<>? AND agent=? AND published=1 AND "+desktopId+"=? LIMIT 1").get(id,agent,source))
      throw conflict('此会话不可关联或已在房间中。');
  }
  reserveDesktop(id:string,cwd:string,agent:ManagedSessionAgent,requestId:string=randomUUID(),linked=false){
    const write=this.db.prepare(`UPDATE sessions SET zcodeDesktopId='',zcodeReservation=? WHERE id=? AND cwd=? AND published=1 AND archived=0
      AND agent=? AND nativeThreadId IS NULL AND zcodeDesktopId IS NULL AND json_extract(input,'$.'||agent||'.sessionId') IS NULL`)
      .run(JSON.stringify({requestId,expected:linked?(agent==='zcode'?'sess_'+id:id):null}),id,cwd,agent);
    if(!write.changes)throw conflict('会话正在处理，请稍后再试。');
    return requestId;
  }
  // Reserve the returned ID during index lag without publishing a binding or
  // storing another copy of the first message. Only the same attempt can finish.
  rememberDesktopCandidate(id:string,cwd:string,agent:ManagedSessionAgent,requestId:string,candidate:{id:string;fingerprint:string}){
    this.transaction(()=>{
      this.assertDesktopAvailable(id,candidate.id,agent);
      const write=this.db.prepare(`UPDATE sessions SET zcodeReservation=json_set(zcodeReservation,'$.expected',?,'$.candidate',json(?))
        WHERE id=? AND cwd=? AND agent=? AND published=1 AND archived=0 AND zcodeDesktopId=''
        AND json_extract(zcodeReservation,'$.requestId')=? AND json_extract(zcodeReservation,'$.expected') IS NULL`)
        .run(candidate.id,JSON.stringify(candidate),id,cwd,agent,requestId);
      if(!write.changes)throw conflict();
    });
  }
  finishDesktop(id:string,cwd:string,agent:ManagedSessionAgent,source:string|null,requestId?:string){
    this.transaction(()=>{
      if(source!==null)this.assertDesktopAvailable(id,source,agent);
      // A recovered acknowledgement must still belong to the same attempt.
      // A pre-existing CLI conversation can only confirm its original id.
      const write=this.db.prepare(`UPDATE sessions SET zcodeDesktopId=?,zcodeReservation=NULL WHERE id=? AND cwd=? AND published=1
        AND agent=? AND nativeThreadId IS NULL AND zcodeDesktopId=''
        AND (? IS NULL OR json_extract(zcodeReservation,'$.requestId')=?)
        AND (? IS NULL OR json_extract(zcodeReservation,'$.expected') IS NULL OR json_extract(zcodeReservation,'$.expected')=?)`)
        .run(source,id,cwd,agent,requestId??null,requestId??null,source,source);
      if(!write.changes)throw conflict('会话与当前文件夹不匹配或已不可用。');
    });
  }
  boundDesktopIds(agent:ManagedSessionAgent){
    const rows=this.db.prepare("SELECT "+desktopId+" AS source FROM sessions WHERE agent=? AND published=1").all(agent);
    return new Set(rows.map(row=>String(row.source)));
  }
  /** One managed main per canonical project, never a native Codex binding. */
  collaborationRoutingSessions(){
    if(!this.roomMainsEnabled)return [];
    return this.db.prepare(`SELECT s.id FROM sessions s JOIN projects p ON s.projectId=p.id
      WHERE p.collaboration=1 AND s.published=1 AND p.published=1 AND s.archived=0
      AND s.agent='deepseek' AND s.creationId='room-main:'||p.id
      AND NOT EXISTS(SELECT 1 FROM removed_workspace_projects r WHERE r.projectId=p.id)`).all().map(s=>({id:'harness:room:'+s.id,agent:'room-router'}));
  }
  ensureRoomMain(projectId:string):AppWorkspaceSession {
    if(!this.roomMainsEnabled)throw conflict('此主机暂不支持此操作。');
    return this.transaction(()=>{
      const project=this.getProject(projectId);
      if(!project||this.displayProjectId(project.id)!==project.id||project.id===UNGROUPED_PROJECT_ID)throw conflict('此项目不可创建主会话。');
      const creationId=`room-main:${project.id}`,prior=this.db.prepare('SELECT id FROM sessions WHERE creationId=?').get(creationId);
      if(prior)return this.getSession(String(prior.id))!;
      const record=this.createSessionDraft(creationId,project.id,'主会话',project.roots[0]??'');
      this.db.prepare("UPDATE sessions SET agent='deepseek',published=1,updatedAt=? WHERE id=?").run(new Date().toISOString(),record.id);
      this.layoutChanges.membership=true;
      return this.getSession(record.id)!;
    });
  }
  updateManagedSummary(id:string,summary:SessionSummary) {
    const record=this.getSession(id);
    if(!record||record.agent!=='deepseek'&&!isManagedSessionAgent(record.agent)||summary.id!==id||summary.provider!==record.agent)throw conflict('托管会话身份不匹配。');
    this.db.prepare('UPDATE sessions SET summary=?,updatedAt=? WHERE id=?').run(JSON.stringify(summary),summary.updatedAt,id);
  }
  bindSession(id:string,nativeId:string){
    if(this.nativeSessionDeleted(nativeId))throw Object.assign(new Error('原生会话已删除。'),{status:410});
    this.changeMembership(()=>{
      const row=this.db.prepare('SELECT * FROM sessions WHERE id=?').get(id);
      if(!row||row.agent!=='codex'||row.nativeThreadId&&row.nativeThreadId!==nativeId)throw conflict('会话已绑定到其他原生会话。');
      const imported=this.db.prepare('SELECT * FROM sessions WHERE nativeThreadId=? AND id<>?').get(nativeId,id);
      // A late creation receipt cannot move an explicitly linked native
      // thread to another owner or change its execution directory.
      if(imported&&(row.projectId!==imported.projectId||row.cwd!==imported.cwd||row.executionDriver)&&
         this.db.prepare('SELECT 1 FROM desktop_session_links WHERE sessionId=?').get(imported.id))
        throw conflict('会话已绑定到其他原生会话。');
      if(imported&&row.published){
        if(imported.creationId)throw conflict('会话已有另一条创建记录。');
        this.db.prepare('DELETE FROM sessions WHERE id=?').run(imported.id);
        this.alias(String(imported.id),id,'session');
        this.db.prepare('UPDATE sessions SET nativeThreadId=?,summary=?,archived=MAX(archived,?),workspaceArchived=MAX(workspaceArchived,?) WHERE id=?').run(nativeId,imported.summary,imported.archived,imported.workspaceArchived,id);
      }else if(imported){
        if(imported.creationId)throw conflict('会话已有另一条创建记录。');
        // The imported ID may already have reached a reader. Keep it and attach
        // the creation receipt, rather than replacing a published identity.
        this.db.prepare('DELETE FROM sessions WHERE id=?').run(id);
        this.db.prepare('UPDATE sessions SET creationId=?,input=?,projectId=? WHERE id=?').run(row.creationId,row.input,row.projectId,imported.id);
      }else this.db.prepare('UPDATE sessions SET nativeThreadId=? WHERE id=?').run(nativeId,id);
    });
  }
  importSession(summary:SessionSummary,projectId?:string):StoredWorkspaceSession{
    if(summary.provider!=='codex')throw conflict('该 Agent 尚未接入会话映射。');
    if(this.nativeSessionDeleted(summary.id))throw Object.assign(new Error('原生会话已删除。'),{status:410});
    const existing=this.db.prepare('SELECT * FROM sessions WHERE nativeThreadId=?').get(summary.id) as unknown as SessionRow|undefined;
    const originalProject=existing?this.canonical(existing.projectId,'project'):undefined;
    // A native source can switch between project metadata and cwd fallback.
    // Keep a retained session's execution binding without hiding unrelated sessions at that cwd.
    // Explicit room links pin the original owner even if a later sidebar
    // refresh supplies another project for the same native thread.
    const retainProject=originalProject&&(this.db.prepare('SELECT 1 FROM removed_workspace_projects WHERE projectId=?').get(originalProject)
      ||projectId&&projectId!==originalProject&&this.db.prepare('SELECT 1 FROM desktop_session_links WHERE sessionId=?').get(existing!.id));
    const target=this.canonical(retainProject?originalProject:projectId??originalProject??this.fallbackProject(summary.cwd).id,'project');
    if(existing){
      // Native update timestamps are not a lifecycle version: overlapping detail
      // and directory reads can finish out of order with the same timestamp.
      const previous:SessionSummary|null=existing.summary?JSON.parse(existing.summary):null;
      const before=previous?.latestTurn,next=summary.latestTurn;
      let lifecycleAdvanced=false;
      if(before&&next){
        const ordered=Number.isSafeInteger(before.ordinal)&&Number.isSafeInteger(next.ordinal)&&before.ordinal!>=0&&next.ordinal!>=0;
        const older=ordered&&next.ordinal!<before.ordinal!;
        const beforeFinished=['completed','interrupted','failed'].includes(before.status);
        const nextFinished=['completed','interrupted','failed'].includes(next.status);
        const restarted=before.id===next.id&&beforeFinished&&next.status==='inProgress';
        lifecycleAdvanced=!older&&!restarted&&(ordered&&next.ordinal!>before.ordinal!||before.id===next.id&&!beforeFinished&&nextFinished);
        if(older||restarted)summary={...summary,latestTurn:before,state:before.status};
      }
      if(summary.updatedAt>=existing.updatedAt){
        const body=JSON.stringify(summary),archived=Number(summary.archived||!!existing.workspaceArchived);
        if(existing.projectId===target&&existing.title===summary.title&&existing.cwd===summary.cwd&&existing.archived===archived
          &&existing.updatedAt===summary.updatedAt&&existing.summary===body)return existing;
        this.db.prepare('UPDATE sessions SET projectId=?,title=?,cwd=?,archived=?,updatedAt=?,summary=? WHERE id=?').run(target,summary.title,summary.cwd,archived,summary.updatedAt,body,existing.id);
      }
      // A detail can read older index metadata and then a newer turn. Keep the
      // newer title/project/etc. while still accepting proven lifecycle progress.
      else if(lifecycleAdvanced)this.db.prepare('UPDATE sessions SET summary=? WHERE id=?').run(JSON.stringify({...previous,latestTurn:next,state:next!.status}),existing.id);
      return this.db.prepare('SELECT * FROM sessions WHERE id=?').get(existing.id) as unknown as SessionRow;
    }
    const value={id:randomUUID(),projectId:target,title:summary.title,cwd:summary.cwd,nativeThreadId:summary.id};
    this.db.prepare('INSERT INTO sessions(id,projectId,title,cwd,nativeThreadId,archived,updatedAt,summary) VALUES(?,?,?,?,?,?,?,?)').run(value.id,target,value.title,value.cwd,summary.id,Number(summary.archived),summary.updatedAt,JSON.stringify(summary));return value;
  }
  nativeSessionAffiliation(id:string):'room'|'ordinary'|null{
    const row=this.db.prepare("SELECT p.collaboration FROM sessions s JOIN projects p ON p.id=s.projectId WHERE s.nativeThreadId=? AND s.agent='codex'").get(id);
    return row?row.collaboration?'room':'ordinary':null;
  }
  createdNativeSession(id:string):boolean{
    return !!this.db.prepare("SELECT 1 FROM sessions WHERE nativeThreadId=? AND agent='codex' AND creationId IS NOT NULL").get(id);
  }
  hasNativeSession(id:string):boolean{return !!this.db.prepare('SELECT 1 FROM sessions WHERE nativeThreadId=?').get(id);}
  hasSidebarProject(key:string,native:string|null):boolean{return !!this.db.prepare('SELECT 1 FROM projects WHERE sourceKey=? OR (? IS NOT NULL AND nativeProjectId=?)').get(key,native,native);}
  completeImport(){this.db.prepare('UPDATE workspace_import_state SET completed=1 WHERE id=1').run();}
  /** Passive refresh never enrolls unknown projects or conversations. */
  refreshSidebar(sidebar:CodexSidebar){
    const sections=sidebar.sections.map(section=>{
      const known=(thread:SessionSummary)=>this.hasNativeSession(thread.id);
      const detached:SessionSummary[]=[];
      const projects=section.projects.flatMap(p=>{
        const {key,native}=sidebarProjectSource(p),threads=p.threads.filter(known);
        if(!this.hasSidebarProject(key,native)){detached.push(...threads);return [];}
        return [{...p,threads}];
      });
      return {...section,projects,threads:[...section.threads.filter(known),...detached]};
    });
    this.importSidebar({...sidebar,sections},{complete:false});
  }
  /** Explicit enrollment; callers must supply only the user's selected records. */
  importSidebar(sidebar:CodexSidebar,{complete=true,includeEmptyFallbacks=false,buildingId}:{complete?:boolean;includeEmptyFallbacks?:boolean;buildingId?:TownBuildingId}={}){
    this.importRooms(buildingId,complete,rooms=>{
      const assigned=new Set<string>();
      for(const section of sidebar.sections)for(const p of section.projects){
        const {native,key:source}=sidebarProjectSource(p);
        if(native&&p.nativeProjectId)this.reconcileProjectIdentity(p.id,native);
        const needsProject=includeEmptyFallbacks||p.source!=='workspace-fallback'||p.threads.some(thread=>{
          if(this.nativeSessionDeleted(thread.id))return false;
          const existing=this.db.prepare('SELECT projectId FROM sessions WHERE nativeThreadId=?').get(thread.id);
          return !existing||this.displayProjectId(String(existing.projectId))!==UNGROUPED_PROJECT_ID;
        });
        const own=needsProject?this.importProject(source,p.name,p.rootPaths,native):undefined;
        if(own)rooms.add(own.id);
        for(const thread of p.threads){
          assigned.add(thread.id);
          if(this.nativeSessionDeleted(thread.id))continue;
          const session=this.importSession(thread,own?.id);
          if(!own||session.projectId===own.id){rooms.add(session.projectId);continue;}
          // An explicitly linked session can belong to a different room. Only
          // move the selected project, and never add references on refresh.
          const links=this.db.prepare('SELECT projectId FROM desktop_session_links WHERE sessionId=?').all(session.id);
          if(!links.length)rooms.add(session.projectId);
          else if(complete&&!links.some(link=>link.projectId===own.id))
            this.linkCodexSession(randomUUID(),own.id,thread.title,thread.id,thread);
        }
      }
      for(const section of sidebar.sections)for(const thread of section.threads)if(!assigned.has(thread.id)&&!this.nativeSessionDeleted(thread.id))rooms.add(this.importSession(thread).projectId);
    });
  }
  /** All sources share the same atomic import, assignment and rollback rules. */
  importRooms(buildingId:TownBuildingId|undefined,complete:boolean,enroll:(rooms:Set<string>)=>void){
    this.transaction(()=>{
      const town=buildingId?this.townLayout():null,layout=town?.layout??emptyTownLayout(),rooms=new Set<string>();
      if(buildingId){
        const building=resolveTownBuildings(layout).find(b=>b.id===buildingId);
        if(!building||building.kind==='post-office'||buildingId===COLLABORATION_BUILDING_ID||buildingId===FUEL_BUILDING_ID)throw conflict('此建筑不能导入会话，请选择普通主题建筑。');
      }
      if(complete)this.completeImport();
      enroll(rooms);
      if(buildingId&&town&&rooms.size){
        for(const id of rooms){
          if(this.getProject(id)?.collaboration)throw conflict('协作房间不能通过导入移动到个人建筑。');
          if(this.displayProjectId(id)===UNGROUPED_PROJECT_ID)throw conflict('所选项目已移除，请先在项目中恢复后导入。');
        }
        const next={...layout,assignments:{...layout.assignments,...Object.fromEntries([...rooms].map(id=>[id,buildingId]))}};
        this.saveTownLayout(town.revision+1,next);
      }
    });
  }
  private nativeSessionDeleted(threadId:string):boolean{return !!this.db.prepare('SELECT 1 FROM native_session_deletions WHERE threadId=?').get(threadId);}
  isNativeSessionDeleted(threadId:string):boolean{return this.nativeSessionDeleted(threadId);}
  /** Only the local flag overlays fresh native reads. A stale native archive
   * must never overwrite evidence that the user restored the thread in Codex. */
  isNativeSessionArchived(threadId:string):boolean {
    return !!this.db.prepare('SELECT workspaceArchived FROM sessions WHERE nativeThreadId=?').get(threadId)?.workspaceArchived;
  }
  archivedServerSessionIds(){
    return new Set(this.db.prepare("SELECT id FROM sessions WHERE executionDriver='codex-server' AND archived=1").all().map(row=>String(row.id)));
  }
  setSessionArchived(expected:AppWorkspaceSession,archived:boolean){
    return this.transaction(()=>{
      const row=this.db.prepare('SELECT * FROM sessions WHERE id=? AND (published=1 OR nativeThreadId IS NOT NULL)').get(expected.id) as unknown as SessionRow|undefined;
      if(!row||row.agent!==expected.agent||row.nativeThreadId!==expected.nativeThreadId||
        (row.executionDriver??undefined)!==expected.executionDriver||row.projectId!==expected.projectId)
        throw conflict('会话绑定已改变，请刷新列表后重试。');
      if(row.agent==='deepseek')throw conflict('房间主会话不能归档。');
      const current=sessionFromRow(row);
      if(current.sourceArchived&&!archived)throw conflict('请先在 Codex 中恢复原会话。');
      if(current.archived===archived)return false;
      // Do not touch activity order, creation receipts, native history or room links.
      this.db.prepare('UPDATE sessions SET workspaceArchived=?,archived=? WHERE id=?').run(+archived,+archived,row.id);
      return true;
    });
  }
  // Never overwrite an existing alias on the first observation. Matching the
  // original again opts the room back into tracking subsequent title changes.
  observeAntigravityTitle(id:string,source:string,cwd:string,title:string){
    return this.transaction(()=>{
      const row=this.db.prepare(`SELECT title,antigravityTitle FROM sessions WHERE id=? AND agent='antigravity'
        AND published=1 AND archived=0 AND nativeThreadId IS NULL AND ${desktopSource}=? AND cwd=?`).get(id,source,cwd);
      if(!row||row.antigravityTitle===title)return;
      const follow=row.title===row.antigravityTitle;
      if(follow)this.writeWorkspaceTitle(id,title);
      this.db.prepare('UPDATE sessions SET antigravityTitle=? WHERE id=?').run(title,id);
      return this.managedSession(id);
    });
  }
  // Keep the summary and room title identical without changing the immutable
  // creation receipt, activity timestamp, project or original session binding.
  private writeWorkspaceTitle(id:string,title:string){
    this.db.prepare("UPDATE sessions SET title=?,summary=json_set(summary,'$.title',?) WHERE id=?").run(title,title,id);
  }
  renameWorkspaceSession(id:string,expectedTitle:string,title:string){
    this.transaction(()=>{
      const row=this.db.prepare('SELECT title,nativeThreadId FROM sessions WHERE id=? AND published=1').get(id);
      if(!row||row.nativeThreadId)throw conflict('会话绑定已改变，请刷新列表后重试。');
      if(row.title===title)return;
      if(row.title!==expectedTitle)throw conflict('名称已在其他窗口修改，请重新打开会话菜单。');
      this.writeWorkspaceTitle(id,title);
    });
  }
  renameNativeSession(threadId:string,title:string){
    this.transaction(()=>{
      const row=this.db.prepare('SELECT summary FROM sessions WHERE nativeThreadId=?').get(threadId);if(!row)return;
      const summary=row.summary?{...JSON.parse(String(row.summary)),title}:null;
      this.db.prepare('UPDATE sessions SET title=?,summary=?,updatedAt=MAX(updatedAt,?) WHERE nativeThreadId=?').run(title,summary?JSON.stringify(summary):null,new Date().toISOString(),threadId);
      const snapshot=this.savedSnapshot(threadId);
      if(snapshot)this.db.prepare('UPDATE snapshots SET detail=? WHERE threadId=?').run(JSON.stringify({...snapshot,session:{...snapshot.session,title}}),threadId);
    });
  }
  deleteNativeSession(threadId:string){
    this.changeMembership(()=>{
      this.db.prepare('INSERT OR IGNORE INTO native_session_deletions(threadId,deletedAt) VALUES(?,?)').run(threadId,new Date().toISOString());
      // Forget display metadata but retain the used request IDs as tombstones.
      this.db.prepare("UPDATE desktop_session_links SET title='' WHERE sessionId IN (SELECT id FROM sessions WHERE nativeThreadId=?)").run(threadId);
      this.db.prepare('DELETE FROM sessions WHERE nativeThreadId=?').run(threadId);
      for(const table of ['snapshots','messages','history_pages','history_boundaries','workspace_observations'])this.db.prepare(`DELETE FROM ${table} WHERE threadId=?`).run(threadId);
    });
  }
  /** Small durable watermarks keep polling freshness separate from large content rows. */
  private observe(threadId:string,kind:'message'|'snapshot',keys:string[][],observedAt:string){
    if(!keys.length)return;
    this.db.prepare(`INSERT INTO workspace_observations(threadId,kind,turnId,itemId,observedAt)
      SELECT ?,?,json_extract(value,'$[0]'),json_extract(value,'$[1]'),? FROM json_each(?) WHERE 1
      ON CONFLICT(threadId,kind,turnId,itemId) DO UPDATE SET observedAt=excluded.observedAt
      WHERE excluded.observedAt>workspace_observations.observedAt`).run(threadId,kind,observedAt,JSON.stringify(keys));
  }
  private saveItems(threadId:string,items:SessionItem[],observedAt:string){
    if(!items.length)return;
    const previous=this.db.prepare(`SELECT m.revision,m.body=? AS same,MAX(m.observedAt,COALESCE(o.observedAt,'')) AS observedAt
      FROM messages m LEFT JOIN workspace_observations o
      ON o.threadId=m.threadId AND o.kind='message' AND o.turnId=m.turnId AND o.itemId=m.itemId
      WHERE m.threadId=? AND m.turnId=? AND m.itemId=?`);
    const write=this.db.prepare(`INSERT INTO messages(threadId,turnId,itemId,revision,observedAt,body) VALUES(?,?,?,?,?,?)
      ON CONFLICT(threadId,turnId,itemId) DO UPDATE SET revision=excluded.revision,observedAt=excluded.observedAt,body=excluded.body`);
    const observations:string[][]=[];
    for(const item of items){
      const turnId=item.turnId??'',revision=item.revision??0,body=JSON.stringify(item);
      const old=previous.get(body,threadId,turnId,item.id);
      if(old&&(revision<Number(old.revision)||observedAt<String(old.observedAt)))continue;
      if(old?.same){if(observedAt>String(old.observedAt))observations.push([turnId,item.id]);}
      else write.run(threadId,turnId,item.id,revision,observedAt,body);
    }
    this.observe(threadId,'message',observations,observedAt);
  }
  captureKnown(detail:SessionDetail){if(this.hasNativeSession(detail.session.id))this.capture(detail);}
  capture(detail:SessionDetail){
    if(detail.session.provider!=='codex'||this.nativeSessionDeleted(detail.session.id)||detail.coverage==='unknown'&&detail.totalItems===null&&!detail.items.length)return;
    this.transaction(()=>{
      // Conversation adapters carry lifecycle on the detail, while sidebar summaries
      // carry it on the session. Both refresh paths must publish the same turn.
      const latestTurn=detail.latestTurn===undefined?detail.session.latestTurn:detail.latestTurn;
      const session=this.importSession({...detail.session,latestTurn});this.saveItems(detail.session.id,detail.items,detail.observedAt);
      const saved={...detail,session:{...detail.session,title:session.title}};
      const previous=this.db.prepare(`SELECT s.observedAt AS storedAt,MAX(s.observedAt,COALESCE(o.observedAt,'')) AS latest
        FROM snapshots s LEFT JOIN workspace_observations o ON o.threadId=s.threadId AND o.kind='snapshot' AND o.turnId='' AND o.itemId=''
        WHERE s.threadId=?`).get(detail.session.id);
      if(previous&&detail.observedAt<String(previous.latest))return;
      // Compare the stored bytes in SQLite. Only the observation time can change on an idle poll.
      const comparable=JSON.stringify({...saved,observedAt:previous?.storedAt??saved.observedAt});
      if(previous&&this.db.prepare('SELECT 1 FROM snapshots WHERE threadId=? AND detail=?').get(detail.session.id,comparable)){
        if(detail.observedAt>String(previous.latest))this.observe(detail.session.id,'snapshot',[['','']],detail.observedAt);
      }else this.db.prepare(`INSERT INTO snapshots(threadId,observedAt,detail) VALUES(?,?,?) ON CONFLICT(threadId) DO UPDATE SET observedAt=excluded.observedAt,detail=excluded.detail`).run(detail.session.id,detail.observedAt,previous?JSON.stringify(saved):comparable);
    });
  }
  capturePage(page:SessionHistoryPage,before?:string){
    if(this.nativeSessionDeleted(page.threadId))return;
    this.transaction(()=>{
      this.saveItems(page.threadId,page.items,page.observedAt);
      if(before)this.db.prepare('INSERT INTO history_boundaries(threadId,beforeCursor,body) VALUES(?,?,?) ON CONFLICT(threadId,beforeCursor) DO UPDATE SET body=excluded.body').run(page.threadId,before,JSON.stringify(page));
      const key=createHash('sha256').update(JSON.stringify([page.items.map(item=>[item.turnId??'',item.id]),page.nextCursor])).digest('hex');
      this.db.prepare(`INSERT INTO history_pages(threadId,pageKey,observedAt,body) VALUES(?,?,?,?) ON CONFLICT(threadId,pageKey) DO UPDATE SET observedAt=excluded.observedAt,body=excluded.body WHERE excluded.observedAt>=history_pages.observedAt`).run(page.threadId,key,page.observedAt,JSON.stringify(page));
    });
  }
  savedPage(threadId:string,before:string):SessionHistoryPage|null{const row=this.db.prepare('SELECT body FROM history_boundaries WHERE threadId=? AND beforeCursor=?').get(threadId,before);return row?JSON.parse(String(row.body)) as SessionHistoryPage:null;}
  savedPageReference(threadId:string,reference:string):SessionHistoryPage|null{
    const row=this.db.prepare('SELECT beforeCursor,body FROM history_boundaries WHERE threadId=?').all(threadId).find(row=>createHash('sha256').update(JSON.stringify(String(row.beforeCursor))).digest('hex')===reference);
    return row?JSON.parse(String(row.body)) as SessionHistoryPage:null;
  }
  /** One source at a time; search never materializes every saved page. */
  savedSearchSource(threadId:string,index:number):{key:string;value:SessionDetail|SessionHistoryPage}|null {
    if(index===0){const value=this.savedSnapshot(threadId);return value?{key:'snapshot',value}:null;}
    const row=this.db.prepare('SELECT beforeCursor,body FROM history_boundaries WHERE threadId=? ORDER BY rowid DESC LIMIT 1 OFFSET ?').get(threadId,index-1);
    return row?{key:createHash('sha256').update(JSON.stringify(String(row.beforeCursor))).digest('hex'),value:JSON.parse(String(row.body)) as SessionHistoryPage}:null;
  }
  savedPages(threadId:string):SessionHistoryPage[]{return this.db.prepare('SELECT body FROM history_pages WHERE threadId=? ORDER BY rowid').all(threadId).map(row=>JSON.parse(String(row.body)) as SessionHistoryPage);}
  savedMessages(threadId:string):SessionItem[]{return this.db.prepare('SELECT body FROM messages WHERE threadId=? ORDER BY rowid').all(threadId).map(row=>JSON.parse(String(row.body)) as SessionItem);}
  savedSnapshot(threadId:string):SessionDetail|null{
    const row=this.db.prepare(`SELECT s.detail,MAX(s.observedAt,COALESCE(o.observedAt,'')) AS observedAt FROM snapshots s
      LEFT JOIN workspace_observations o ON o.threadId=s.threadId AND o.kind='snapshot' AND o.turnId='' AND o.itemId='' WHERE s.threadId=?`).get(threadId);
    return row?{...JSON.parse(String(row.detail)) as SessionDetail,observedAt:String(row.observedAt)}:null;
  }
  settings(threadId:string):AgentSessionSettings{
    const row=this.db.prepare('SELECT * FROM sessions WHERE nativeThreadId=?').get(threadId) as unknown as SessionRow|undefined;
    if(!row)throw Object.assign(new Error('会话尚未建立 Agent 映射。'),{status:404});
    return {threadId,sessionId:row.id,projectId:row.projectId,title:row.title,agent:row.agent,collaboration:row.collaboration,revision:row.revision,collaborationConnected:false,
      agents:importAgents.map(id=>({id,name:sessionAgents[id].label,available:id==='codex',...(id==='codex'?{}:{reason:'请在新建会话时选择 '+sessionAgents[id].name})}))};
  }
  updateSettings(threadId:string,input:AgentSessionSettingsUpdate):AgentSessionSettings{
    const value=agentSettingsUpdateSchema.parse(input);
    return this.transaction(()=>{
      const before=this.settings(threadId);
      if(before.revision!==value.revision)throw conflict();
      if(this.db.prepare('SELECT archived FROM sessions WHERE nativeThreadId=?').get(threadId)?.archived)throw conflict('已归档会话不能修改设置。');
      if(value.agent&&!before.agents.some(agent=>agent.id===value.agent&&agent.available))throw conflict('请在新建会话时选择 '+sessionAgents[value.agent].name+'。原会话设置未改变。');
      const agent=value.agent??before.agent,collaboration=value.collaboration??before.collaboration;
      if(agent!==before.agent||collaboration!==before.collaboration)this.db.prepare('UPDATE sessions SET agent=?,collaboration=?,revision=revision+1 WHERE nativeThreadId=?').run(agent,collaboration,threadId);
      return this.settings(threadId);
    });
  }
}
