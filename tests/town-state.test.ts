import {expect,it} from 'vitest';
import {readTownLayout,saveTownLayout,assignTownProject,townProjects,townSessions,taskState} from '../src/client/town/town-state';
import {initialHome,initialHomeSurface} from '../src/client/application-routing';
import type {AppWorkspaceDirectory,AppWorkspaceSession} from '../src/shared/agent-workspace';
const a='11111111-1111-4111-8111-111111111111',b='22222222-2222-4222-8222-222222222222';
const memory=()=>{const m=new Map<string,string>();return {getItem:(key:string)=>m.get(key)??null,setItem:(key:string,value:string)=>{m.set(key,value);}};};
it('isolates window layouts by host and recovers malformed stored metadata',()=>{
 const store=memory(),layout=readTownLayout(store,'host-a');
 saveTownLayout(store,'host-a',{...layout,windows:[a,b,a],columns:2});
 expect(readTownLayout(store,'host-a').windows).toEqual([a,b]);
 expect(readTownLayout(store,'host-b').windows).toEqual([]);
 store.setItem('broken','{bad');expect(readTownLayout(store,'broken').windows).toEqual([]);
});
it('reassigns a project without copying it and leaves unassigned projects in the office',()=>{
 const data={projects:[{id:a,name:'研究',roots:[],nativeProjectId:null},{id:b,name:'工作',roots:[],nativeProjectId:null}],sessions:[]} as unknown as AppWorkspaceDirectory;
 let layout=readTownLayout(undefined,'');layout=assignTownProject(layout,a,'research');
 expect(townProjects(data,layout,'office').map(p=>p.id)).toEqual([b]);
 expect(townProjects(data,layout,'research').map(p=>p.id)).toEqual([a]);
 layout=assignTownProject(layout,a,'school');expect(townProjects(data,layout,'research')).toEqual([]);
 expect(data.projects).toHaveLength(2);
});
it('reports only authoritative task state and gives pending interaction priority',()=>{
 const s={pendingInteractionCount:0,summary:null} as AppWorkspaceSession;
 expect(taskState(s).key).toBe('unknown');
 const running={...s,summary:{latestTurn:{status:'inProgress'}}} as AppWorkspaceSession;
 expect(taskState(running).key).toBe('running');
 const accepted={...s,agent:'antigravity',summary:{state:'running'}} as AppWorkspaceSession;
 expect(taskState(accepted).key).toBe('running');
 expect(taskState({...accepted,archived:true}).key).toBe('unknown');
 expect(taskState({...running,pendingInteractionCount:1}).key).toBe('waiting');
 expect(taskState({...s,summary:{latestTurn:{status:'failed'}}} as AppWorkspaceSession).key).toBe('failed');
});
it('keeps archived sessions out of active buildings and available in the archive',()=>{
 const data={projects:[{id:a}],sessions:[{id:a,projectId:a,archived:false},{id:b,projectId:a,archived:true}]} as AppWorkspaceDirectory;
 const layout=readTownLayout(undefined,'');
 expect(townSessions(data,layout,'office').map(s=>s.id)).toEqual([a]);
 expect(townSessions(data,layout,'archive').map(s=>s.id)).toEqual([b]);
});
it('opens explicit town links over saved app selection while preserving explicit app routes',()=>{
 const storage={getItem:()=> 'codex',setItem:()=>{}};
 expect(initialHome('?town=1',storage)).toBe(true);
 expect(initialHomeSurface('?town=1',storage)).toBe('town');
 expect(initialHome('?app=codex&town=1',storage)).toBe(false);
 expect(initialHomeSurface('?home=1',storage)).toBe('workflow');
});

it('counts a persisted native turn only when the host confirms live work',()=>{
 const session={agent:'codex',nativeThreadId:a,summary:{stateSource:'persisted',latestTurn:{id:b,status:'inProgress'}}} as AppWorkspaceSession;
 expect(taskState(session).key).toBe('unknown');
 expect(taskState({...session,nativeRunState:'inactive'}).key).toBe('unknown');
 expect(taskState({...session,nativeRunState:'unknown'}).key).toBe('unknown');
 expect(taskState({...session,nativeRunState:'active'}).key).toBe('running');
 expect(taskState({...session,nativeRunState:'inactive',pendingInteractionCount:1}).key).toBe('waiting');
});

it('includes linked chats in each building once and keeps archived chats in the archive',()=>{
 const chat={id:'shared',projectId:a,linkedProjectIds:[b],archived:false} as AppWorkspaceSession;
 const data={projects:[{id:a},{id:b}],sessions:[chat]} as AppWorkspaceDirectory;
 const office=readTownLayout(undefined,'');
 expect(townSessions(data,office,'office')).toEqual([chat]);
 const split=assignTownProject(office,b,'research');
 expect(townSessions(data,split,'research')).toEqual([chat]);
 expect(townSessions(data,split,'office')).toEqual([chat]);
 chat.archived=true;
 expect(townSessions(data,split,'research')).toEqual([]);
 expect(townSessions(data,split,'archive')).toEqual([chat]);
});
