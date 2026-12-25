import {it,expect} from 'vitest';
import {recentWorkspaceSessions} from '../src/client/recent-sessions';
import type {AppWorkspaceSession} from '../src/shared/agent-workspace';
it('uses only App-owned bound sessions for home recents, ignoring unselected legacy recent IDs',()=>{
 const record:AppWorkspaceSession={id:'app-1',projectId:'p',title:'App 会话',cwd:'/papers',nativeThreadId:'native-1',agent:'codex',collaboration:'no_execute',archived:false,updatedAt:'2026-10-26',summary:null};
 const rows=[record,{...record,id:'app-2',nativeThreadId:'native-2',title:'先前选择',updatedAt:'2026-10-25'},{...record,id:'pending',nativeThreadId:null},{...record,id:'archived',nativeThreadId:'archive',archived:true}];
 expect(recentWorkspaceSessions(rows,['unselected-native','app-2']).map(s=>[s.id,s.title])).toEqual([['native-2','先前选择'],['native-1','App 会话']]);
 expect(recentWorkspaceSessions([],['unselected-native'])).toEqual([]);
});
