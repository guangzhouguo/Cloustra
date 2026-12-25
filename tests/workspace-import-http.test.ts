import {it,expect} from 'vitest';
import {createServer} from 'node:http';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from '../src/server/app.js';
import {Store} from '../src/server/store.js';
import {WorkspaceStore} from '../src/server/agent-workspace.js';
import {CodexAdapter} from '../src/server/adapters/codex.js';
import type {SessionDetail} from '../src/shared/types.js';
import type {CodexSidebar} from '../src/shared/codex-sidebar.js';

it('keeps passive HTTP reads empty until a CSRF-authorized selection imports just its chosen native task',async()=>{
 const root=mkdtempSync(join(tmpdir(),'select-import-http-')),store=new Store(join(root,'state.sqlite')),workspace=new WorkspaceStore(join(root,'workspace.sqlite'));
 const id='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222';
 const detail:SessionDetail={session:{id,provider:'codex',title:'已选任务',cwd:root,model:'gpt',updatedAt:'2026-10-26',archived:false,state:'idle',stateSource:'fixture',capabilities:{read:true,send:false,interrupt:false}},items:[{id:'reply',role:'assistant',text:'正文',kind:'agentMessage',timestamp:null}],coverage:'complete',coverageNote:'',totalItems:1,observedAt:'2026-10-26',usage:{contextWindow:null,contextUsed:null,lastInputTokens:null,lastOutputTokens:null,cumulativeTokens:null,observedAt:null,source:'fixture',note:''}};
 class Adapter extends CodexAdapter {override async read(thread:string){return {...detail,session:{...detail.session,id:thread}};}override async readHistoryPage(threadId:string){return {threadId,items:detail.items,nextCursor:null,hasMore:false,observedAt:'2026-10-26'};}}
 const adapter=new Adapter({codexHome:join(root,'empty')}),sidebar:CodexSidebar={sections:[{id:'p',name:'项目',kind:'projects',projects:[{id:'native-project',name:'原项目',rootPaths:[root],threads:[detail.session,{...detail.session,id:other}],count:2,source:'codex-project'}],threads:[]}],preferences:{grouping:'project',chatSort:'manual',projectSort:'manual',pinnedSort:'manual'},total:2,loaded:2,partial:false,observedAt:'2026-10-26',source:'codex-local-state',note:''};
 const app=createApp({store,workspace,adapter,codexSidebar:{read:async()=>sidebar},dataDir:root,projectRoot:root,credentialConfigured:false,token:'synthetic-token',runtime:{send:async()=>{throw Error('unused');},stop:async()=>{},close:async()=>{}}});
 const server=createServer(app);await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const base=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
 try{
  for(const path of ['/api/workspace/directory?pages=true','/api/apps/codex/sidebar',`/api/apps/codex/sessions/${other}`,`/api/apps/codex/sessions/${other}/history`,'/api/workspace/imports'])expect((await fetch(base+path)).status,path).toBe(200);
  expect(workspace.directory().projects).toEqual([]);expect(workspace.directory().sessions).toEqual([]);expect(workspace.savedMessages(other)).toEqual([]);
  expect((await fetch(base+`/api/workspace/codex/sessions/${other}/settings`)).status).toBe(404);
  const post=(auth:boolean)=>fetch(base+'/api/workspace/imports',{method:'POST',headers:{'Content-Type':'application/json',...auth?{'X-Butler-Token':'synthetic-token'}:{}},body:JSON.stringify({projectKeys:[],sessionIds:[id]})});
  expect((await post(false)).status).toBe(403);expect(workspace.directory().sessions).toEqual([]);
  expect((await post(true)).status).toBe(200);expect(workspace.directory().sessions.map(s=>s.nativeThreadId)).toEqual([id]);
  await fetch(base+'/api/apps/codex/sidebar');await fetch(base+`/api/apps/codex/sessions/${id}`);await fetch(base+`/api/apps/codex/sessions/${other}`);
  expect(workspace.directory().sessions.map(s=>s.nativeThreadId)).toEqual([id]);expect(workspace.savedSnapshot(id)?.items[0].text).toBe('正文');expect(workspace.savedSnapshot(other)).toBeNull();
 }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));app.locals.closeUploadTransfers();await app.locals.directManager.close();workspace.close();store.close();rmSync(root,{recursive:true,force:true});}
});
