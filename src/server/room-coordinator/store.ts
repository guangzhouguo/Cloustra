import {noteHeading} from './source-subjects.js';
import {recordsDetails,terms,type RoomFact} from './matcher.js';
import {SuperStore} from '../orchestration/superagent/store.js';
import type {RoomReplyContext,SessionItem} from '../../shared/types.js';
import {defaultExecutionSessionLimit,type RoomMessage,type RoomRecord,type RoomTask} from '../../shared/room-coordinator.js';
export const roomError=(message:string,status=409)=>Object.assign(Error(message),{status});
type RoomEffect=ReturnType<SuperStore['effects']>[number];
export class RoomStore extends SuperStore {
 private ended=false;
 constructor(directory:string){super(directory);this.db.exec(`
  CREATE TABLE IF NOT EXISTS room_coordinators(sessionId TEXT PRIMARY KEY,projectId TEXT NOT NULL UNIQUE,body TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS room_messages(seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT NOT NULL UNIQUE,sessionId TEXT NOT NULL,role TEXT NOT NULL,text TEXT NOT NULL,taskId TEXT,at TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS room_messages_session ON room_messages(sessionId,seq);`);
  this.db.exec(`CREATE TABLE IF NOT EXISTS room_memory(seq INTEGER PRIMARY KEY,roomId TEXT NOT NULL,taskId TEXT NOT NULL,messageId TEXT NOT NULL UNIQUE,tokens TEXT NOT NULL);
   CREATE INDEX IF NOT EXISTS room_memory_room ON room_memory(roomId,seq);
   CREATE VIRTUAL TABLE IF NOT EXISTS room_memory_search USING fts5(tokens,content='room_memory',content_rowid='seq');`);
  this.db.exec(`CREATE TABLE IF NOT EXISTS room_reply_sources(
   requestId TEXT PRIMARY KEY,roomId TEXT NOT NULL,sourceId TEXT NOT NULL,taskId TEXT NOT NULL,
   workerId TEXT NOT NULL,threadId TEXT NOT NULL,title TEXT NOT NULL,excerpts TEXT NOT NULL);
   CREATE INDEX IF NOT EXISTS room_reply_worker ON room_reply_sources(roomId,workerId,threadId);`);
  this.db.exec(`CREATE TABLE IF NOT EXISTS room_source_notes(seq INTEGER PRIMARY KEY,roomId TEXT NOT NULL,topic TEXT NOT NULL);
   CREATE INDEX IF NOT EXISTS room_notes_by_topic ON room_source_notes(roomId,topic,seq);
   CREATE INDEX IF NOT EXISTS room_notes_by_room ON room_source_notes(roomId,seq);`);
  const memoryColumns=this.db.prepare('PRAGMA table_info(room_memory)').all();
  if(!memoryColumns.some(c=>c.name==='topicId'))this.atomic(()=>{
   this.db.exec(`ALTER TABLE room_memory ADD COLUMN topicId TEXT;
    CREATE INDEX IF NOT EXISTS room_memory_task ON room_memory(roomId,taskId,seq);
    UPDATE room_memory AS m SET topicId=(SELECT r.messageId FROM room_memory r
     WHERE r.roomId=m.roomId AND r.taskId=m.taskId ORDER BY r.seq LIMIT 1);`);
  });
  this.db.exec('CREATE INDEX IF NOT EXISTS room_memory_topic ON room_memory(roomId,topicId,seq)');
  const columns=this.db.prepare('PRAGMA table_info(room_messages)').all().map(c=>c.name);
  if(!columns.includes('assistantPhase'))this.db.exec('ALTER TABLE room_messages ADD COLUMN assistantPhase TEXT');
  if(!columns.includes('hidden'))this.db.exec('ALTER TABLE room_messages ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0');
 }
 remember(task:RoomTask,message:RoomMessage,topicId?:string){
  if(message.role!=='user'||message.sessionId!==task.roomId)throw roomError('任务原文归属不匹配。');
  const tokens=terms(message.text.slice(0,4000)).join(' ');
  const inserted=this.db.prepare('INSERT OR IGNORE INTO room_memory(seq,roomId,taskId,messageId,tokens,topicId) VALUES(?,?,?,?,?,COALESCE(?,(SELECT topicId FROM room_memory WHERE roomId=? AND messageId=?),?))').run(message.seq,task.roomId,task.id,message.id,tokens,topicId??null,task.roomId,task.sourceMessageId??message.id,task.sourceMessageId??message.id);
  if(inserted.changes){
   this.db.prepare('INSERT INTO room_memory_search(rowid,tokens) VALUES(?,?)').run(message.seq,tokens);
   this.indexSourceNote(task.roomId,message.seq,message.text);
  }
 }
 private indexSourceNote(roomId:string,seq:number,text:string){
  if(recordsDetails(text))this.db.prepare('INSERT OR IGNORE INTO room_source_notes VALUES(?,?,?)').run(seq,roomId,noteHeading(text).slice(0,2));
 }
 private indexEarlierNotes(roomId:string){
  const cursor=this.get<number>('room-source-note-cursor',roomId)??0;
  const rows=this.db.prepare('SELECT m.seq,substr(s.text,1,480) AS text FROM room_memory m JOIN room_messages s ON s.seq=m.seq WHERE m.roomId=? AND m.seq>? ORDER BY m.seq LIMIT 96').all(roomId,cursor);
  if(rows.length)this.atomic(()=>{
   for(const row of rows)this.indexSourceNote(roomId,Number(row.seq),String(row.text));
   this.set('room-source-note-cursor',roomId,Number(rows.at(-1)!.seq));
  });
 }
 memories(roomId:string,text:string,tasks:RoomTask[],allowed:Set<string>):RoomFact[]{
  if(!allowed.size)return [];
  this.indexEarlierNotes(roomId);
  const workers=new Map(tasks.map(t=>[t.id,t.appSessionId]));
  const eligible=JSON.stringify(tasks.filter(t=>t.appSessionId&&allowed.has(t.appSessionId)).map(t=>t.id));
  const scope='m.roomId=? AND m.taskId IN (SELECT value FROM json_each(?)) ';
  const words=terms(text).slice(0,32);
  const query=words.map(w=>'"'+w.replaceAll('"','""')+'"').join(' OR ');
  const select='SELECT m.seq,m.messageId,m.taskId,m.topicId,substr(s.text,1,480) AS text FROM room_memory m JOIN room_messages s ON s.seq=m.seq ';
  const hits=query?this.db.prepare(select+'JOIN room_memory_search f ON f.rowid=m.seq WHERE '+scope+'AND room_memory_search MATCH ? ORDER BY rank LIMIT 48').all(roomId,eligible,query):[];
  const recent=this.db.prepare(select+'WHERE '+scope+'ORDER BY m.seq DESC LIMIT 32').all(roomId,eligible);
  const subjects=[...new Set(hits.filter(row=>recordsDetails(String(row.text))).map(row=>noteHeading(String(row.text)).slice(0,2)).filter(Boolean))].slice(0,8);
  const noteSelect=select+'JOIN room_source_notes n ON n.seq=m.seq WHERE '+scope;
  const linked=subjects.length?this.db.prepare(noteSelect+'AND n.topic IN (SELECT value FROM json_each(?)) ORDER BY n.seq DESC LIMIT 40').all(roomId,eligible,JSON.stringify(subjects)):[];
  const notes=this.db.prepare(noteSelect+'ORDER BY n.seq DESC LIMIT 48').all(roomId,eligible);
  const rows=[...hits,...recent,...linked,...notes];
  const roots=[...new Set(rows.filter(r=>r.topicId&&r.topicId!==r.messageId).map(r=>String(r.topicId)))];
  if(roots.length)rows.push(...this.db.prepare(select+'WHERE '+scope+'AND m.messageId IN (SELECT value FROM json_each(?))').all(roomId,eligible,JSON.stringify(roots)));
  // A correction can omit the original name entirely. Walk the stored topic
  // edge after retrieval instead of requiring another text or vector match.
  const topics=[...new Set([...hits,...linked,...recent].map(row=>row.topicId).filter(Boolean))].slice(0,12);
  const revisions=this.db.prepare(noteSelect+'AND m.topicId=? AND m.messageId<>m.topicId ORDER BY m.seq DESC LIMIT 4');
  for(const topic of topics)rows.push(...revisions.all(roomId,eligible,topic));
  const facts=new Map<string,RoomFact>();
  for(const row of rows){
   const sessionId=workers.get(String(row.taskId)),messageId=String(row.messageId);
   if(sessionId&&allowed.has(sessionId))facts.set(messageId,{sessionId,messageId,text:String(row.text),sourceSeq:Number(row.seq),...(row.topicId?{topicId:String(row.topicId)}:{})});
  }
  return [...facts.values()];
 }
 mirror(sessionId:string,id:string,taskId:string,text:string,phase:'commentary'|'final'){
  const old=this.message(id);
  if(old&&(old.sessionId!==sessionId||old.role!=='assistant'||old.taskId!==taskId))throw roomError('执行回复归属不匹配。');
  if(!old)this.append(sessionId,{id,taskId,text,role:'assistant'});
  if(!old||old.text!==text||old.assistantPhase!==phase){
   this.db.prepare('UPDATE room_messages SET text=?,assistantPhase=? WHERE sessionId=? AND id=?').run(text,phase,sessionId,id);
   if(old){const room=this.room(sessionId);this.update(sessionId,room.revision,{});}
  }
 }


