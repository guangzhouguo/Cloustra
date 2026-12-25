import type {AgentTask,AgentTaskEvidence} from '../../src/shared/agent-task';

/** Synthetic tasks for layout verification. Never connected to a model or user data. */
export function feedFixture(cover:string){
 const entries=[
  {title:'周末，去山野走走',kind:'text',result:`![路线插画](${cover})`,description:'整理三条轻徒步路线，标明距离、交通和沿途停留点。'},
  {title:'把产品想法，变成可执行的计划',kind:'plan',document:{name:'product-brief.md',text:'# 给想法一个起点\n\n先明确要解决的问题，再将目标拆成可以独立验证的小步骤。\n\n## 本周的重点\n梳理用户路径，制作页面原型，验证最重要的一条任务流程。'}},
  {title:'让会议有下文',kind:'text',description:'整理会议纪要：列出负责人、截止时间和待确认的问题。',result:'先确认本周需要交付的三件事，再把讨论转成每个人都能跟进的行动清单。'},
  {title:'修复移动端长标题换行，让每一张任务卡片都完整可读',kind:'code',description:'检查窄屏下的标题、路径与按钮间距，并回归原有点击行为。'},
  {title:'上线前，再核对一次',kind:'code',document:{name:'release-checklist.md',text:'# 发布检查清单\n\n入口和操作已逐项检查，所有任务记录仍可从列表打开。\n\n## 验证范围\n桌面、手机、暗色模式、键盘访问，以及旧版本数据兼容。'}},
  {title:'一个更清楚的首页',kind:'plan',description:'用内容建立层级。把最重要的任务放在视线里，让图片和文档自然地融入工作台。'},
  {title:'整理客户反馈：找到值得优先解决的三个问题',kind:'text',result:'导航入口难找、任务状态不够清楚、文档交付缺少直观预览。先逐项验证，再决定实现顺序。'},
  {title:'三分钟读懂这份调研',kind:'text',description:'把复杂材料整理成简短摘要，保留关键依据。',status:'created'},
  {title:'为现有项目增加搜索入口',kind:'code',description:'保留原有快捷键与页面路径。',status:'running'},
  {title:'交付归档',kind:'plan',description:'已验收的任务仍可打开查看。',status:'accepted'},
 ] as const;
 const snapshots=entries.map((entry,index)=>{
  const id=(index+1).toString(16).padStart(8,'0')+'-1111-4111-8111-111111111111';
  const task:AgentTask={id:entry.kind+':'+id,native:{kind:entry.kind,id},kind:entry.kind,objective:entry.title+('description' in entry?'\n'+entry.description:''),status:'status' in entry?entry.status:'submitted',updatedAt:1794355200000-index*86400000,leadMode:'auto',leadAgent:'codex',expertPolicy:'none',leadReason:'结果已保存，等待你核对。',revisions:0,runs:[],artifacts:[],cost:{totalKnownTokens:0,totalEstimatedUsd:null,unknown:true,budget:{kind:'none',providerHardLimit:false}},result:'result' in entry?entry.result:null,digest:null,actions:[],historical:false};
  const evidence:AgentTaskEvidence={files:'document' in entry?[{path:'docs/'+entry.document.name,before:null,after:entry.document.text}]:[],verified:true,truncated:false,treeHash:null,tests:[]};
  return {task,evidence,contract:null,events:[]};
 });
 const capabilities={version:1,available:true,local:true,listProjection:'summary-v1',cardPreview:'saved-v1',leadModes:['auto','fast','deep'],codeLead:'codex',text:true,code:true,plan:true,profiles:[],chatgpt:{official:'remote-mcp-oauth',fallback:'manual',localPlugin:'experimental',desktopProbe:'disabled'},limits:{fastDecisions:2,fastExperts:1,learningRouter:false}};
 const tasks=snapshots.map(({task})=>({id:task.id,native:task.native,kind:task.kind,objective:task.objective,status:task.status,updatedAt:task.updatedAt,stage:task.kind==='code'?'文件差异与测试记录已保存':task.status==='created'?'要求已保存，等待开始':'结果已保存，请核对交付内容'}));
 return {snapshots,capabilities,list:{version:1,projection:'summary-v1',tasks,warnings:[]}};
}
