import {describe,it,expect} from 'vitest';

const modulePath='../src/server/paired-room-policy';
const implementation=await import(modulePath).catch(()=>null);
const room='11111111-1111-4111-8111-111111111111',otherRoom='22222222-2222-4222-8222-222222222222';
const workspace='33333333-3333-4333-8333-333333333333',native='44444444-4444-4444-8444-444444444444';
const server='55555555-5555-4555-8555-555555555555',outside='66666666-6666-4666-8666-666666666666';
const requestId='77777777-7777-4777-8777-777777777777',doc='88888888-8888-4888-8888-888888888888';
const building='69f0df80-2cb8-4ff5-96ec-8cc045fe0a81';
const sessions=[{id:workspace,projectId:room,nativeThreadId:native,agent:'codex'},
 {id:server,projectId:room,nativeThreadId:null,executionDriver:'codex-server',agent:'codex'},
 {id:outside,projectId:otherRoom,nativeThreadId:outside,agent:'codex'}];
const policy=()=>implementation?.createPairedRoomPolicy({roomIds:[room],sessions});
const authorize=(path:string,method='GET',body?:unknown,query:Record<string,unknown>={})=>policy()?.authorize({method,path,query,body});

describe('receiver-side paired room boundary',()=>{
 it('permits only a session file catalog and same-session managed previews',()=>{
  const root=`/api/uw/codex/sessions/${native}/documents`;
  expect(authorize(root+'/manager','GET',undefined,{scope:'session',offset:'60',q:'note'})).toMatchObject({response:'file-manager'});
  expect(()=>authorize(root+'/manager','GET',undefined,{scope:'computer'})).toThrow();
  expect(()=>authorize(root+'/manager','GET',undefined,{scope:'project'})).toThrow();
  expect(()=>authorize(root+'/manager','GET',undefined,{collection:doc})).toThrow();
  expect(authorize(root+'/manager/open','POST',{id:`saved:${native}:${doc}`})).toMatchObject({operation:'documents.fileManagerOpen'});
  expect(()=>authorize(root+'/manager/open','POST',{id:`saved:${outside}:${doc}`})).toThrow();
  expect(authorize(root+'/preview','POST',{url:root+`/${doc}/download?revision=0`})).toMatchObject({operation:'documents.postCodexSessionsByThreadIdDocumentsPreview'});
  expect(()=>authorize(root+'/preview','POST',{url:`/api/uw/codex/sessions/${outside}/documents/${doc}/download?revision=0`})).toThrow();
 });
 it('admits the managed room main and namespaced receipts without treating it as a native thread',()=>{
  const p=implementation?.createPairedRoomPolicy({roomIds:[room],sessions:[...sessions,{id:doc,projectId:room,nativeThreadId:null,agent:'deepseek'}]});
  expect(p?.authorize({method:'GET',path:`/api/workspace/sessions/${doc}`})).toMatchObject({operation:'workspace.session'});
  expect(p?.authorize({method:'POST',path:'/api/workspace/session-reads',body:{receipts:[{sessionId:'deepseek:'+doc,turnId:'t',ordinal:1},{sessionId:'codex:'+native,turnId:'u',ordinal:2}]}})).toMatchObject({operation:'workspace.updateSessionReads'});
  expect(()=>p?.authorize({method:'GET',path:`/api/apps/codex/sessions/${doc}/history`})).toThrow();
 });
 it('does not list or link private native threads through a paired room',()=>{
  expect(()=>authorize(`/api/workspace/projects/${room}/codex/sessions`)).toThrow();
  expect(()=>authorize('/api/workspace/sessions','POST',{requestId,projectId:room,agent:'codex',sourceSessionId:outside})).toThrow();
 });
 it('admits scoped document editing history and rejects non-object refresh bodies',()=>{
  const path=`/api/uw/codex/sessions/${native}/documents/${doc}`;
  expect(authorize(path)).toMatchObject({operation:'documents.getCodexSessionsByThreadIdDocumentsByDocId'});
  expect(authorize(path+'/history/'+requestId)).toMatchObject({operation:'documents.documentHistoryVersion'});
  expect(authorize(path+'/history/discard','POST',{transactionId:requestId})).toMatchObject({operation:'documents.documentDiscard'});
  expect(()=>authorize(`/api/uw/codex/sessions/${native}/documents/refresh`,'POST','/private')).toThrow();
 });
 it('admits original and Server messages only through their actual room memberships',()=>{
  expect(()=>authorize(`/api/apps/codex/sessions/${native}/stop`,'POST',{expectedTurnId:'current'})).toThrow();
  expect(authorize(`/api/apps/codex/sessions/${native}/messages`,'POST',{requestId,text:'original'})).toMatchObject({operation:'codex.send'});
  expect(authorize(`/api/codex-server/sessions/${server}/messages`,'POST',{requestId,text:'server',model:'gpt-test',effort:'medium'})).toMatchObject({operation:'codexServer.send'});
  expect(()=>authorize(`/api/apps/codex/sessions/${workspace}/messages`,'POST',{requestId,text:'wrong namespace'})).toThrow();
  expect(()=>authorize(`/api/codex-server/sessions/${native}`)).toThrow();
  expect(()=>authorize(`/api/workspace/sessions/${outside}/history`,'GET',undefined,{before:'cursor'})).toThrow();
  expect(authorize(`/api/apps/codex/sessions/${server}/deliveries`,'GET',undefined,{requestIds:requestId})).toMatchObject({operation:'codex.deliveries'});
  expect(authorize(`/api/upload-receipts/${requestId}`,'GET',undefined,{kind:'codex-images',threadId:native})).toMatchObject({operation:'pairedRoom.uploadReceipt'});
  expect(()=>authorize(`/api/upload-receipts/${requestId}`,'GET',undefined,{kind:'codex-images',threadId:outside})).toThrow();
 });
 it.each(['/events','/api/account/session','/api/account-grants','/api/hub/admin/computers','/api/credentials','/api/direct/capabilities','/api/apps/codex/sidebar','/api/sessions','/api/host/files','/api/attachments/'+doc,'/api/session-images/'+doc,'/api/upload-transfers/'+doc,'/api/download-transfers/'+doc,'/api/mutation-receipts/'+requestId])('denies unscoped route %s',path=>{
  expect(()=>authorize(path)).toThrow();
 });
 it('rejects encoded aliases, repeated query values and hidden locator fields',()=>{
  for(const path of [`/api/workspace/sessions/%${workspace.charCodeAt(0).toString(16)}${workspace.slice(1)}`,`/api/workspace/sessions/${workspace}/../${outside}`,`/api/workspace/sessions/${workspace}?id=${outside}`,`/api/workspace/sessions/${workspace}/`])expect(()=>authorize(path)).toThrow();
  expect(()=>authorize(`/api/apps/codex/sessions/${native}/history`,'GET',undefined,{limit:['1','2']})).toThrow();
  expect(()=>authorize(`/api/apps/codex/sessions/${native}/messages`,'POST',{requestId,text:'x',cwd:'/private'})).toThrow();
  expect(()=>authorize(`/api/apps/codex/sessions/${native}/interactions`,'GET',undefined,{path:'/private'})).toThrow();
 });
 it('denies arbitrary attachment adoption even when the destination session belongs to the room',()=>{
  expect(()=>authorize(`/api/apps/codex/sessions/${native}/messages`,'POST',{requestId,text:'x',attachmentIds:[doc]})).toThrow();
  expect(()=>authorize(`/api/codex-server/sessions/${server}/messages`,'POST',{requestId,text:'x',model:'gpt-test',effort:'medium',attachmentIds:[doc]})).toThrow();
 });
 it('permits member document IDs and uploads, denying raw paths and computer-wide file discovery',()=>{
  const root=`/api/uw/codex/sessions/${native}/documents`;
  expect(authorize(root)).toMatchObject({operation:'documents.getCodexSessionsByThreadIdDocuments'});
  expect(authorize(root+'/'+doc+'/download')).toMatchObject({response:'passthrough'});
  expect(authorize(root+'/upload','POST',Buffer.from('bytes'),{name:'note.txt',mime:'text/plain'})).toMatchObject({operation:'documents.postCodexSessionsByThreadIdDocumentsUpload'});
  for(const path of [root+'/source/download',root+'/manager',root+'/library',root+'/manager/download'])expect(()=>authorize(path,'GET',undefined,{path:'/private',scope:'computer',id:doc})).toThrow();
  expect(()=>authorize(root+'/open','POST',{path:'/private'})).toThrow();
  expect(()=>authorize(root+'/preview','POST',{url:'https://remote.invalid/file'})).toThrow();
  expect(()=>authorize(root+'/upload','POST',Buffer.from('bytes'),{name:'../private.txt'})).toThrow();
  expect(()=>authorize(`/api/uw/codex/sessions/${outside}/documents/${doc}/download`)).toThrow();
 });
 it('cannot replace global layouts, create arbitrary paths, fork into unscoped sessions or edit another receipt',()=>{
  for(const path of ['/api/workspace/town-layout','/api/workspace/town-room-layout','/api/workspace/projects','/api/apps/codex/sessions/'+native+'/fork'])expect(()=>authorize(path,'POST',{})).toThrow();
  expect(authorize('/api/workspace/session-reads','POST',{receipts:[{sessionId:workspace,turnId:'turn',ordinal:1}]})).toMatchObject({response:'session-reads'});
  expect(()=>authorize('/api/workspace/session-reads','POST',{receipts:[{sessionId:outside,turnId:'turn',ordinal:1}]})).toThrow();
 });
 it('creates and connects sessions only through existing scoped rooms',()=>{
  expect(authorize('/api/workspace/sessions','POST',{requestId,projectId:room,title:'Member',mode:'native'})).toMatchObject({operation:'workspace.createSession'});
  expect(()=>authorize('/api/workspace/sessions','POST',{requestId,projectId:otherRoom,title:'Other',mode:'server'})).toThrow();
  expect(authorize(`/api/workspace/projects/${room}/main`,'POST',{})).toMatchObject({operation:'workspace.roomMain'});
  expect(authorize(`/api/workspace/projects/${room}/session-options`)).toMatchObject({operation:'workspace.sessionOptions'});
  expect(()=>authorize(`/api/workspace/projects/${otherRoom}/session-options`)).toThrow();
  expect(authorize(`/api/workspace/sessions/${server}/connect`,'POST',{})).toMatchObject({operation:'workspace.connect'});
  expect(()=>authorize('/api/codex-server/connect','POST',{})).toThrow();
  expect(authorize('/api/codex-server/connect','POST',{sessionId:server})).toMatchObject({operation:'codexServer.connect'});
 });
 it('fresh membership removes both workspace and original native access',()=>{
  const moved=implementation?.createPairedRoomPolicy({roomIds:[room],sessions:sessions.map(s=>({...s,projectId:otherRoom}))});
  expect(()=>moved?.authorize({method:'GET',path:`/api/apps/codex/sessions/${native}/history`})).toThrow();
  expect(()=>moved?.authorize({method:'GET',path:`/api/workspace/sessions/${workspace}`})).toThrow();
 });
});

