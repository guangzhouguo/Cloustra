import {afterEach,describe,expect,it,vi} from 'vitest';
import {existsSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import type {CommandRecord,RunSnapshot,TaskRecord} from '../src/server/orchestration/types.js';
import {OrchestrationStore} from '../src/server/orchestration/store.js';

vi.mock('../scripts/orchestration-ui-preview.ts',()=>({
  startOrchestrationPreview:vi.fn(()=>{throw new Error('No HTTP in oracle tests.');}),
  preparePreviewDirectory:vi.fn(()=>{throw new Error('No runtime in oracle tests.');}),
  savePrivateJson:vi.fn(),
}));
vi.mock('playwright-core',()=>({chromium:{launch:vi.fn(()=>{throw new Error('No browser in oracle tests.');})}}));
import {checkP9Cancellation,parseP9LiveArgs,readP9Snapshot,type P9ExecutionEvent} from '../scripts/orchestration-p9-live.ts';
import {startOrchestrationPreview,preparePreviewDirectory,savePrivateJson} from '../scripts/orchestration-ui-preview.ts';
import {chromium} from 'playwright-core';

const directories:string[]=[];
afterEach(()=>{
  expect(startOrchestrationPreview).not.toHaveBeenCalled();expect(preparePreviewDirectory).not.toHaveBeenCalled();
  expect(chromium.launch).not.toHaveBeenCalled();expect(savePrivateJson).not.toHaveBeenCalled();
  vi.restoreAllMocks();vi.clearAllMocks();for(const directory of directories.splice(0))rmSync(directory,{recursive:true,force:true});
});
const error=(code:string)=>expect.objectContaining({code});
function pair(){
  const task=(id:string,status:TaskRecord['status']):TaskRecord=>({id,runId:'run',taskKey:id,capability:'analysis',instruction:'Compute the given sum.',acceptance:'Show arithmetic.',status,attempt:1,revision:1,dependsOnTaskIds:[],feedback:null,resultId:status==='accepted'?'artifact':null});
  const command=(id:string,role:'main'|'worker',status:CommandRecord['status'],taskId:string|null):CommandRecord=>({id,runId:'run',dedupeKey:id,role,taskId,attempt:taskId?1:null,input:'Frozen command input.',status,clientMessageId:'client-'+id,threadId:'thread-'+id,turnId:'turn-'+id,output:status==='completed'?'Original terminal output.':null,errorCode:null,epoch:1,createdAt:10,taskRevision:taskId?1:null,dependencyBindings:[],submissionState:'may_have_started',retryOf:null,supersededBy:null});
  const before:RunSnapshot={run:{id:'run',objective:'Compute the given sums.',status:'running',limits:{maxTasks:4,maxAttempts:2,maxMainTurns:8,maxParallelWorkers:2},mainThreadId:'thread-main',mainTurns:1,finalReport:null,ownContribution:null,blockedReason:null,createdAt:1,updatedAt:20},
    tasks:[task('accepted','accepted'),task('active','running')],
    commands:[command('main','main','completed',null),command('accepted-worker','worker','completed','accepted'),command('active-worker','worker','acked','active')],
    artifacts:[{id:'artifact',runId:'run',taskId:'accepted',attempt:1,taskRevision:1,commandId:'accepted-worker',content:'Original accepted evidence.',sha256:'a'.repeat(64),createdAt:15,dependencyBindings:[]}],
    events:[{sequence:1,runId:'run',key:'created',type:'run.created',payload:{},handled:true,createdAt:1}],
    clarifications:[],userInputs:[],userInputResolutions:[],peerConsultations:[],peerReplies:[],peerReviews:[]};
  const after=structuredClone(before);after.run.status='cancelled';after.run.updatedAt=30;
  after.cancellation={runId:'run',requestId:'cancel-request',requestedAt:30,reason:'Stop this run.'};
  after.tasks[1].status='cancelled';after.commands[2].status='unknown';after.commands[2].errorCode='RPC_TIMEOUT';
  const trace:P9ExecutionEvent[]=[{type:'turn/start',at:20,commandId:'active-worker',role:'worker',threadId:'thread-active-worker',turnId:'turn-active-worker',afterCancellation:false},
    {type:'turn/interrupt',at:31,commandId:'active-worker',role:'worker',threadId:'thread-active-worker',turnId:'turn-active-worker',afterCancellation:true}];
  return {before,after,trace};
}

describe('P9 live opt-in and argument contract',()=>{
  it.each([[],['--data-dir','/private/case','--codex','/private/codex'],['--data-dir','/private/case','--live','--codex','/private/codex']].map(args=>({args})))('requires --live first: $args',({args})=>{
    expect(()=>parseP9LiveArgs(args)).toThrow(error('P9_LIVE_OPT_IN_REQUIRED'));
  });
  it.each([
    ['--live'],['--live','--data-dir','/private/case','--codex'],
    ['--live','--data-dir','/private/case','--codex','/private/codex','--extra','x'],
    ['--live','--data-dir','/private/case','--data-dir','/private/other'],
    ['--live','--codex','/private/codex','--codex','/private/other'],
    ['--live','--data-dir','/private/case','--unknown','/private/codex'],
    ['--live','--data-dir','','--codex','/private/codex'],
  ].map(args=>({args})))('rejects incomplete, duplicate or unsupported arguments: $args',({args})=>{
    expect(()=>parseP9LiveArgs(args)).toThrow(error('P9_ARGUMENTS_INVALID'));
  });
  it.each([
    ['--live','--data-dir','relative','--codex','/private/codex'],
    ['--live','--data-dir','/private/case','--codex','relative'],
  ].map(args=>({args})))('requires absolute paths: $args',({args})=>expect(()=>parseP9LiveArgs(args)).toThrow(error('P9_ABSOLUTE_PATH_REQUIRED')));
  it('accepts either distinct flag order without executing or creating anything',()=>{
    const expected={dataDir:'/private/case',codexBin:'/private/codex'};
    expect(parseP9LiveArgs(['--live','--data-dir',expected.dataDir,'--codex',expected.codexBin])).toEqual(expected);
    expect(parseP9LiveArgs(['--live','--codex',expected.codexBin,'--data-dir',expected.dataDir])).toEqual(expected);
  });
});

describe('P9 read-only snapshot',()=>{
  it('reads the four cancellation columns for only the requested run and leaves database rows unchanged',()=>{
    const directory=mkdtempSync(join(tmpdir(),'p9-read-snapshot-'));directories.push(directory);const path=join(directory,'state.sqlite');
    const store=new OrchestrationStore(path,{now:()=>123});
    const first=store.createRun({id:'first',objective:'First objective.'}),second=store.createRun({id:'second',objective:'Other objective.'});
    store.requestUiCancel(first.id,{requestId:'cancel-first',reason:'First reason.'});store.requestUiCancel(second.id,{requestId:'cancel-second',reason:'Other reason.'});
    const expected=store.snapshot(first.id);store.close();
    const db=new DatabaseSync(path,{readOnly:true});
    const rows=()=>({runs:db.prepare('SELECT * FROM runs ORDER BY id').all(),cancel:db.prepare('SELECT * FROM run_cancellations ORDER BY run_id').all(),receipts:db.prepare('SELECT * FROM ui_requests ORDER BY request_id').all(),version:db.prepare('PRAGMA user_version').get()});
    try{const before=rows();expect(readP9Snapshot(path,first.id)).toEqual(expected);expect(rows()).toEqual(before);
      expect(readP9Snapshot(path,second.id).cancellation).toEqual({runId:'second',requestId:'cancel-second',requestedAt:123,reason:'Other reason.'});
      expect(()=>readP9Snapshot(path,'missing')).toThrow();expect(rows()).toEqual(before);
    }finally{db.close();}
  });
  it('does not invent a cancellation for an uncancelled run or create a missing database',()=>{
    const directory=mkdtempSync(join(tmpdir(),'p9-read-missing-'));directories.push(directory);const path=join(directory,'state.sqlite');
    const store=new OrchestrationStore(path),run=store.createRun({objective:'Not cancelled.'});store.close();
    expect(readP9Snapshot(path,run.id).cancellation).toBeUndefined();
    const absent=join(directory,'absent.sqlite');expect(()=>readP9Snapshot(absent,run.id)).toThrow();expect(existsSync(absent)).toBe(false);
  });
  it('uses one read transaction when cancellation commits between core and interaction table reads',()=>{
    const directory=mkdtempSync(join(tmpdir(),'p9-read-atomic-'));directories.push(directory);const path=join(directory,'state.sqlite');
    const store=new OrchestrationStore(path),run=store.createRun({objective:'Cancel concurrently with snapshot reading.'}),before=store.snapshot(run.id);
    let injected=false;const original=DatabaseSync.prototype.prepare;
    const spy=vi.spyOn(DatabaseSync.prototype,'prepare').mockImplementation(function(this:DatabaseSync,sql:string){
      if(!injected&&/^SELECT body FROM clarifications /i.test(sql)){
        injected=true;store.requestUiCancel(run.id,{requestId:'cancel-during-read',reason:'Concurrent cancellation.'});
      }
      return original.call(this,sql);
    });
    try{const snapshot=readP9Snapshot(path,run.id);expect(injected).toBe(true);expect(snapshot).toEqual(before);
      expect(store.snapshot(run.id).cancellation?.requestId).toBe('cancel-during-read');
    }finally{spy.mockRestore();store.close();}
  });
});

describe('P9 cancellation business-state oracle',()=>{
  it('allows unknown as business cancellation, without claiming remote terminal confirmation',()=>{
    const {before,after,trace}=pair(),result=checkP9Cancellation(before,after,trace);
    expect(result).toMatchObject({cancelledPermanently:true,allBusinessHistoryPreserved:true,noNewCommands:true});
    expect(after.commands[2].status).toBe('unknown');expect(result).not.toHaveProperty('allTerminalsConfirmed');expect(result).not.toHaveProperty('allClosed');
  });
  it.each(['completed','failed'] as const)('allows a late native %s with its raw output retained and no business write',status=>{
    const {before,after,trace}=pair();after.commands[2].status=status;after.commands[2].output='Raw late output.';after.commands[2].errorCode=status==='failed'?'TURN_INTERRUPTED':null;
    trace.push({type:'turn/completed',at:32,commandId:'active-worker',role:'worker',threadId:after.commands[2].threadId!,turnId:after.commands[2].turnId!,status:status==='failed'?'interrupted':'completed',afterCancellation:true});
    expect(checkP9Cancellation(before,after,trace).allBusinessHistoryPreserved).toBe(true);
  });
  it.each(['run','cancellation-run','missing-cancellation','status'] as const)('rejects cancellation identity failure: %s',kind=>{
    const {before,after,trace}=pair();if(kind==='run')after.run.id='other';if(kind==='cancellation-run')after.cancellation!.runId='other';if(kind==='missing-cancellation')delete after.cancellation;if(kind==='status')after.run.status='running';
    expect(()=>checkP9Cancellation(before,after,trace)).toThrow();
  });
  it.each(['append','remove','replace','reorder'] as const)('rejects %s of an existing command set',kind=>{
    const {before,after,trace}=pair();if(kind==='append')after.commands.push({...after.commands[2],id:'extra'});if(kind==='remove')after.commands.pop();if(kind==='replace')after.commands[2].id='replacement';if(kind==='reorder')after.commands.reverse();
    expect(()=>checkP9Cancellation(before,after,trace)).toThrow(error('P9_NEW_COMMAND_AFTER_CANCEL'));
  });
  it.each(['clientMessageId','runId','threadId','input','dedupeKey','retryOf','supersededBy'] as const)('rejects mutation of active command %s',field=>{
    const {before,after,trace}=pair();after.commands[2][field]='changed';
    expect(()=>checkP9Cancellation(before,after,trace)).toThrow(error(field==='threadId'?'P9_THREAD_ID_CHANGED':'P9_COMMAND_IDENTITY_CHANGED'));
  });
  it.each(['threadId','turnId'] as const)('rejects removing a known %s',field=>{
    const {before,after,trace}=pair();after.commands[2][field]=null;expect(()=>checkP9Cancellation(before,after,trace)).toThrow();
  });
  it('allows recovering an initially unknown exact turn binding without changing command identity',()=>{
    const {before,after,trace}=pair();before.commands[2].turnId=null;expect(checkP9Cancellation(before,after,trace).noNewCommands).toBe(true);
  });
  it.each(['output','status','errorCode','turnId','epoch'] as const)('rejects rewriting a preexisting terminal %s',field=>{
    const {before,after,trace}=pair();Object.assign(after.commands[0],{[field]:field==='epoch'?2:field==='status'?'failed':'changed'});
    expect(()=>checkP9Cancellation(before,after,trace)).toThrow();
  });
  it.each(['role','taskId','attempt','taskRevision','workerRound','workerProtocol','kind','consultationId','consultationAttempt','createdAt','dependencyBindings','clarificationBindings'] as const)('rejects frozen active execution contract mutation: %s',field=>{
    const {before,after,trace}=pair();const changes:Record<typeof field,unknown>={role:'main',taskId:'other-task',attempt:2,taskRevision:2,workerRound:1,workerProtocol:'consultation-v1',kind:'consultation',consultationId:'other-consultation',consultationAttempt:2,createdAt:99,dependencyBindings:[{taskId:'other',resultId:'foreign',attempt:1,taskRevision:1,sha256:'b'.repeat(64)}],clarificationBindings:[{questionId:'foreign',sha256:'c'.repeat(64)}]};
    Object.assign(after.commands[2],{[field]:changes[field]});expect(()=>checkP9Cancellation(before,after,trace)).toThrow();
  });
  it.each(['artifacts','clarifications','userInputs','userInputResolutions','peerConsultations','peerReplies','peerReviews'] as const)('rejects a late business write to %s',field=>{
    const {before,after,trace}=pair();Object.assign(after,{[field]:[...(after[field]??[]),{id:'late-business-record'}]});
    expect(()=>checkP9Cancellation(before,after,trace)).toThrow();
  });
  it.each(['artifacts','clarifications','userInputs','userInputResolutions','peerConsultations','peerReplies','peerReviews'] as const)('rejects removing or replacing preserved %s history',field=>{
    const {before,after,trace}=pair();const preserved=field==='artifacts'?before.artifacts:[{id:'historical-record',sha256:'a'.repeat(64)}];
    Object.assign(before,{[field]:preserved});Object.assign(after,{[field]:[]});expect(()=>checkP9Cancellation(before,after,trace)).toThrow();
    Object.assign(after,{[field]:[{...preserved[0],sha256:'b'.repeat(64)}]});expect(()=>checkP9Cancellation(before,after,trace)).toThrow();
  });
  it.each(['accepted-status','accepted-contract','running-status','round','new-task'] as const)('rejects task history mutation: %s',kind=>{
    const {before,after,trace}=pair();if(kind==='accepted-status')after.tasks[0].status='cancelled';if(kind==='accepted-contract')after.tasks[0].instruction='Changed';if(kind==='running-status')after.tasks[1].status='running';if(kind==='round')after.tasks[1].workerRound=1;if(kind==='new-task')after.tasks.push({...after.tasks[1],id:'new'});
    expect(()=>checkP9Cancellation(before,after,trace)).toThrow();
  });
  it('rejects consuming another main turn after cancellation',()=>{
    const {before,after,trace}=pair();after.run.mainTurns++;expect(()=>checkP9Cancellation(before,after,trace)).toThrow(error('P9_MAIN_BUDGET_CHANGED'));
  });
  it.each(['objective','limits','leadPolicy','strategy','mainThreadId','createdAt'] as const)('rejects rewriting frozen run %s',field=>{
    const {before,after,trace}=pair();const values={objective:'Changed objective.',limits:{...after.run.limits,maxMainTurns:16},leadPolicy:{id:'multi-agent-lead',version:4,sha256:'a'.repeat(64)},strategy:{mode:'direct',reason:'Changed',acceptance:'Changed',ownWork:'Changed',commandId:'main',createdAt:99},mainThreadId:'different-thread',createdAt:99};
    Object.assign(after.run,{[field]:values[field]});expect(()=>checkP9Cancellation(before,after,trace)).toThrow();
  });
  it.each(['sequence','runId','key','type','payload','createdAt','missing'] as const)('rejects rewriting a previous event %s',field=>{
    const {before,after,trace}=pair();if(field==='missing')after.events=[];else Object.assign(after.events[0],{[field]:field==='sequence'||field==='createdAt'?99:field==='payload'?{tampered:true}:'changed'});
    expect(()=>checkP9Cancellation(before,after,trace)).toThrow();
  });
  it('allows an old event handled flag to advance while retaining its immutable audit fields',()=>{
    const {before,after,trace}=pair();before.events[0].handled=false;expect(checkP9Cancellation(before,after,trace).allBusinessHistoryPreserved).toBe(true);
  });
  it.each(['finalReport','ownContribution'] as const)('preserves a prior %s instead of replacing or clearing it',field=>{
    const {before,after,trace}=pair();before.run[field]='Original report evidence.';after.run[field]=before.run[field];expect(checkP9Cancellation(before,after,trace).originalReportPreserved).toBe(true);
    after.run[field]='Rewritten.';expect(()=>checkP9Cancellation(before,after,trace)).toThrow(error('P9_REPORT_HISTORY_CHANGED'));
    after.run[field]=null;expect(()=>checkP9Cancellation(before,after,trace)).toThrow(error('P9_REPORT_HISTORY_CHANGED'));
  });
  it.each(['runTurn','turn/start','thread/start'])('rejects a new %s flagged after cancellation',type=>{
    const {before,after,trace}=pair();trace.push({type,at:31,commandId:'active-worker',role:'worker',afterCancellation:true});expect(()=>checkP9Cancellation(before,after,trace)).toThrow(error('P9_EXECUTED_AFTER_CANCEL'));
  });
  it.each(['runTurn','turn/start','thread/start'])('rejects a later %s even when its cancellation flag is wrong',type=>{
    const {before,after,trace}=pair();trace.push({type,at:after.cancellation!.requestedAt+100,commandId:'active-worker',role:'worker',afterCancellation:false});
    expect(()=>checkP9Cancellation(before,after,trace)).toThrow(error('P9_EXECUTED_AFTER_CANCEL'));
  });
});
