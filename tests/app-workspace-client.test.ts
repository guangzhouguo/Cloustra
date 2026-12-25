import {expect,it} from 'vitest';
import {resolveWorkspaceSelection,workspaceReadPath,filterWorkspaceDirectory,validateWorkspaceDirectory} from '../src/client/app-workspace-client';
import type {AppWorkspaceDirectory} from '../src/shared/agent-workspace';
const p='11111111-1111-4111-8111-111111111111',a='22222222-2222-4222-8222-222222222222',b='33333333-3333-4333-8333-333333333333',native='44444444-4444-4444-8444-444444444444';
const data:AppWorkspaceDirectory={projects:[{id:p,name:'论文',roots:['/papers'],nativeProjectId:'native-p'}],sessions:[{id:a,projectId:p,title:'讨论',cwd:'/papers',nativeThreadId:native,agent:'codex',collaboration:'no_execute',archived:false,updatedAt:'2026-10-18',summary:null},{id:b,projectId:p,title:'旧记录',cwd:'/papers',nativeThreadId:null,agent:'codex',collaboration:'no_execute',archived:true,updatedAt:'2026-10-17',summary:null}],observedAt:'2026-10-18',sync:{available:true,note:''}};
it('migrates a legacy native selection to its App UUID and never substitutes another session',()=>{
 expect(resolveWorkspaceSelection(data,null,null)).toBeNull();
 expect(resolveWorkspaceSelection(data,null,native)?.id).toBe(a);
 expect(resolveWorkspaceSelection(data,{id:b,nativeThreadId:null},native)?.id).toBe(b);
 expect(resolveWorkspaceSelection(data,{id:'missing',nativeThreadId:null},native)).toBeNull();
});
it('reads through the App binding through both transports while keeping native files unchanged',()=>{
 const path=`/api/apps/codex/sessions/${native}/sync?limit=100&cursor=abc`;
 expect(workspaceReadPath(path,data,false)).toBe(`/api/workspace/sessions/${a}/sync?limit=100&cursor=abc`);
 expect(workspaceReadPath(path,data,true)).toBe(`/api/workspace/sessions/${a}/sync?limit=100&cursor=abc`);
 const file=`/api/uw/codex/sessions/${native}/documents`;expect(workspaceReadPath(file,data,false)).toBe(file);
});
it('searches App names and respects archive filtering without deleting empty projects',()=>{
 expect(filterWorkspaceDirectory(data,'论文','false').sessions.map(s=>s.id)).toEqual([a]);
 expect(filterWorkspaceDirectory(data,'旧记录','true').sessions.map(s=>s.id)).toEqual([b]);
 expect(filterWorkspaceDirectory({...data,sessions:[]},'','false').projects).toHaveLength(1);
});
it('rejects a catalog with duplicate or foreign bindings before it changes selection',()=>{
 expect(validateWorkspaceDirectory(data)).toEqual(data);
 expect(()=>validateWorkspaceDirectory({...data,sessions:[data.sessions[0],{...data.sessions[0],id:b}]})).toThrow();
 expect(()=>validateWorkspaceDirectory({...data,sessions:[{...data.sessions[0],projectId:'missing'}]})).toThrow();
});
it('accepts a complete projected system group but rejects ordinary records impersonating it',()=>{
 const id='00000000-0000-4000-8000-000000000001';
 const projected={...data,capabilities:{projectRemoval:true},projects:[{id,name:'未分组',roots:[],nativeProjectId:null,systemGroup:'ungrouped' as const}],sessions:data.sessions.map(s=>({...s,projectId:id}))};
 expect(validateWorkspaceDirectory(projected)).toEqual(projected);
 expect(resolveWorkspaceSelection(projected,{id:a,nativeThreadId:native},null)?.id).toBe(a);
 for(const project of [{...projected.projects[0],systemGroup:undefined},{...projected.projects[0],id:p},{...projected.projects[0],roots:['/danger']},{...projected.projects[0],nativeProjectId:'native'}])expect(()=>validateWorkspaceDirectory({...projected,projects:[project]})).toThrow();
});
it('aggregates a complete catalog and permits only a known old-host strict-query read fallback',async()=>{
 const {readWorkspaceDirectory}=await import('../src/client/app-workspace-client'),paths:string[]=[];
 const result=await readWorkspaceDirectory(async path=>{paths.push(path);if(paths.length===1)throw Object.assign(Error('请求参数不正确。'),{status:400});return data;});expect(result).toEqual(data);expect(paths).toEqual(['/api/workspace/directory?pages=true','/api/workspace/directory']);
 for(const error of [Object.assign(Error('denied'),{status:403}),Object.assign(Error('other'),{status:400}),Error('offline')]){let reads=0;await expect(readWorkspaceDirectory(async()=>{reads++;throw error;})).rejects.toBe(error);expect(reads).toBe(1);}
 const all=await readWorkspaceDirectory(async path=>path.includes('cursor=')?{...data,projects:[],page:{nextCursor:null,totalProjects:1,totalSessions:2}}:{...data,sessions:[],page:{nextCursor:'next',totalProjects:1,totalSessions:2}});expect(all.sessions).toEqual(data.sessions);
});
it('restarts an expired directory traversal once without mixing pages or retrying authorization failures',async()=>{
 const {readWorkspaceDirectory}=await import('../src/client/app-workspace-client');let calls=0;
 const result=await readWorkspaceDirectory(async()=>{
  calls++;if(calls===1)return {...data,sessions:[],page:{nextCursor:'expired',totalProjects:1,totalSessions:2}};
  if(calls===2)throw Object.assign(Error('expired'),{status:409});
  return data;
 });
 expect(result).toEqual(data);expect(calls).toBe(3);
 calls=0;await expect(readWorkspaceDirectory(async()=>{calls++;throw Object.assign(Error('changed'),{status:409});})).rejects.toThrow('changed');expect(calls).toBe(2);
 calls=0;await expect(readWorkspaceDirectory(async()=>{calls++;throw Object.assign(Error('denied'),{status:403});})).rejects.toThrow('denied');expect(calls).toBe(1);
});

it('shows a linked session in both rooms but keeps its original workspace identity and folder',()=>{
 const room='55555555-5555-4555-8555-555555555555';
 const project={id:room,name:'新房间',roots:['/other'],nativeProjectId:'gpt-import'};
 const original={...data.sessions[0],nativeThreadId:null,agent:'zcode' as const,linkedProjectIds:[room]};
 const linked=validateWorkspaceDirectory({...data,projects:[...data.projects,project],sessions:[original]});
 expect(filterWorkspaceDirectory(linked,'新房间','false')).toEqual({projects:[project],sessions:[original]});
 expect(filterWorkspaceDirectory(linked,'讨论','false')).toEqual({projects:linked.projects,sessions:[original]});
 expect(filterWorkspaceDirectory(linked,'新房间','true').sessions).toEqual([]);
 expect(resolveWorkspaceSelection(linked,{id:a,nativeThreadId:null},null)).toBe(original);
 for(const linkedProjectIds of [room,[p],[room,room],['not-an-id']]){
  expect(()=>validateWorkspaceDirectory({...linked,sessions:[{...original,linkedProjectIds}]})).toThrow();
 }
});