describe('room response projections',()=>{
 const filter=(path:string,value:unknown)=>{const p=policy();return p?.filterResponse(p.authorize({method:'GET',path}),value);};
 it('changes the room directory revision only for visible sessions',()=>{
  const revisions=new Map<string,number>();
  const snapshot=()=>{
   const p=implementation!.createPairedRoomPolicy({roomIds:[room],sessions,threadRevision:(id:string)=>revisions.get(id)??0});
   return p.filterResponse(p.authorize({method:'GET',path:'/api/bootstrap'}),{}).roomDirectoryRevision;
  };
  const first=snapshot();revisions.set(outside,1);expect(snapshot()).toBe(first);
  revisions.set(native,1);expect(snapshot()).not.toBe(first);
 });
 it('removes host bootstrap history, tasks, settings credentials and filesystem metadata',()=>{
  const result=filter('/api/bootstrap',{csrfToken:'csrf',messages:[{text:'private conversation'}],tasks:[{title:'private task'}],settings:{model:'gpt-test',credentialConfigured:true,baseUrl:'https://private',modelService:{apiKey:'secret'}},system:{hostname:'private-host',appRoot:'/private',observedAt:'now'},agentControl:{enabled:true},applications:[{id:'codex',name:'GPT'},{id:'butler',name:'private'}],extra:'secret'});
  expect(result).toMatchObject({csrfToken:'csrf',messages:[],tasks:[],system:{hostname:'',appRoot:''}});
  expect(JSON.stringify(result)).not.toMatch(/private|secret|agentControl|modelService/);
 });
 it('filters directory rows and pagination metadata without forwarding future payload fields',()=>{
  const result=filter('/api/workspace/directory',{projects:[{id:room,name:'Room',roots:['/room'],nativeProjectId:null,collaboration:true},{id:otherRoom,name:'Private'}],sessions:sessions.map(s=>({...s,title:s.id===outside?'Private':'Member',summary:null,secret:'hidden'})),page:{nextCursor:'opaque',totalProjects:20,totalSessions:100},capabilities:{selectiveImport:true,projectRemoval:true},observedAt:'now',sync:{available:true,note:''},private:'secret'}) as any;
  expect(result?.projects.map((p:any)=>p.id)).toEqual([room]);expect(result?.sessions.map((s:any)=>s.id)).toEqual([workspace,server]);
  expect(result?.page).toEqual({nextCursor:'opaque',totalProjects:1,totalSessions:2});expect(JSON.stringify(result)).not.toMatch(/Private|secret|hidden/);
 });
 it('filters room layout anchors and every global town membership collection',()=>{
  const position={building,x:.5,y:0};
  const rooms=filter('/api/workspace/town-room-layout',{revision:4,layout:{[room]:position,[otherRoom]:position},anchors:{[building]:{y:-184,members:[room,otherRoom]},office:{y:0,members:[otherRoom]}}}) as any;
  expect(Object.keys(rooms?.layout??{})).toEqual([room]);expect(rooms?.anchors[building].members).toEqual([room]);expect(rooms?.anchors.office).toBeUndefined();
  const town=filter('/api/workspace/town-layout',{revision:2,layout:{version:1,columns:2,assignments:{[room]:building,[otherRoom]:'office'},windows:[room,otherRoom],positions:{[room]:{x:0,y:0,width:400,height:500},[otherRoom]:{x:1,y:1,width:400,height:500}},buildings:{[building]:{name:'Collaboration',kind:'research',x:1,y:1},office:{name:'Private',kind:'office',x:2,y:2}}}}) as any;
  expect(town?.layout.windows).toEqual([room]);expect(Object.keys(town?.layout.assignments??{})).toEqual([room]);expect(Object.keys(town?.layout.positions??{})).toEqual([room]);expect(Object.keys(town?.layout.buildings??{})).toEqual([building]);
 });
 it('suppresses unrelated Server summaries, account catalog and global read receipts',()=>{
  const result=filter('/api/codex-server',{capabilities:{collaboration:1,collaborationFrame:1,history:true},catalog:{account:'apiKey',models:[],secret:'private'},projects:[{id:room,name:'Room'},{id:otherRoom,name:'Private'}],sessions:[{id:server,projectId:room,title:'Member'},{id:outside,projectId:otherRoom,title:'Private'}]}) as any;
  expect(result?.sessions.map((s:any)=>s.id)).toEqual([server]);expect(result?.projects.map((p:any)=>p.id)).toEqual([room]);expect(JSON.stringify(result)).not.toMatch(/private|Private|apiKey/);
  expect(filter('/api/workspace/session-reads',{receipts:[{sessionId:workspace,turnId:'1',ordinal:1},{sessionId:outside,turnId:'2',ordinal:2}]})).toEqual({receipts:[{sessionId:workspace,turnId:'1',ordinal:1}]});
 });
});

