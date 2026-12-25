import type {RoomStore} from './store.js';
import {terms,type Encode,type RoomFact} from './matcher.js';
import type {AppWorkspaceSession} from '../../shared/agent-workspace.js';
import {roomWorkerThread} from './context.js';
import {setImmediate as yieldToEventLoop} from 'node:timers/promises';

export interface HistoryPage {items:Array<{id:string;text:string}>;next:string|null}
interface Cursor {thread:string;before:string|null;checked:number}
// Scope before limiting candidates, so excluded workers and replaced threads
// cannot crowd current history out of either retrieval path.
const allowedHistory="(h.worker,h.thread) IN (SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]') FROM json_each(?))";
function vectorKey(vector:number[]){
  // Four independent bands of pairwise comparisons allow indexed approximate lookup.
  return [0,1,2,3].map(band=>{
   let bits=0;
   for(let bit=0;bit<10;bit++){
    const offset=(band*10+bit)*17;
    bits=(bits<<1)|Number(vector[offset%vector.length]>vector[(offset*13+127)%vector.length]);
   }
   return bits;
  });
}
function quantize(vector:number[]){
 let peak=0;for(const v of vector)peak=Math.max(peak,Math.abs(v));
 return Int8Array.from(vector,v=>peak?Math.round(127*v/peak):0);
}
export class RoomHistoryIndex {
 constructor(private store:RoomStore){
  store.db.exec("CREATE VIRTUAL TABLE IF NOT EXISTS room_worker_history USING fts5(room UNINDEXED,worker UNINDEXED,thread UNINDEXED,message UNINDEXED,snippet UNINDEXED,tokens); CREATE TABLE IF NOT EXISTS room_history_ids(id INTEGER PRIMARY KEY,room TEXT,worker TEXT,thread TEXT,message TEXT,UNIQUE(room,worker,thread,message));");
  store.db.exec('CREATE TABLE IF NOT EXISTS room_history_vectors(id INTEGER PRIMARY KEY, room TEXT,dim INTEGER,b0 INTEGER,b1 INTEGER,b2 INTEGER,b3 INTEGER,vec BLOB)');
  for(let i=0;i<4;i++)store.db.exec('CREATE INDEX IF NOT EXISTS room_history_b'+i+' ON room_history_vectors(room,dim,b'+i+')');
 }
 async similar(room:string,text:string,sessions:AppWorkspaceSession[],encode:Encode,signal:AbortSignal):Promise<RoomFact[]>{
  signal.throwIfAborted();
  if(!this.store.db.prepare('SELECT 1 FROM room_history_vectors WHERE room=? LIMIT 1').get(room))return [];
  const [vector]=await encode([text],signal);if(!vector?.length)return [];
  const allowed=new Map(sessions.map(s=>[s.id,roomWorkerThread(s)])),q=quantize(vector);
  const found:Array<{score:number;id:number;fact:RoomFact}>=[];
  // Some local models concentrate in a few buckets. Score all matching rows
  // before taking the best 16, rather than discarding old exact matches by age.
  // The OR returns each row once; iteration keeps the result memory bounded.
  const rows=this.store.db.prepare('SELECT v.id,h.worker,h.thread,h.message,h.snippet,v.vec FROM room_history_vectors v JOIN room_worker_history h ON h.rowid=v.id WHERE v.room=? AND dim=? AND (b0=? OR b1=? OR b2=? OR b3=?)').iterate(room,vector.length,...vectorKey(vector));
  let checked=0;
  for(const row of rows){
   if(++checked%256===0)await yieldToEventLoop();
   signal.throwIfAborted();
   const sessionId=String(row.worker),messageId=String(row.message);
   if(allowed.get(sessionId)!==row.thread)continue;
   const bytes=row.vec as Uint8Array,v=new Int8Array(bytes.buffer,bytes.byteOffset,bytes.byteLength);
   let ab=0,aa=0,bb=0;for(let i=0;i<q.length;i++){ab+=q[i]*v[i];aa+=q[i]*q[i];bb+=v[i]*v[i];}
   if(!aa||!bb)continue;
   const score=ab/Math.sqrt(aa*bb),id=Number(row.id),last=found[15];
   if(last&&(score<last.score||score===last.score&&id<=last.id))continue;
   found.push({score,id,fact:{sessionId,messageId,text:String(row.snippet)}});
   found.sort((a,b)=>b.score-a.score||b.id-a.id);if(found.length>16)found.pop();
  }
  return found.map(r=>r.fact);
 }
 cursor(room:string,s:AppWorkspaceSession){
  const current=this.store.get<Cursor>('room-history-cursor',room+':'+s.id);
  return current?.thread===roomWorkerThread(s)?current:undefined;
 }
 fact(room:string,s:AppWorkspaceSession,messageId:string):RoomFact|null{
  const row=this.store.db.prepare('SELECT snippet FROM room_worker_history WHERE room=? AND worker=? AND thread=? AND message=?').get(room,s.id,roomWorkerThread(s),messageId);
  return row?{sessionId:s.id,messageId,text:String(row.snippet)}:null;
 }
 save(room:string,s:AppWorkspaceSession,page:HistoryPage,vectors:Array<number[]|null>=[]){
  const thread=roomWorkerThread(s)!;
  this.store.atomic(()=>{
   for(const [position,item] of page.items.entries()){
    const key=[room,s.id,thread,item.id];
    this.store.db.prepare('INSERT OR IGNORE INTO room_history_ids(room,worker,thread,message) VALUES(?,?,?,?)').run(...key);
    const {id}=this.store.db.prepare('SELECT id FROM room_history_ids WHERE room=? AND worker=? AND thread=? AND message=?').get(...key)!;
    this.store.db.prepare('DELETE FROM room_worker_history WHERE rowid=?').run(id);
    this.store.db.prepare('DELETE FROM room_history_vectors WHERE id=?').run(id);
    const vector=vectors[position];
    if(vector?.length&&item.text)this.store.db.prepare('INSERT INTO room_history_vectors VALUES(?,?,?,?,?,?,?,?)').run(id,room,vector.length,...vectorKey(vector),Buffer.from(quantize(vector).buffer));
    if(item.text)this.store.db.prepare('INSERT INTO room_worker_history(rowid,room,worker,thread,message,snippet,tokens) VALUES(?,?,?,?,?,?,?)').run(id,...key,item.text.slice(0,480),terms(item.text.slice(0,480)).join(' '));
   }
   this.store.set('room-history-cursor',room+':'+s.id,{thread,before:page.next,checked:Date.now()});
  });
 }
 find(room:string,text:string,sessions:AppWorkspaceSession[]):RoomFact[]{
  const query=terms(text).slice(0,32).map(t=>'"'+t.replaceAll('"','""')+'"').join(' OR ');
  if(!query)return [];
  const allowed=new Map(sessions.map(s=>[s.id,roomWorkerThread(s)]));
  return this.store.db.prepare('SELECT h.worker,h.thread,h.message,h.snippet FROM room_worker_history h WHERE room=? AND room_worker_history MATCH ? AND '+allowedHistory+' ORDER BY rank LIMIT 32').all(room,query,JSON.stringify([...allowed]))
   .filter(r=>allowed.get(String(r.worker))===r.thread)
   .map(r=>({sessionId:String(r.worker),messageId:String(r.message),text:String(r.snippet)}));
 }
}
