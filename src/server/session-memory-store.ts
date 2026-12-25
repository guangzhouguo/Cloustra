import type {DatabaseSync} from 'node:sqlite';
import type {SessionDialogueSnapshot} from '../shared/session-dialogue.js';
import type {MemoryChannel} from './session-memory.js';
import {buildLayeredEvidence,evaluateLayeredMemory,type LayeredMemory,type MemoryIdentity} from './session-memory-layers.js';

/** Raw observations are persisted by layer; calculated status is a disposable view.
 * Existing v2 rows remain readable and are recomputed instead of trusting old edges. */
export class SessionMemoryStore {
 constructor(private db:DatabaseSync){
  db.exec(`CREATE TABLE IF NOT EXISTS sourced_session_memory(
   sessionId TEXT NOT NULL,channel TEXT NOT NULL,metadata TEXT NOT NULL,
   state TEXT NOT NULL,constraints TEXT NOT NULL,patterns TEXT NOT NULL,experience TEXT NOT NULL,reference TEXT NOT NULL,
   PRIMARY KEY(sessionId,channel));`);
 }
 read(sessionId:string,channel:MemoryChannel):LayeredMemory|undefined {
  const raw=this.readEvidence(sessionId,channel);return raw?evaluateLayeredMemory(raw):undefined;
 }
 readEvidence(sessionId:string,channel:MemoryChannel):LayeredMemory|undefined {
  const row=this.db.prepare('SELECT * FROM sourced_session_memory WHERE sessionId=? AND channel=?').get(sessionId,channel);
  if(!row)return;
  const metadata=JSON.parse(String(row.metadata)) as Omit<LayeredMemory,'layers'>;
  if(metadata.version!==2||metadata.sessionId!==sessionId||metadata.channel!==channel)throw Error('来源记忆版本或身份无效。');
  return {...metadata,layers:{state:JSON.parse(String(row.state)),constraints:JSON.parse(String(row.constraints)),patterns:JSON.parse(String(row.patterns)),experience:JSON.parse(String(row.experience)),reference:JSON.parse(String(row.reference))}};
 }
 update(snapshot:SessionDialogueSnapshot,identity:MemoryIdentity,channel:MemoryChannel='main'){
  return evaluateLayeredMemory(this.updateEvidence(snapshot,identity,channel));
 }
 updateEvidence(snapshot:SessionDialogueSnapshot,identity:MemoryIdentity,channel:MemoryChannel='main'){
  const memory=buildLayeredEvidence(snapshot,identity,channel,this.readEvidence(snapshot.sessionId,channel)),{layers,...metadata}=memory;
  this.db.prepare(`INSERT INTO sourced_session_memory VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(sessionId,channel) DO UPDATE SET
   metadata=excluded.metadata,state=excluded.state,constraints=excluded.constraints,patterns=excluded.patterns,experience=excluded.experience,reference=excluded.reference`)
   .run(snapshot.sessionId,channel,JSON.stringify(metadata),JSON.stringify(layers.state),JSON.stringify(layers.constraints),JSON.stringify(layers.patterns),JSON.stringify(layers.experience),JSON.stringify(layers.reference));
  return memory;
 }
}
