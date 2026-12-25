import {renderToStaticMarkup} from 'react-dom/server';
import {expect,it} from 'vitest';
import {ServerSidebar} from '../src/client/agent-workbench/ServerSidebar';
import {SessionAttentionStore} from '../src/client/session-attention';
import {workspaceSessionIndicator} from '../src/client/workspace-session-summary';
import type {AppWorkspaceSession} from '../src/shared/agent-workspace';
import type {ServerDirectory,ServerSessionSummary} from '../src/shared/agent-workbench';
import type {SessionSummary} from '../src/shared/types';

const summary:SessionSummary={id:'thread',provider:'codex',title:'Task',cwd:'/fixture',model:null,updatedAt:'now',archived:false,
 state:'idle',stateSource:'native',capabilities:{read:true,send:true,interrupt:true},latestTurn:{id:'turn',status:'interrupted',ordinal:2}};
const native:AppWorkspaceSession={id:'session',nativeThreadId:summary.id,title:summary.title,cwd:summary.cwd,updatedAt:'now',archived:false,
 projectId:'p',agent:'codex',collaboration:'execute_reply',summary};

it('shows a pause only for the latest interrupted Codex turn and keeps older unread receipts intact',()=>{
 const store=new SessionAttentionStore();
 const indicator=(value:AppWorkspaceSession)=>workspaceSessionIndicator(value,store);
 expect(indicator(native)).toBe('paused');
 expect(indicator({...native,archived:true})).toBeUndefined();
 expect(indicator({...native,agent:'zcode'})).toBeUndefined();
 expect(indicator({...native,summary:{...summary,latestTurn:{id:'next',status:'failed'}}})).toBeUndefined();
 const running={...summary,latestTurn:{id:'next',status:'inProgress' as const,ordinal:3}};
 expect(indicator({...native,summary:running})).toBe('running');
 expect(indicator({...native,summary:{...running,stateSource:'persisted'},nativeRunState:'inactive'})).toBeUndefined();
 store.observe([running],'2026-11-01T00:00:00Z');
 const done={...summary,latestTurn:{id:'next',status:'completed' as const,ordinal:3}};
 store.observe([done],'2026-11-01T01:00:00Z');
 expect(indicator({...native,summary:{...summary,latestTurn:{id:'last',status:'interrupted',ordinal:4}}})).toBe('paused');
 expect(store.hasUnread(done)).toBe(true);
});

it('requires the confirmed Server turn ID in both workspace and standalone directories',()=>{
 const record:AppWorkspaceSession={...native,executionDriver:'codex-server',nativeThreadId:null,
  summary:{...summary,state:'failed',stateSource:'codex-server'}};
 const attention=new SessionAttentionStore();
 expect(workspaceSessionIndicator(record,attention)).toBeUndefined();
 expect(workspaceSessionIndicator({...record,pausedTurnId:'other'},attention)).toBeUndefined();
 expect(workspaceSessionIndicator({...record,pausedTurnId:'turn'},attention)).toBe('paused');
 const session:ServerSessionSummary={...native,model:'test',effort:'high',state:'failed',turnId:'turn',pausedTurnId:'turn',error:''};
 const render=(s:ServerSessionSummary)=>{
  const directory:ServerDirectory={catalog:{connected:true,account:'chatgpt',models:[],error:''},projects:[{id:'p',name:'Notes'}],sessions:[s]};
  return renderToStaticMarkup(<ServerSidebar directory={directory} selected={s.id} open onClose={()=>{}} onSelect={()=>{}} onRefresh={()=>{}} onNew={()=>{}}/>);
 };
 const sidebar=render(session);
 expect(sidebar.match(/aria-description="已暂停"/g)).toHaveLength(2);
 expect(sidebar.match(/aria-label="已暂停"/g)).toHaveLength(2);
 expect(sidebar).not.toContain('运行中');
 for(const overrides of [{turnId:'other'},{archived:true},{pendingCount:1}])expect(render({...session,...overrides})).not.toContain('已暂停');
 const resuming=render({...session,state:'sending'});
 expect(resuming).not.toContain('已暂停');
 expect(resuming.match(/aria-label="运行中"/g)).toHaveLength(2);
});