 saveReplySource(task:RoomTask,source:RoomMessage,title:string,excerpts:RoomReplyContext['excerpts']){
  if(!task.appSessionId||!task.nativeThreadId||source.sessionId!==task.roomId||source.role!=='user')throw roomError('执行回合与原问题归属不匹配。');
  this.db.prepare('INSERT OR IGNORE INTO room_reply_sources(requestId,roomId,sourceId,taskId,workerId,threadId,title,excerpts) VALUES(?,?,?,?,?,?,?,?)')
   .run(task.requestId,task.roomId,source.id,task.id,task.appSessionId,task.nativeThreadId,title,JSON.stringify(excerpts));
 }
 previousExchange(task:RoomTask):RoomReplyContext['excerpts'] {
  if(!task.appSessionId||!task.nativeThreadId)return [];
  const prior=this.db.prepare(`SELECT s.requestId,s.title,s.taskId,q.id,q.text FROM room_reply_sources s JOIN room_messages q ON q.id=s.sourceId AND q.sessionId=s.roomId
   WHERE s.roomId=? AND s.workerId=? AND s.threadId=? AND s.requestId<>? ORDER BY s.rowid DESC LIMIT 1`).get(task.roomId,task.appSessionId,task.nativeThreadId,task.requestId);
  if(!prior)return [];
  const final=this.db.prepare("SELECT id,text FROM room_messages WHERE sessionId=? AND taskId=? AND id GLOB ? AND assistantPhase='final' AND hidden=0 ORDER BY seq DESC LIMIT 1")
   .get(task.roomId,prior.taskId,'worker:'+prior.requestId+':*');
  return [{id:String(prior.id),sourceTitle:String(prior.title),role:'user',text:String(prior.text)},...(final?[{id:String(final.id),sourceTitle:String(prior.title),role:'assistant' as const,text:String(final.text)}]:[])];
 }
 sessionItems(roomId:string,messages:RoomMessage[]):SessionItem[] {
  const workerRequest=(m:RoomMessage)=>m.role==='assistant'&&m.id.startsWith('worker:')?m.id.split(':',3)[1]:null;
  const requestIds=[...new Set(messages.map(workerRequest).filter(Boolean))];
  const sources=new Map<string,RoomReplyContext>();
  if(requestIds.length){
   const rows=this.db.prepare(`SELECT s.*,m.text,m.at,m.seq FROM room_reply_sources s JOIN room_messages m ON m.id=s.sourceId AND m.sessionId=s.roomId
    WHERE s.roomId=? AND s.requestId IN (SELECT value FROM json_each(?)) AND m.role='user'`).all(roomId,JSON.stringify(requestIds));
   for(const row of rows)sources.set(String(row.requestId),{sourceMessageId:String(row.sourceId),sourceQuestion:String(row.text),sourceAt:String(row.at),sourceSeq:Number(row.seq),taskId:String(row.taskId),appSessionId:String(row.workerId),executorTitle:String(row.title),excerpts:JSON.parse(String(row.excerpts))});
  }
  return messages.map(message=>{
   const context=sources.get(workerRequest(message)??'');
   return {id:message.id,role:message.role,text:message.text,kind:message.role==='user'?'userMessage':'agentMessage',
    timestamp:message.at,revision:message.seq,assistantPhase:message.assistantPhase??undefined,...message.role==='user'?{clientRequestId:message.id}:{},
    ...context&&message.sessionId===roomId&&context.taskId===message.taskId?{roomReplyContext:context}:{}};
  });
 }
 finishWorkerReplies(sessionId:string,taskId:string,requestId:string,visible:Set<string>){
  const rows=this.db.prepare("SELECT seq,id FROM room_messages WHERE sessionId=? AND taskId=? AND hidden=0 AND id GLOB ? ORDER BY seq").all(sessionId,taskId,'worker:'+requestId+':*');
  const hide=this.db.prepare("UPDATE room_messages SET hidden=1 WHERE sessionId=? AND taskId=? AND id=?");
  const slots:number[]=[];
  const original=new Map<string,number>();
  for(const row of rows){
   const id=String(row.id),seq=Number(row.seq);
   if(visible.has(id)){slots.push(seq);original.set(id,seq);}
   else hide.run(sessionId,taskId,id);
  }
  // A complete snapshot may insert an earlier reply after the last one already streamed.
  // Reorder only the positions occupied by this turn, keeping all other conversation rows in place.
  const moves=[...visible].map((id,index)=>({from:original.get(id)!,to:slots[index]})).filter(m=>m.from!==m.to);
  if(!moves.length)return;
  const move=this.db.prepare('UPDATE room_messages SET seq=? WHERE sessionId=? AND seq=?');
  for(const {from} of moves)move.run(-from,sessionId,from);
  for(const {from,to} of moves)move.run(to,sessionId,-from);
 }

