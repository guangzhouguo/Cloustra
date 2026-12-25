import {randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {afterEach,expect,it,vi} from 'vitest';
import {ZCodeAdapter} from '../src/server/adapters/zcode';
import {ZCodeNative} from '../src/server/zcode-native';
import {HostZCode} from '../src/server/zcode-runtime';
import {DesktopWorkspace} from '../src/server/desktop-workspace';
import {WorkspaceStore} from '../src/server/agent-workspace';

// Run a real stdio child without consulting the host's CLI, settings or databases.
// Only the child appends to history. The desktop index deliberately stays stale.
const fakeCli=String.raw`
const fs=require('node:fs'),path=require('node:path'),{DatabaseSync}=require('node:sqlite');
const root=path.resolve(__dirname,'../..'),cwd=path.join(root,'workspace');
const scenario=fs.readFileSync(path.join(root,'scenario'),'utf8');
const dbPath=path.join(root,'.zcode','cli','db','db.sqlite');
const probe=process.env.ZCODE_SESSION_DB_PATH!==dbPath;
if(process.argv[2]!=='app-server'||process.cwd()!==fs.realpathSync(probe?process.env.HOME:cwd))throw Error('unexpected invocation');
if(probe&&process.env.ZCODE_SESSION_DB_PATH!==path.join(process.env.HOME,'.zcode','cli','db','db.sqlite'))throw Error('unsafe database');
if(process.env.ZCODE_DATA_BASE_DIR!==root||process.env.HOME===root)
 throw Error('expected the verified database with isolated runtime settings');
const log=path.join(root,'calls');
let current={providerId:'test',modelId:'test'};
const available=[
 {ref:current,label:'Default'},
 {ref:{providerId:'other',modelId:'nested/alternate'},providerLabel:'Demo',label:'Alternative',privateConfig:'must not return',
  reasoning:{levels:[{value:'low'},{value:'high'}],defaultLevel:'high'}},
 {ref:{providerId:'other',modelId:'blocked'},disabledReason:'not configured'},
 {ref:{providerId:'malformed',modelId:''}}
];
let sessionId,inputId,title='Test',stopped=false,resumed=false;
let mode=['edit','guarded','yolo','plan','unknown'].includes(scenario)?scenario:'build',execution;
function persist(content){
 const db=new DatabaseSync(dbPath);
 try{
  db.prepare("INSERT OR IGNORE INTO session VALUES(?,?,?,100,NULL,NULL,NULL,'interactive')").run(sessionId,title,cwd);
  const seq=1+db.prepare('SELECT COUNT(*) AS n FROM message').get().n,msg='m'+seq;
  db.prepare('INSERT INTO message VALUES(?,?,100,100,?,?)').run(msg,sessionId,seq,
    JSON.stringify({role:'user',anchor:{sourceCommandId:inputId,turnId:msg},semantics:{kind:'user_prompt',uiVisibility:'visible'}}));
  db.prepare('INSERT INTO part VALUES(?,?,?,100,100,1,?)').run('p'+seq,msg,sessionId,JSON.stringify({type:'text',text:content}));
  if(scenario==='final-answer'){
   db.prepare('INSERT INTO message VALUES(?,?,200,500,?,?)').run('answer'+seq,sessionId,seq+1,JSON.stringify({
    role:'assistant',parentID:msg,anchor:{turnId:msg},finish:'stop',time:{completed:300},
    semantics:{kind:'assistant_response',uiVisibility:'visible'}}));
   const part=db.prepare('INSERT INTO part VALUES(?,?,?,200,500,?,?)');
   part.run('result'+seq,'answer'+seq,sessionId,1,JSON.stringify({type:'text',text:'Done'}));
   part.run('end'+seq,'answer'+seq,sessionId,2,JSON.stringify({type:'step-finish',reason:'stop'}));
  }
 }finally{db.close();}
}
function snapshot(){
 const busy=scenario==='busy'||inputId&&scenario==='hold'&&!stopped;
 return {session:{sessionId,status:busy?'running':'idle',workspace:{workspacePath:cwd,workspaceKey:cwd}},
  settings:{mode:{current:mode},model:{current}},runtime:{eventSeq:inputId?1:0}};
}
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
 const {id,method,params}=JSON.parse(line);
 fs.appendFileSync(log,JSON.stringify({method,params})+'\n');
 const reply=result=>process.stdout.write(JSON.stringify({id,result})+'\n');
 switch(method){
  case 'session/create':
  case 'session/resume':{
   const guide=path.join(process.env.HOME,'.zcode','AGENTS.md');
   if(fs.existsSync(guide))fs.appendFileSync(log,JSON.stringify({method:'fixture/guide',params:fs.readFileSync(guide,'utf8')})+'\n');
   sessionId=params.sessionId;
   resumed=method==='session/resume';
   const {session}=snapshot();
   if(scenario==='redirect-id')session.sessionId='sess_unrelated';
   if(scenario==='redirect-path')session.workspace.workspacePath=root;
   return reply({session,settings:{model:{available}}});
  }
  case 'session/setModel':
   if(scenario!=='ignored')current=params.model;
   if(scenario==='wrong-level')current.options={reasoningLevel:'high'};
   return reply(snapshot());
  case 'session/read':{
   const state=snapshot();
   if(scenario==='read-redirect')state.session.workspace.workspacePath=root;
   return reply(state);
  }
  case 'session/send':
   inputId=params.inputId;
   persist(params.content);
   if(scenario==='lost-ack')process.exit(1);
   return reply({accepted:true,sessionId});
  case 'session/stop':stopped=true;return reply({sessionId,stopped:true});
  case 'session/events':
   if(execution)return reply({events:[
    {sessionId,seq:1,type:'session.updated',payload:execution},
    {sessionId,seq:2,type:'turn.started',payload:{inputId}},
    {sessionId,seq:3,type:'turn.completed',payload:{inputId,resultType:'success'}}
   ]});
   return reply({events:inputId?[{sessionId,seq:1,type:'turn.completed',payload:{inputId:scenario==='stale'?'previous':inputId,
    resultType:stopped?'interrupted':'success'}}]:[]});
  case 'v4/command':
   if(params.type==='sendText'){
    inputId=params.commandId;
    mode=params.payload.mode;
    execution={mode,planEnabled:scenario==='ignored-plan'?false:params.payload.planEnabled};
    persist(params.payload.text);
    if(scenario==='lost-ack')process.exit(1);
    return reply({commandId:inputId,status:'accepted',result:{type:'inputAccepted',delivery:'startNow',
     inputId:scenario==='stale'?'previous':inputId}});
   }
   if(params.type==='stop'){stopped=true;return reply({commandId:params.commandId,status:'accepted'});}
   if(params.type!=='renameSession'||!inputId&&!resumed)throw Error('unexpected or premature command');
   if(scenario==='rename-lost')process.exit(1);
   if(scenario!=='rename-ignored')title=params.payload.title;
   return reply({status:scenario==='rename-refused'?'rejected':'accepted',commandId:params.commandId});
  case 'v4/sessionsIndex/reconcile':
   return reply({sessions:[{sessionId:scenario==='wrong-index'?'sess_other':sessionId,exists:true,deleted:scenario==='deleted',title}]});
  default: throw Error('Unexpected request '+method);
 }
});
`;

const homes:string[]=[];
afterEach(()=>{for(const path of homes.splice(0))rmSync(path,{recursive:true,force:true,maxRetries:3});});

function fixture(scenario='success'){
 const home=realpathSync(mkdtempSync(join(tmpdir(),'zc-native-')));
 homes.push(home);
 const cwd=join(home,'workspace'),id='sess_'+randomUUID();
 const indexRoot=join(home,'.zcode','v2'),dbRoot=join(home,'.zcode','cli','db'),bundle=join(home,'resources','glm');
 for(const dir of [cwd,indexRoot,dbRoot,bundle])mkdirSync(dir,{recursive:true});
 const cli=join(bundle,'zcode.cjs');
 writeFileSync(cli,fakeCli);
 writeFileSync(join(home,'scenario'),scenario);
 const index=new DatabaseSync(join(indexRoot,'tasks-index.sqlite'));
 const db=new DatabaseSync(join(dbRoot,'db.sqlite'));
 try{
  index.exec(`CREATE TABLE tasks(workspace_key TEXT,workspace_path TEXT,workspace_identity TEXT,host_id TEXT,
    task_id TEXT,title TEXT,updated_at INTEGER,archived INTEGER,deleted INTEGER,cli_deleted INTEGER,PRIMARY KEY(workspace_key,task_id))`);
  index.prepare("INSERT INTO tasks VALUES(?,?,NULL,'local',?,'Existing',100,0,0,0)").run(cwd,cwd,id);
  db.exec(`CREATE TABLE session(id TEXT PRIMARY KEY,title TEXT,directory TEXT,time_updated INTEGER,parent_id TEXT,time_archived INTEGER,time_deleted INTEGER,task_type TEXT);
    CREATE TABLE message(id TEXT PRIMARY KEY,session_id TEXT,time_created INTEGER,time_updated INTEGER,sequence INTEGER,data TEXT);
    CREATE TABLE part(id TEXT PRIMARY KEY,message_id TEXT,session_id TEXT,time_created INTEGER,time_updated INTEGER,sequence INTEGER,data TEXT)`);
  db.prepare("INSERT INTO session VALUES(?,'Existing',?,100,NULL,NULL,NULL,'interactive')").run(id,cwd);
 }finally{index.close();db.close();}
 const path=join(home,'calls');
 const calls=(method:string)=>existsSync(path)?readFileSync(path,'utf8').trim().split('\n')
  .map(line=>JSON.parse(line)).filter(item=>item.method===method).map(item=>item.params):[];
 const restart=()=>new HostZCode(home,()=>cli);
 return {home,cwd,id,calls,restart,runtime:restart(),cli};
}

it('renames only the original ZCode session and confirms its title through the native index without a turn',async()=>{
 const {runtime,id,cwd,calls}=fixture('yolo');
 const title='原会话 · Updated';
 await runtime.rename(id,cwd,title,()=>{});
 expect(calls('session/resume')).toEqual([{sessionId:id,workspace:{workspaceKey:cwd,workspacePath:cwd},mcpServers:[]}]);
 expect(calls('session/read')).toEqual([{sessionId:id}]);
 expect(calls('v4/command')).toEqual([expect.objectContaining({type:'renameSession',sessionId:id,
   workspace:{workspaceKey:cwd,workspacePath:cwd},clientId:'cloustra',commandId:expect.any(String),payload:{title}})]);
 expect(calls('v4/sessionsIndex/reconcile')).toEqual([{workspaceId:cwd,sessionIds:[id]}]);
 for(const method of ['session/create','session/send','session/setMode','session/setModel','fixture/guide'])expect(calls(method)).toEqual([]);
});

it.each(['busy','redirect-path','redirect-id','read-redirect'])('refuses rename before dispatch for %s',async scenario=>{
 const {runtime,id,cwd,calls}=fixture(scenario);
 await expect(runtime.rename(id,cwd,'No',()=>{})).rejects.toMatchObject({code:scenario==='busy'?'BUSY':'SESSION'});
 expect(calls('v4/command')).toEqual([]);
});

it.each(['rename-ignored','rename-refused','rename-lost','deleted','wrong-index'])('does not retry or confirm an uncertain rename (%s)',async scenario=>{
 const {runtime,id,cwd,calls}=fixture(scenario);
 await expect(runtime.rename(id,cwd,'No',()=>{})).rejects.toMatchObject({delivery:'unknown'});
 expect(calls('v4/command')).toHaveLength(1);
 expect(calls('session/send')).toEqual([]);
});

it('requires an existing local binding and rechecks authorization before changing a title',async()=>{
 const {runtime,id,cwd,home,calls}=fixture();
 await expect(runtime.rename(id,home,'No',()=>{})).rejects.toMatchObject({code:'SESSION'});
 const workspaceId=randomUUID();
 await expect(runtime.rename('sess_'+workspaceId,cwd,'No',()=>{},workspaceId)).rejects.toMatchObject({code:'SESSION'});
 expect(calls('session/resume')).toEqual([]);
 await expect(runtime.rename(id,cwd,'No',()=>{if(calls('session/read').length)throw Error('revoked');})).rejects.toThrow('revoked');
 expect(calls('v4/command')).toEqual([]);
 await runtime.rename(id,cwd,'Yes',()=>{});
 expect(calls('v4/command')).toHaveLength(1);
});

it('never falls back from an owner-backed connection to renaming through another process',async()=>{
 const {home,cli,id,cwd,calls}=fixture();
 const request=vi.fn(async()=>({}));
 const runtime=new HostZCode(home,()=>cli,{available:()=>true,request});
 await expect(runtime.rename(id,cwd,'No',()=>{})).rejects.toMatchObject({code:'SETUP'});
 expect(request).not.toHaveBeenCalled();
 expect(calls('session/resume')).toEqual([]);
});

it('lists native models on demand in a disposable database without sending or changing a desktop session',async()=>{
 const {runtime,cwd,calls}=fixture();
 await runtime.connection();
 expect(calls('session/create')).toHaveLength(0);
 const [one,two]=await Promise.all([runtime.creationModels(),runtime.creationModels()]);
 expect(one).toEqual([{id:'test/test',name:'Default · test'},
   {id:'other/nested/alternate',name:'Alternative · Demo',reasoningLevels:['low','high'],defaultReasoningLevel:'high'}]);
 expect(two).toEqual(one);
 expect(await runtime.creationModels()).toEqual(one);
 expect(calls('fixture/guide')).toEqual([]);
 expect(calls('session/create')).toHaveLength(1);
 const creation=calls('session/create')[0];
 expect(creation.workspace.workspacePath).not.toBe(cwd);
 expect(creation).toMatchObject({mode:'build',persistence:'deferred',mcpServers:[],toolAllowlist:['Read']});
 for(const method of ['session/send','session/setModel','session/resume'])expect(calls(method)).toEqual([]);
});

it.each([['low','low'],[undefined,'high']])('selects and verifies a native model with effort %s before first dispatch',async(reasoningLevel,expected)=>{
 const {runtime,cwd,calls}=fixture();
 const workspaceId=randomUUID(),id='sess_'+workspaceId;
 const sent=await runtime.send(id,cwd,'chosen',()=>{},{workspaceId,linked:false,recoverable:true,requestId:randomUUID(),
   model:'other/nested/alternate',reasoningLevel});
 expect(await sent.finished).toBe(true);
 expect(calls('session/setModel')).toEqual([{sessionId:id,persistAsWorkspaceLastUsed:false,
   model:{providerId:'other',modelId:'nested/alternate',options:{reasoningLevel:expected}}}]);
 expect(calls('session/send')).toHaveLength(1);
});

it.each([
 ['success','other/blocked','low'],['success','other/nested/alternate','invalid'],
 ['ignored','other/nested/alternate','low'],['wrong-level','other/nested/alternate','low']
])('refuses unsupported or silently changed model options before send (%s %s %s)',async(scenario,model,reasoningLevel)=>{
 const {runtime,cwd,calls,id}=fixture(scenario);
 const workspaceId=randomUUID();
 await expect(runtime.send('sess_'+workspaceId,cwd,'never',()=>{},{workspaceId,linked:false,recoverable:true,
   requestId:randomUUID(),model,reasoningLevel})).rejects.toMatchObject({code:'MODEL',delivery:'not-sent'});
 const count=calls('session/setModel').length;
 await expect(runtime.send(id,cwd,'never',()=>{},{linked:true,requestId:randomUUID(),model})).rejects.toMatchObject({code:'MODEL',delivery:'not-sent'});
 expect(calls('session/setModel')).toHaveLength(count);
 expect(calls('session/send')).toEqual([]);
});

it('resumes the indexed desktop ID on each turn and keeps the input identity, history and image reference',async()=>{
 const {runtime,id,cwd,calls,restart}=fixture();
 expect(await runtime.connection()).toMatchObject({state:'ready',desktop:'resume',canCreate:true});
 expect(calls('session/create')).toHaveLength(0);
 const requestId=randomUUID(),image=join(cwd,'image.png');
 writeFileSync(image,'fixture');
 const first=await runtime.send(id,cwd,'one',()=>{},{linked:true,requestId,images:[image]});
 expect(first.sessionId).toBe(id);
 expect(await first.finished).toBe(true);
 const reopened=restart();
 await expect(reopened.send(id,cwd,'one',()=>{},{linked:true,requestId})).rejects.toMatchObject({delivery:'unknown'});
 expect(calls('session/send')).toHaveLength(1);
 const second=await reopened.send(id,cwd,'two',()=>{},{linked:true,requestId:randomUUID()});
 expect(await second.finished).toBe(true);
 expect(calls('session/resume').map(p=>p.sessionId)).toEqual([id,id]);
 expect(calls('session/create')).toHaveLength(0);
 expect(calls('session/send')[0]).toMatchObject({sessionId:id,inputId:requestId,content:'one',attachments:[{type:'image',path:image}]});
 expect(runtime.history(id,cwd,10).desktopIndex).toBe('indexed');
 expect(runtime.history(id,cwd,10).items.map(item=>item.text)).toEqual(['one','two']);
},15000);

it('creates once under the reserved ID and resumes that ID before desktop indexing catches up',async()=>{
 const {runtime,cwd,calls,restart}=fixture();
 const workspaceId=randomUUID(),id='sess_'+workspaceId,requestId=randomUUID(),title='测试会话';
 await runtime.create(id,cwd);
 const first=await runtime.send(id,cwd,'first',()=>{},{workspaceId,linked:false,recoverable:true,requestId,title});
 expect(first.sessionId).toBe(id);
 expect(await first.finished).toBe(true);
 const resumed=restart();
 expect(resumed.recover(id,cwd,requestId)).toBe(id);
 expect(resumed.recover(id,cwd,randomUUID())).toBeUndefined();
 const second=await resumed.send(id,cwd,'next',()=>{},{workspaceId,linked:true,requestId:randomUUID()});
 expect(second).toMatchObject({pollProgress:true});
 expect(await second.finished).toBe(true);
 expect(calls('session/create')).toEqual([expect.objectContaining({sessionId:id,mode:'build',persistence:'deferred',mcpServers:[]})]);
 expect(calls('session/resume').map(p=>p.sessionId)).toEqual([id]);
 expect(calls('session/send').map(p=>p.sessionId)).toEqual([id,id]);
 expect(calls('v4/command')).toContainEqual(expect.objectContaining({type:'renameSession',sessionId:id,payload:expect.objectContaining({title})}));
 expect(calls('v4/sessionsIndex/reconcile').length).toBeGreaterThan(0);
},15000);

it.each(['stale','deleted'])('does not treat a %s turn or index response as confirmation',async scenario=>{
 const {runtime,cwd,calls}=fixture(scenario);
 const workspaceId=randomUUID(),id='sess_'+workspaceId;
 const turn=await runtime.send(id,cwd,'one',()=>{},{workspaceId,linked:false,recoverable:true,requestId:randomUUID()});
 expect(await turn.finished).toBe(false);
 expect(turn.failure?.()).toBe('delivery_unknown');
 expect(calls('session/send')).toHaveLength(1);
 expect(calls('session/events')).toHaveLength(1);
 if(scenario==='deleted')expect(calls('v4/sessionsIndex/reconcile')).toHaveLength(1);
});

it('rejects missing or mismatched desktop bindings without creating a replacement',async()=>{
 const {runtime,id,cwd,home,calls}=fixture();
 for(const [source,dir] of [[id,home],['sess_'+randomUUID(),cwd]]){
  await expect(runtime.send(source,dir,'no',()=>{},{linked:true,requestId:randomUUID()})).rejects.toMatchObject({delivery:'not-sent'});
 }
 await expect(runtime.send('sess_'+randomUUID(),cwd,'no',()=>{},{linked:false,recoverable:true,workspaceId:randomUUID(),requestId:randomUUID()}))
  .rejects.toMatchObject({delivery:'not-sent'});
 expect(calls('session/resume')).toEqual([]);
 expect(calls('session/create')).toEqual([]);
 expect(calls('session/send')).toEqual([]);
});

it.each(['redirect-id','redirect-path','unknown'])('refuses a different native identity after %s',async scenario=>{
 const {runtime,id,cwd,calls}=fixture(scenario);
 await expect(runtime.send(id,cwd,'no',()=>{},{linked:true,requestId:randomUUID()})).rejects.toMatchObject({delivery:'not-sent'});
 expect(calls('session/resume')).toHaveLength(1);
 expect(calls('session/send')).toHaveLength(0);
 expect(calls('session/create')).toHaveLength(0);
});

it.each(['yolo','edit','guarded'])('resumes %s for conversation without inheriting automatic edits or changing the original mode',async mode=>{
 const {home,id,cwd,calls,cli}=fixture(mode);
 const verify=vi.fn(async(_path:string)=>true);
 const runtime=new ZCodeNative(home,()=>cli,new ZCodeAdapter({zcodeHome:join(home,'.zcode')}),verify);
 const requestId=randomUUID();
 const turn=await runtime.send(id,cwd,'continue',()=>{},{linked:true,requestId});
 expect(await turn.finished).toBe(true);
 expect(calls('session/resume')).toEqual([
   expect.objectContaining({sessionId:id}),
   expect.objectContaining({sessionId:id,toolAllowlist:['Read'],mcpServers:[]})
 ]);
 expect(calls('session/send')).toEqual([expect.objectContaining({sessionId:id,inputId:requestId,content:'continue'})]);
 const next=randomUUID();
 const second=await runtime.send(id,cwd,'continue',()=>{},{linked:true,requestId:next});
 expect(await second.finished).toBe(true);
 expect(calls('session/resume').slice(2)).toEqual([expect.objectContaining({sessionId:id,toolAllowlist:['Read']})]);
 expect(calls('session/send').map(p=>p.inputId)).toEqual([requestId,next]);
 expect(verify.mock.calls).toEqual([[cli],[cli],[cli],[cli]]);
 expect(calls('session/setMode')).toEqual([]);
 expect(calls('session/create')).toEqual([]);
},15000);

it.each(['build','plan'])('reopens a previously limited conversation in normal %s mode before dispatching once',async mode=>{
 const {home,id,cwd,calls,cli}=fixture('yolo');
 const verify=vi.fn(async()=>true);
 const runtime=new ZCodeNative(home,()=>cli,new ZCodeAdapter({zcodeHome:join(home,'.zcode')}),verify);
 const send=async(text:string)=>{
  const turn=await runtime.send(id,cwd,text,()=>{},{linked:true,requestId:randomUUID()});
  expect(await turn.finished).toBe(true);
 };
 await send('first');
 writeFileSync(join(home,'scenario'),mode);
 await send('switched');
 await send('normal');
 expect(calls('session/resume').map(p=>p.toolAllowlist)).toEqual([undefined,['Read'],['Read'],undefined,undefined]);
 expect(verify).toHaveBeenCalledTimes(4);
 expect(calls('session/send').map(p=>p.content)).toEqual(['first','switched','normal']);
 expect(calls('session/setMode')).toHaveLength(0);
},20000);

it('revalidates the CLI before and after limited resume and never retries a rejected turn',async()=>{
 const {home,id,cwd,calls,cli}=fixture('guarded');
 const verify=vi.fn(async()=>true);
 const runtime=new ZCodeNative(home,()=>cli,new ZCodeAdapter({zcodeHome:join(home,'.zcode')}),verify);
 const send=(text:string)=>runtime.send(id,cwd,text,()=>{},{linked:true,requestId:randomUUID()});
 expect(await (await send('first')).finished).toBe(true);
 verify.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
 await expect(send('changed during resume')).rejects.toMatchObject({code:'MODE',delivery:'not-sent'});
 expect(calls('session/resume').slice(2)).toEqual([expect.objectContaining({toolAllowlist:['Read']})]);
 expect(await (await send('verified again')).finished).toBe(true);
 verify.mockResolvedValue(false);
 await expect(send('untrusted')).rejects.toMatchObject({code:'MODE',delivery:'not-sent'});
 expect(calls('session/send').map(p=>p.content)).toEqual(['first','verified again']);
 expect(calls('session/create')).toHaveLength(0);
},20000);

it('keeps a limited mode hint local to the verified path and drops it after a short idle period',async()=>{
 const {home,id,cwd,calls,cli}=fixture('edit');
 let path=cli;
 const verify=vi.fn(async(_path:string)=>true);
 const runtime=new ZCodeNative(home,()=>path,new ZCodeAdapter({zcodeHome:join(home,'.zcode')}),verify);
 const send=(folder:string)=>runtime.send(id,folder,'continue',()=>{},{linked:true,requestId:randomUUID()});
 expect(await (await send(cwd)).finished).toBe(true);
 await expect(send(home)).rejects.toMatchObject({code:'SESSION',delivery:'not-sent'});
 expect(calls('session/resume')).toHaveLength(2);
 path=join(home,'resources','glm','updated.cjs');
 writeFileSync(path,fakeCli);
 expect(await (await send(cwd)).finished).toBe(true);
 expect(verify.mock.calls).toEqual([[cli],[cli],[path],[path]]);
 const clock=vi.spyOn(performance,'now').mockReturnValue(performance.now()+6*60_000);
 try{expect(await (await send(cwd)).finished).toBe(true);}finally{clock.mockRestore();}
 expect(calls('session/resume').map(p=>p.toolAllowlist)).toEqual([undefined,['Read'],undefined,['Read'],undefined,['Read']]);
 expect(calls('session/send')).toHaveLength(3);
},20000);

it('does not send in an unattended mode on a CLI without verified allowlist support',async()=>{
 const {runtime,id,cwd,calls}=fixture('yolo');
 await expect(runtime.send(id,cwd,'no',()=>{},{linked:true,requestId:randomUUID()}))
   .rejects.toMatchObject({code:'MODE',delivery:'not-sent'});
 expect(calls('session/send')).toHaveLength(0);
 expect(calls('session/create')).toHaveLength(0);
});

it('rechecks authorization after opening the CLI and immediately before dispatch',async()=>{
 const {runtime,id,cwd,calls}=fixture();
 const check=()=>{if(calls('session/read').length)throw Error('revoked');};
 await expect(runtime.send(id,cwd,'no',check,{linked:true,requestId:randomUUID()})).rejects.toMatchObject({delivery:'not-sent'});
 expect(calls('session/read').length).toBeGreaterThan(0);
 expect(calls('session/send')).toHaveLength(0);
});

it('does not resubmit an accepted input after a lost acknowledgement and recovers only the exact request',async()=>{
 const {runtime,cwd,home,calls,restart}=fixture('lost-ack');
 const workspaceId=randomUUID(),id='sess_'+workspaceId,requestId=randomUUID();
 await expect(runtime.send(id,cwd,'once',()=>{},{workspaceId,linked:false,recoverable:true,requestId,title:'Test'}))
   .rejects.toMatchObject({delivery:'unknown'});
 const resumed=restart();
 expect(resumed.recover(id,cwd,requestId)).toBe(id);
 expect(resumed.recover(id,cwd,randomUUID())).toBeUndefined();
 expect(resumed.recover(id,home,requestId)).toBeUndefined();
 expect(calls('session/send')).toHaveLength(1);
 expect(resumed.history(id,cwd,10,workspaceId)).toMatchObject({
  desktopIndex:'pending',items:[{role:'user',text:'once',clientRequestId:requestId}]
 });
 await expect(resumed.rename(id,cwd,'No',()=>{},randomUUID())).rejects.toMatchObject({code:'SESSION'});
 await resumed.rename(id,cwd,'Recovered',()=>{},workspaceId);
 expect(calls('v4/command')).toEqual([expect.objectContaining({type:'renameSession',sessionId:id,payload:{title:'Recovered'}})]);
 expect(calls('session/send')).toHaveLength(1);
});

it('rejects concurrent inputs and stops only the in-flight native task for this folder',async()=>{
 const {runtime,id,cwd,home,calls}=fixture('hold');
 const turn=await runtime.send(id,cwd,'busy',()=>{},{linked:true,requestId:randomUUID()});
 try{
  await expect(runtime.rename(id,cwd,'No',()=>{})).rejects.toMatchObject({code:'BUSY'});
  await expect(runtime.send(id,cwd,'duplicate',()=>{},{linked:true,requestId:randomUUID()})).rejects.toMatchObject({delivery:'not-sent'});
  expect(runtime.ownsTurn(id,cwd)).toBe(true);
  expect(runtime.ownsTurn(id,home)).toBe(false);
  await expect(runtime.stop(id,home)).rejects.toThrow();
  expect(calls('session/stop')).toEqual([]);
 }finally{await runtime.stop(id,cwd);}
 expect(await turn.finished).toBe(false);
 expect(turn.failure?.()).toBe('interrupted');
 expect(calls('session/stop')).toEqual([expect.objectContaining({sessionId:id})]);
 expect(calls('session/send')).toHaveLength(1);
},10000);

it.each(['unreadable','persisted'])('fails closed when an input receipt becomes %s just before sending',async state=>{
 const {runtime,id,cwd,home,calls}=fixture();
 const requestId=randomUUID();
 const check=()=>{
  if(!calls('session/read').length)return;
  const db=new DatabaseSync(join(home,'.zcode','cli','db','db.sqlite'));
  try{
   if(state==='unreadable')db.exec('DROP TABLE message');
   else db.prepare('INSERT INTO message VALUES(?,?,100,100,1,?)').run('m1',id,JSON.stringify({role:'user',anchor:{sourceCommandId:requestId}}));
  }finally{db.close();}
 };
 await expect(runtime.send(id,cwd,'no',check,{linked:true,requestId})).rejects.toMatchObject({delivery:'unknown'});
 expect(calls('session/read')).toHaveLength(1);
 expect(calls('session/send')).toHaveLength(0);
});

it('hides linked history and refuses sends if the desktop deletes a task while the CLI still has it',async()=>{
 const {runtime,id,cwd,home,calls}=fixture();
 const turn=await runtime.send(id,cwd,'one',()=>{},{linked:true,requestId:randomUUID()});
 expect(await turn.finished).toBe(true);
 expect(runtime.history(id,cwd,10).items).toHaveLength(1);
 const db=new DatabaseSync(join(home,'.zcode','v2','tasks-index.sqlite'));
 try{db.prepare('UPDATE tasks SET deleted=1 WHERE task_id=?').run(id);}finally{db.close();}
 expect(()=>runtime.history(id,cwd,10)).toThrow();
 await expect(runtime.send(id,cwd,'no',()=>{},{linked:true,requestId:randomUUID()})).rejects.toMatchObject({delivery:'not-sent'});
 expect(calls('session/send')).toHaveLength(1);
});

it('projects an active ZCode prompt then its completed reply on the original room ID even after leaving',async()=>{
 const {home,cwd,runtime,restart}=fixture('final-answer');
 const store=new WorkspaceStore(join(home,'rooms.sqlite')),project=store.importProject('test','Room',[cwd]);
 const room=new DesktopWorkspace('zcode',store,runtime,()=>{});
 try{
  const {session}=await room.createLinked(randomUUID(),project.id,'Example',cwd,undefined,()=>{});
  for(const seq of [1,3]){
   const sent=await room.sendMessage(session.id,{requestId:randomUUID(),text:'question'},()=>{});
   const running={id:'m'+seq,ordinal:seq,status:'inProgress'};
   expect(room.read(session.id,1)).toMatchObject({latestTurn:running,session:{id:session.id,state:'running',latestTurn:running}});
   expect(await sent?.finished).toBe(true);
   const completed={id:'answer'+seq,ordinal:seq+1,status:'completed',completedAt:'1970-01-01T00:00:00.300Z'};
   expect(store.getSession(session.id)?.summary).toMatchObject({state:'idle',latestTurn:completed});
   expect(new DesktopWorkspace('zcode',store,restart(),()=>{}).read(session.id,1)).toMatchObject({
    latestTurn:completed,session:{id:session.id,state:'idle',latestTurn:completed},
    items:[{id:'result'+seq,turnId:completed.id,role:'assistant'}]});
  }
 }finally{store.close();}
},15000);

it('keeps a new room bound through its initial history check and a restart before desktop refresh',async()=>{
 const {home,cwd,calls,restart}=fixture();
 const store=new WorkspaceStore(join(home,'rooms.sqlite'));
 const project=store.importProject('test','Room',[cwd]);
 const open=()=>new DesktopWorkspace('zcode',store,restart(),()=>{});
 try{
  const room=open();
  const {session}=await room.createLinked(randomUUID(),project.id,'Example',cwd,undefined,()=>{});
  expect(room.read(session.id).items).toEqual([]);
  expect(calls('session/create')).toHaveLength(0);
  for(const [workspace,text] of [[room,'first'],[open(),'second']] as const){
   const turn=await workspace.sendMessage(session.id,{requestId:randomUUID(),text},()=>{});
   expect(turn?.sessionId).toBe('sess_'+session.id);
   expect(await turn?.finished).toBe(true);
  }
  expect(open().read(session.id).desktopIndex).toBe('pending');
  const index=new DatabaseSync(join(home,'.zcode','v2','tasks-index.sqlite'));
  try{
   index.prepare("INSERT INTO tasks VALUES(?,?,NULL,'local',?,'Example',100,0,0,0)").run(cwd,cwd,'sess_'+session.id);
  }finally{index.close();}
  expect(open().read(session.id).desktopIndex).toBe('indexed');
  expect(open().read(session.id).items.map(item=>item.text)).toEqual(['first','second']);
  expect(calls('session/create')).toHaveLength(1);
  expect(calls('session/resume')).toHaveLength(1);
 }finally{store.close();}
},20000);

it('delivers the same Cloustra essentials on create and resume, independent of user text and project rules',async()=>{
 const {home,cwd,runtime,restart,calls}=fixture();
 const workspaceId=randomUUID(),id='sess_'+workspaceId;
 const rules=join(cwd,'AGENTS.md');
 writeFileSync(rules,'Existing project instructions');
 const messages=['你知道Mspace吗','How do I send a browser tab back to the original device? 返回原设备'];
 for(const [i,text] of messages.entries()){
  const result=await (i?restart():runtime).send(id,cwd,text,()=>{},{linked:!!i,recoverable:true,workspaceId,requestId:randomUUID()});
  expect(await result.finished).toBe(true);
 }
 expect(calls('session/send').map(p=>p.content)).toEqual(messages);
 const guides=calls('fixture/guide');
 expect(guides).toHaveLength(2);
 for(const guide of guides){
  expect(guide).toContain('Mspace');
  expect(guide).toContain('账号与密钥');
  expect(guide).toContain('云舱浏览器');
  expect(guide).not.toContain(home);
  expect(guide).not.toMatch(/cloustra_help|你知道|How do I send/);
 }
 expect(guides[0]).toContain('previews, annotations and versions');
 expect(guides[1]).not.toContain('previews, annotations and versions');
 expect(guides[1]).toContain('返回原设备');
 expect(readFileSync(rules,'utf8')).toBe('Existing project instructions');
 expect(existsSync(join(home,'.zcode','AGENTS.md'))).toBe(false);
},15000);

function verifiedFixture(scenario='success'){
 const data=fixture(scenario);
 const verify=vi.fn(async(_cli:string)=>true);
 const native=new ZCodeNative(data.home,()=>data.cli,new ZCodeAdapter({zcodeHome:join(data.home,'.zcode')}),verify);
 return {...data,native,verify};
}

it.each([
 ['plan','build',true],['ask','build',false],['autonomous','guarded',false],['full','yolo',false]
] as const)('applies %s on creation and resume with no project permission mutation',async(access,mode,planEnabled)=>{
 const {native,home,cwd,calls}=verifiedFixture();
 const workspaceId=randomUUID(),id='sess_'+workspaceId;
 const image=join(cwd,'image.png');
 writeFileSync(image,Buffer.from([137,80,78,71,13,10,26,10,0,0,0,0]));
 expect(await native.supportsModes()).toBe(true);
 for(const linked of [false,true]){
  if(linked)writeFileSync(join(home,'scenario'),access==='full'?'build':'yolo');
  const requestId=randomUUID();
  const turn=await native.send(id,cwd,'chosen',()=>{},{linked,requestId,workspaceId,recoverable:true,images:[image],
    zcodeSettings:{access,model:'other/nested/alternate',reasoningLevel:'low'}});
  expect(await turn.finished).toBe(true);
  expect(calls('v4/command').at(-1)).toMatchObject({sessionId:id,commandId:requestId,type:'sendText',
   payload:{text:'chosen',mode,planEnabled,attachments:[{ref:image,fileName:'image.png',mime:'image/png',bytes:12}]}});
 }
 expect(calls('session/create')).toEqual([expect.objectContaining({sessionId:id,mode:'build'})]);
 expect(calls('session/resume')).toEqual([{sessionId:id,workspace:{workspaceKey:cwd,workspacePath:cwd},mcpServers:[]}]);
 expect(calls('session/setModel')).toHaveLength(2);
 expect(calls('session/setMode')).toEqual([]);
 expect(calls('session/send')).toEqual([]);
},15000);

it('protects default access after full access and does not apply a cached read-only hint to an explicit mode',async()=>{
 const {native,id,cwd,calls}=verifiedFixture('yolo');
 for(const access of ['full','default','autonomous'] as const){
  const turn=await native.send(id,cwd,'check',()=>{},{linked:true,requestId:randomUUID(),zcodeSettings:{access}});
  expect(await turn.finished).toBe(true);
 }
 expect(calls('session/resume').map(p=>p.toolAllowlist)).toEqual([undefined,undefined,['Read'],undefined]);
 expect(calls('session/send')).toHaveLength(1);
 expect(calls('v4/command').map(p=>p.payload.mode)).toEqual(['yolo','guarded']);
},15000);

it('does not advertise or submit explicit modes on an unknown or changed CLI',async()=>{
 const {runtime,native,id,cwd,calls,verify}=verifiedFixture();
 expect((await runtime.connection()).zcodeModes).toBe(false);
 const options={linked:true,requestId:randomUUID(),zcodeSettings:{access:'full' as const}};
 await expect(runtime.send(id,cwd,'blocked',()=>{},options)).rejects.toMatchObject({code:'SETTINGS',delivery:'not-sent'});
 verify.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
 await expect(native.send(id,cwd,'changed',()=>{},options)).rejects.toMatchObject({code:'SETTINGS',delivery:'not-sent'});
 expect(calls('session/send')).toEqual([]);
 expect(calls('v4/command')).toEqual([]);
});

it.each(['lost-ack','stale','ignored-plan'])('does not resubmit or claim success for %s with V4 settings',async scenario=>{
 const {native,id,cwd,calls}=verifiedFixture(scenario);
 const turn=native.send(id,cwd,'one',()=>{},{linked:true,requestId:randomUUID(),zcodeSettings:{access:'plan'}});
 if(scenario==='ignored-plan'){
  const sent=await turn;
  expect(await sent.finished).toBe(false);
  expect(sent.failure()).toBe('delivery_unknown');
 }else await expect(turn).rejects.toMatchObject({delivery:'unknown'});
 expect(calls('v4/command')).toHaveLength(1);
 expect(calls('session/send')).toEqual([]);
});

it('stops explicit-mode turns using the same V4 transport',async()=>{
 const {native,id,cwd,calls}=verifiedFixture('hold');
 const turn=await native.send(id,cwd,'one',()=>{},{linked:true,requestId:randomUUID(),zcodeSettings:{access:'ask'}});
 await native.stop(id,cwd);
 expect(await turn.finished).toBe(false);
 expect(turn.failure()).toBe('interrupted');
 expect(calls('v4/command').map(p=>p.type)).toEqual(['sendText','stop']);
 expect(calls('session/stop')).toEqual([]);
});

it.each(['build','yolo'])('applies explicit read-only access, model and effort on the same %s session',async mode=>{
 const {home,id,cwd,calls,cli}=fixture(mode);
 const runtime=new ZCodeNative(home,()=>cli,new ZCodeAdapter({zcodeHome:join(home,'.zcode')}),async()=>true);
 const zcodeSettings={access:'read-only' as const,model:'other/nested/alternate',reasoningLevel:'low'};
 const turn=await runtime.send(id,cwd,'read',()=>{},{linked:true,requestId:randomUUID(),zcodeSettings});
 expect(await turn.finished).toBe(true);
 expect(calls('session/resume')).toEqual([expect.objectContaining({sessionId:id,toolAllowlist:['Read']})]);
 expect(calls('session/setModel')).toEqual([{sessionId:id,persistAsWorkspaceLastUsed:false,
   model:{providerId:'other',modelId:'nested/alternate',options:{reasoningLevel:'low'}}}]);
 expect(calls('session/setMode')).toEqual([]);
 expect(calls('session/send')).toEqual([expect.objectContaining({sessionId:id,content:'read'})]);
 expect(calls('session/create')).toEqual([]);
},15000);

it('does not silently send with broader tools or a different model when the requested options cannot be verified',async()=>{
 const {id,cwd,runtime,calls}=fixture('wrong-level');
 const options={linked:true,requestId:randomUUID()};
 await expect(runtime.send(id,cwd,'unsafe',()=>{},{...options,zcodeSettings:{access:'read-only'}}))
  .rejects.toMatchObject({delivery:'not-sent'});
 await expect(runtime.send(id,cwd,'stale',()=>{},{...options,zcodeSettings:{model:'other/blocked'}}))
  .rejects.toMatchObject({code:'MODEL',delivery:'not-sent'});
 await expect(runtime.send(id,cwd,'wrong',()=>{},{...options,zcodeSettings:{model:'other/nested/alternate',reasoningLevel:'low'}}))
  .rejects.toMatchObject({code:'MODEL',delivery:'not-sent'});
 expect(calls('session/send')).toEqual([]);
},15000);

it('lets the composer override draft settings and change effort on a resumed workspace chat',async()=>{
 const {home,cwd,calls,restart}=fixture();
 const store=new WorkspaceStore(join(home,'rooms.sqlite'));
 const project=store.importProject('test','Room',[cwd]);
 const room=new DesktopWorkspace('zcode',store,restart(),()=>{});
 try{
  const {session}=await room.createLinked(randomUUID(),project.id,'Example',cwd,undefined,()=>{},undefined,'other/nested/alternate','high');
  expect(room.read(session.id).zcodeModel).toEqual({model:'other/nested/alternate',reasoningLevel:'high'});
  for(const reasoningLevel of ['low','high']){
   const sent=await room.sendMessage(session.id,{text:'test',requestId:randomUUID(),
    zcodeSettings:{model:'other/nested/alternate',reasoningLevel}},()=>{});
   expect(await sent?.finished).toBe(true);
  }
  expect(calls('session/setModel').map(p=>p.model.options.reasoningLevel)).toEqual(['low','high']);
  expect(calls('session/send').map(p=>p.sessionId)).toEqual(['sess_'+session.id,'sess_'+session.id]);
 }finally{store.close();}
},15000);

it('reads only the model choice for the bound conversation and tolerates old or malformed entries',()=>{
 const {home,cwd,id,runtime}=fixture();
 expect(runtime.history(id,cwd,10).zcodeModel).toBeUndefined();
 const db=new DatabaseSync(join(home,'.zcode','cli','db','db.sqlite'));
 try{
  db.exec('CREATE TABLE session_entry(id TEXT,session_id TEXT,type TEXT,data TEXT,time_updated INTEGER,time_created INTEGER)');
  const insert=db.prepare("INSERT INTO session_entry VALUES('1',?,'runtime/model_selection',?,1,1)");
  const settings={modelSelection:{providerId:'demo',modelId:'one',options:{reasoningLevel:'high',other:'internal'}}};
  insert.run('sess_elsewhere',JSON.stringify(settings));
  expect(runtime.history(id,cwd,10).zcodeModel).toBeUndefined();
  insert.run(id,JSON.stringify(settings));
  expect(runtime.history(id,cwd,10).zcodeModel).toEqual({model:'demo/one',reasoningLevel:'high'});
  db.exec("UPDATE session_entry SET data='bad json'");
  expect(runtime.history(id,cwd,10).zcodeModel).toBeUndefined();
 }finally{db.close();}
});

it('enforces read-only creation access on create and resume without changing project mode',async()=>{
 const {home,cwd,cli,calls,runtime}=fixture();
 const store=new WorkspaceStore(join(home,'rooms.sqlite'));
 const project=store.importProject('test','Room',[cwd]);
 const room=new DesktopWorkspace('zcode',store,runtime,()=>{});
 try{
  const {session}=await room.createLinked(randomUUID(),project.id,'Example',cwd,undefined,()=>{},undefined,'other/nested/alternate','low','read-only');
  const first={text:'first',requestId:randomUUID()};
  await expect(room.sendMessage(session.id,first,()=>{})).rejects.toMatchObject({code:'READ_ONLY',delivery:'not-sent'});
  expect(calls('session/send')).toEqual([]);
  const verified=new ZCodeNative(home,()=>cli,new ZCodeAdapter({zcodeHome:join(home,'.zcode')}),async()=>true);
  runtime.send=(id,path,text,check,options={})=>verified.send(id,path,text,check,options);
  for(const message of [first,{text:'second',requestId:randomUUID()}]){
   const sent=await room.sendMessage(session.id,message,()=>{});
   expect(await sent?.finished).toBe(true);
  }
  expect(calls('session/create')).toEqual([expect.objectContaining({toolAllowlist:['Read'],mode:'build'})]);
  expect(calls('session/resume')).toEqual([expect.objectContaining({sessionId:'sess_'+session.id,toolAllowlist:['Read']})]);
  expect(calls('session/setModel')).toMatchObject([{model:{modelId:'nested/alternate',options:{reasoningLevel:'low'}}}]);
  expect(calls('session/setMode')).toEqual([]);
 }finally{store.close();}
},15000);
