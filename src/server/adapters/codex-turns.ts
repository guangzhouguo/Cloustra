import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import type {SessionTurn} from '../../shared/types.js';

/** Uses the caller's read transaction so lifecycle and displayed items agree. */
export function latestCodexTurns(db:DatabaseSync,ids:string[]):Map<string,SessionTurn>{
  if(!ids.length)return new Map();
  const columns=new Set(db.prepare('PRAGMA table_info(thread_turns)').all().map(row=>row.name));
  const completed=columns.has('completed_at')
    ? 'CASE WHEN typeof(completed_at) IN (\'integer\',\'real\') AND completed_at BETWEEN 0 AND 8640000000000 THEN completed_at ELSE NULL END'
    : 'NULL';
  const rows=db.prepare(`SELECT thread_id,turn_id,status,ordinal,completed_at FROM (
    SELECT thread_id,turn_id,status,
      CASE WHEN typeof(rollout_ordinal)='integer' AND rollout_ordinal BETWEEN 0 AND ${Number.MAX_SAFE_INTEGER} THEN rollout_ordinal ELSE NULL END AS ordinal,
      ${completed} AS completed_at,
      ROW_NUMBER() OVER(PARTITION BY thread_id ORDER BY rollout_ordinal DESC,turn_id DESC) AS rank
    FROM thread_turns WHERE thread_id IN (${ids.map(()=>'?').join(',')})
  ) WHERE rank=1`).all(...ids);
  return new Map(rows.flatMap(row=>{
    if(typeof row.thread_id!=='string'||typeof row.turn_id!=='string')return [];
    const status:SessionTurn['status']=row.status==='inProgress'||row.status==='completed'||row.status==='failed'||row.status==='interrupted'?row.status:'unknown';
    const turn:SessionTurn={id:row.turn_id,status};
    if(typeof row.ordinal==='number')turn.ordinal=row.ordinal;
    if(['failed','interrupted'].includes(status)&&typeof row.completed_at==='number')turn.endedAt=new Date(row.completed_at*1000).toISOString();
    if(status==='completed'&&typeof row.completed_at==='number')turn.completedAt=new Date(row.completed_at*1000).toISOString();
    return [[row.thread_id,turn] as const];
  }));
}

export function readCodexTurnSummaries(home:string,ids:string[]):Map<string,SessionTurn>{
  if(!ids.length)return new Map();
  let db:DatabaseSync|undefined;
  try{
    db=new DatabaseSync(join(home,'thread_history_1.sqlite'),{readOnly:true});
    db.exec('PRAGMA query_only=ON; BEGIN');
    return latestCodexTurns(db,ids);
  }catch{return new Map();}
  finally{db?.close();}
}
