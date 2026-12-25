import {existsSync,readFileSync,lstatSync} from 'node:fs';
import {z} from 'zod';
import type {AgentTask} from '../../shared/agent-task.js';
const record=z.object({id:z.string().regex(/^archive-\d+-[A-Za-z0-9_.:-]{1,150}$/),kind:z.enum(['text','code']),objective:z.string().max(16000),result:z.string().max(100000).nullable(),status:z.enum(['created','running','awaiting','submitted','accepted','failed','cancelled','unknown']),updatedAt:z.number(),sourcePort:z.number().int()}).strict();
/** Explicit snapshots only. Never opens another instance's live database or executor. */
export function readTaskArchives(file?:string):AgentTask[]{
 if(!file||!existsSync(file))return [];
 const stat=lstatSync(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>8*1024*1024||stat.nlink!==1||process.getuid&&stat.uid!==process.getuid()||(stat.mode&0o077))throw Error('TASK_ARCHIVE_UNSAFE');
 const records=z.object({version:z.literal(1),records:z.array(record).max(1000)}).strict().parse(JSON.parse(readFileSync(file,'utf8'))).records;
 return records.map(r=>({id:'legacy:'+r.id,native:{kind:'legacy',id:r.id},kind:r.kind,objective:r.objective,leadMode:'auto',leadAgent:'codex',expertPolicy:'none',leadReason:`已归档实例 ${r.sourcePort} 的只读记录；用量与原始证据保留在本机备份中。`,status:r.status,revisions:0,runs:[r.id],artifacts:[],cost:{totalKnownTokens:0,totalEstimatedUsd:null,unknown:true,budget:{kind:'none',providerHardLimit:false}},result:r.result,digest:null,updatedAt:r.updatedAt,actions:[],historical:true,archived:true}));
}