 ensure(projectId:string,mainSessionId:string):RoomRecord {
  return this.atomic(()=>{const old=this.db.prepare('SELECT body FROM room_coordinators WHERE projectId=? OR sessionId=?').get(projectId,mainSessionId);if(old){const r=JSON.parse(String(old.body)) as RoomRecord;if(r.projectId!==projectId||r.mainSessionId!==mainSessionId)throw roomError('主会话归属不匹配。');return {executionSessionLimit:defaultExecutionSessionLimit,...r};}
   const value:RoomRecord={executionSessionLimit:defaultExecutionSessionLimit,projectId,mainSessionId,revision:0,controlRevision:0,brief:'',connectionRevision:null,status:'idle',error:'',updatedAt:new Date().toISOString()};this.db.prepare('INSERT INTO room_coordinators VALUES(?,?,?)').run(mainSessionId,projectId,JSON.stringify(value));return value;});
 }
 room(id:string):RoomRecord {const row=this.db.prepare('SELECT body FROM room_coordinators WHERE sessionId=?').get(id);if(!row)throw roomError('房间主会话不存在。',404);return {executionSessionLimit:defaultExecutionSessionLimit,...JSON.parse(String(row.body))};}
 rooms():RoomRecord[]{return this.db.prepare('SELECT body FROM room_coordinators').all().map(row=>JSON.parse(String(row.body)));}
 update(id:string,revision:number,patch:Partial<Pick<RoomRecord,'brief'|'status'|'error'|'connectionRevision'|'controlRevision'|'executionSessionLimit'>>):RoomRecord {
  return this.atomic(()=>{const current=this.room(id);if(current.revision!==revision)throw roomError('房间状态已变化，请刷新。');const next={...current,...patch,revision:revision+1,updatedAt:new Date().toISOString()};this.db.prepare('UPDATE room_coordinators SET body=? WHERE sessionId=?').run(JSON.stringify(next),id);return next;});
 }
 append(sessionId:string,input:Pick<RoomMessage,'id'|'role'|'text'|'taskId'>):RoomMessage {
  return this.atomic(()=>{const room=this.room(sessionId),old=this.db.prepare('SELECT * FROM room_messages WHERE id=?').get(input.id) as unknown as RoomMessage|undefined;
   if(old){if(old.sessionId!==sessionId||old.role!==input.role||old.text!==input.text||old.taskId!==input.taskId)throw roomError('消息编号已被不同内容使用。');return old;}
   const at=new Date().toISOString(),row=this.db.prepare('INSERT INTO room_messages(id,sessionId,role,text,taskId,at) VALUES(?,?,?,?,?,?) RETURNING *').get(input.id,sessionId,input.role,input.text,input.taskId,at);this.update(sessionId,room.revision,{});return row as unknown as RoomMessage;});
 }
 messages(sessionId:string,before=Number.MAX_SAFE_INTEGER,limit=100):RoomMessage[]{this.room(sessionId);return (this.db.prepare('SELECT * FROM room_messages WHERE sessionId=? AND hidden=0 AND seq<? ORDER BY seq DESC LIMIT ?').all(sessionId,before,limit) as unknown as RoomMessage[]).reverse();}
 message(id:string):RoomMessage|undefined{return this.db.prepare('SELECT * FROM room_messages WHERE id=?').get(id) as unknown as RoomMessage|undefined;}
 countMessages(id:string):number{this.room(id);return Number(this.db.prepare('SELECT COUNT(*) AS n FROM room_messages WHERE sessionId=? AND hidden=0').get(id)!.n);}
 messagesAfter(sessionId:string,after:number,through:number,limit=40):RoomMessage[]{this.room(sessionId);return this.db.prepare('SELECT * FROM room_messages WHERE sessionId=? AND hidden=0 AND seq>? AND seq<=? ORDER BY seq LIMIT ?').all(sessionId,after,through,limit) as unknown as RoomMessage[];}
 requestsAfter(sessionId:string,seq:number,firstOnly=false):RoomMessage[]{
  const requests=this.db.prepare("SELECT * FROM room_messages WHERE sessionId=? AND seq>? AND role='user' ORDER BY seq LIMIT ?").all(sessionId,seq,firstOnly?1:41) as unknown as RoomMessage[];
  if(requests.length>40)throw roomError('后续要求较多，无法安全复核这条请求。原文已保留。',413);
  return requests;
 }
 pendingRequests(sessionId:string):number {
  return Number(this.db.prepare("SELECT count(*) AS n FROM room_messages m JOIN effects e ON e.id=m.id AND e.kind='route' WHERE m.sessionId=?").get(sessionId)!.n);
 }
 failedRequests(sessionId:string):number {
  return Number(this.db.prepare("SELECT count(*) AS n FROM room_messages m JOIN records r ON r.id=m.id AND r.kind='failed-effect' WHERE m.sessionId=?").get(sessionId)!.n);
 }
 routeEffects():RoomEffect[]{
  return this.db.prepare("SELECT e.* FROM effects e LEFT JOIN room_messages m ON m.id=e.id AND e.kind='route' WHERE e.kind IN ('route','result') AND e.due<=? ORDER BY e.kind='result',m.seq IS NULL,m.seq,e.rowid").all(Date.now()) as unknown as RoomEffect[];
 }
 executionEffects(authorizedRooms:string[]):RoomEffect[]{
  if(!authorizedRooms.length)return [];
  return this.db.prepare(`SELECT e.* FROM effects e JOIN records t ON t.kind='room-task' AND t.id=e.id
    WHERE e.kind IN ('stop','wake') AND e.due<=?
      AND json_extract(t.body,'$.roomId') IN (SELECT value FROM json_each(?))
    ORDER BY e.kind='stop' DESC,e.rowid LIMIT 50`).all(Date.now(),JSON.stringify(authorizedRooms)) as unknown as RoomEffect[];
 }
 waitForExecutor(effect:RoomEffect){
  this.db.prepare('UPDATE effects SET due=? WHERE kind=? AND id=? AND generation=?').run(Date.now()+2000,effect.kind,effect.id,effect.generation);
 }
 hasUncoveredUser(id:string,after:number,through:number,included:Set<string>):boolean {return this.db.prepare("SELECT id FROM room_messages WHERE sessionId=? AND role='user' AND seq>? AND seq<=?").all(id,after,through).some(row=>!included.has(String(row.id)));}
 roomTasks(id:string):RoomTask[]{this.room(id);return this.list<RoomTask>('room-task').filter(t=>t.roomId===id);}
 task(id:string,roomId?:string):RoomTask {const t=this.get<RoomTask>('room-task',id);if(!t||roomId&&t.roomId!==roomId)throw roomError('此房间没有该任务。',404);return t;}
 saveTask(task:RoomTask){this.room(task.roomId);this.set('room-task',task.id,{...task,updatedAt:new Date().toISOString()});}
 override close(){if(!this.ended){this.ended=true;super.close();}}
}