it('keeps selectable model and effort options while hiding account fields',()=>{
 const policy=implementation.createPairedRoomPolicy({roomIds:[room],sessions});
 const model={id:'gpt-test',name:'GPT Test',efforts:['low','high'],defaultEffort:'low',isDefault:true};
 const projected=policy.filterResponse(policy.authorize({method:'GET',path:'/api/codex-server'}),{catalog:{connected:true,account:'apiKey',models:[{...model,secret:'private'}]}});
 expect(projected.catalog).toEqual({connected:true,account:'unavailable',models:[model],error:''});
});

it('does not expose host folders, ZCode choices or execution to paired rooms',()=>{
 expect(()=>authorize('/api/workspace/folders')).toThrow();
 expect(()=>authorize('/api/workspace/zcode/status')).toThrow();
 expect(()=>authorize('/api/workspace/zcode/native/status')).toThrow();
 expect(()=>authorize('/api/workspace/zcode/native/connect','POST',{})).toThrow();
 expect(()=>authorize('/api/workspace/zcode/connect','POST',{})).toThrow();
 expect(()=>authorize('/api/workspace/sessions/'+workspace+'/zcode/stop','POST',{})).toThrow();
 expect(()=>authorize('/api/workspace/projects/'+room+'/zcode')).toThrow();
 expect(()=>authorize('/api/workspace/projects/'+room+'/zcode/models')).toThrow();
 expect(()=>authorize('/api/workspace/sessions/'+workspace+'/zcode/messages','POST',{text:'test'})).toThrow();
 for(const agent of ['zcode','antigravity','deepseek','constructor'])
  expect(()=>authorize('/api/workspace/sessions','POST',{projectId:room,requestId,agent,title:'test'})).toThrow();
 expect(authorize('/api/workspace/sessions','POST',{projectId:room,requestId,agent:'codex',title:'test'})).toMatchObject({operation:'workspace.createSession'});
});
