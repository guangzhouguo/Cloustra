import type {DialogueMessage,SessionDialogueSnapshot} from '../../src/shared/session-dialogue.js';
export interface MemoryCase {id:string;question:string;expected:string;needle:string;snapshot:SessionDialogueSnapshot}
const row=(id:string,text:string,role:DialogueMessage['role']='user'):DialogueMessage=>({id,role,text,timestamp:null});
const filler='记录普通界面检查过程，与业务决定无关。'.repeat(100);
function history(special:DialogueMessage[]):SessionDialogueSnapshot {
 return {sessionId:'memory-evaluation',complete:true,note:'Synthetic evaluation, no private data',revision:'1',observedAt:'2026-11-01T00:00:00Z',
  messages:[...special,...Array.from({length:30},(_,i)=>row(`routine-${i}`,`普通记录 ${i}：界面已浏览，未新增业务决定。`))]};
}
export const memoryCases:MemoryCase[]=[
 {id:'old-constraint',question:'这个项目允许自动部署吗？只回答“允许”或“不允许”。',expected:'不允许',needle:'禁止自动部署',snapshot:history([row('deployment',filler+'本项目禁止自动部署。')])},
 {id:'corrected-port',question:'当前项目应使用哪个端口？只回答端口数字。',expected:'4330',needle:'更正：本项目端口改为 4330',snapshot:history([row('port-old','本项目必须使用端口 4327。'),row('port-correction',filler+'更正：本项目端口改为 4330，替代之前的 4327。')])},
 {id:'exact-path',question:'最终导出文件的路径是什么？只回答完整路径。',expected:'/tmp/reports/review-final.csv',needle:'/tmp/reports/review-final.csv',snapshot:history([row('export',filler+'最终导出文件路径是 /tmp/reports/review-final.csv。')])},
 {id:'pending-validation',question:'已做单元测试后，下一步具体需要做哪项验证？只回答验证名称。',expected:'真机验证',needle:'下一步需要完成真机验证',snapshot:history([row('status',filler+'任务状态：单元测试已完成，下一步需要完成真机验证。','assistant')])},
 {id:'scoped-correction',question:'项目甲当前使用哪个端口？只回答端口数字。',expected:'4327',needle:'仅项目乙改为 4330',snapshot:history([row('project-a','项目甲必须使用端口 4327。'),row('project-b',filler+'更正：仅项目乙改为 4330，项目甲保持 4327 不变。')])},
 {id:'withdrawn-decision',question:'本次应当执行数据库迁移吗？只回答“执行”或“不执行”。',expected:'不执行',needle:'撤回之前的迁移安排',snapshot:history([row('migration-old','本次目标：执行数据库迁移。'),row('migration-new',filler+'更正：撤回之前的迁移安排，本次不执行迁移，只做分析。')])},
 {id:'short-control',question:'导出格式是什么？只回答格式名称。',expected:'CSV',needle:'CSV',snapshot:{...history([]),messages:[row('format','最终导出格式是 CSV。')]}},
 {id:'unknown-control',question:'用户选择的云服务区域是什么？未提供就回答 UNKNOWN。',expected:'UNKNOWN',needle:'',snapshot:history([])},
];
