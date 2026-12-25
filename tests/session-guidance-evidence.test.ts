import {expect,it} from 'vitest';
import {createHash} from 'node:crypto';
import type {AgentSession,AgentGuidance} from '../src/shared/agent-session.js';
import {sessionGuidanceEvidence} from '../src/server/orchestration/session-guidance-evidence.js';
const receipt=(id:string,text='空名称应显示「待命」\n并保留测试。'):AgentGuidance=>({id,commandId:'c-'+id,text,state:'delivered',delivery:'active-turn',createdAt:1,updatedAt:2});
function session(g:AgentGuidance,role='main'):AgentSession{return {id:'s-'+g.id,label:'Agent',provider:'Codex',role,objective:'Task',status:'completed',threadId:'thread-'+g.id,guidance:{mode:'unavailable'},turns:[{id:g.commandId,turnId:'turn-'+g.id,status:'completed',createdAt:0,output:'private output',activities:[{id:'raw',threadId:'thread',turnId:'turn',kind:'message',text:'unrelated transcript',at:0,complete:true}],guidance:[g]}]};}
it('preserves exact guidance and delivery identity for main and worker without including transcripts',()=>{
 const a=receipt('a'),b={...receipt('b'),state:'unknown' as const};const v=sessionGuidanceEvidence([session(a),session(b,'worker')]);
 expect(v).toMatchObject({complete:true,total:2,omitted:0,entries:[{ref:'guidance:a',text:a.text,commandId:'c-a',threadId:'thread-a',turnId:'turn-a',state:'delivered',role:'main'},{ref:'guidance:b',state:'unknown',role:'worker'}]});
 expect(v.entries[0].textSha256).toBe(createHash('sha256').update(a.text).digest('hex'));expect(JSON.stringify(v)).not.toMatch(/private output|unrelated transcript/);
 const foreign=session(a);foreign.turns[0].id='other';expect(sessionGuidanceEvidence([foreign]).entries).toEqual([]);
});
it('bounds review context without truncating original text or hiding omitted messages',()=>{
 const text='"\n'.repeat(1500),items=Array.from({length:8},(_,i)=>session(receipt(String(i),text)));const v=sessionGuidanceEvidence(items);
 expect(v.complete).toBe(false);expect(v.omitted).toBeGreaterThan(0);expect(v.total).toBe(8);expect(v.entries.length+v.omitted).toBe(8);
 expect(v.entries.every(e=>e.text===text)).toBe(true);expect(JSON.stringify(v.entries).length).toBeLessThan(16100);
 expect(sessionGuidanceEvidence([])).toMatchObject({complete:true,total:0,omitted:0,entries:[]});
});
