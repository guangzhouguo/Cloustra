import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { chromium, type Browser, type Page } from 'playwright-core';
import type { OrchestrationDetail } from '../src/shared/orchestration.js';
import type { RunSnapshot } from '../src/server/orchestration/types.js';
import type { AdapterFactory } from '../src/server/orchestration/runtime.js';
import type { OwnedCodexDependencies, OwnedProcessLaunch } from '../src/server/orchestration/codex-adapter.js';
import { startOrchestrationPreview, preparePreviewDirectory, savePrivateJson } from './orchestration-ui-preview.ts';
import { checkP3ProcessAudits } from './orchestration-p3-live.ts';

const failure = (code: string) => Object.assign(new Error(code), { code });
function ensure(value: unknown, code: string): asserts value { if (!value) throw failure(code); }
const sha = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export interface P9ExecutionEvent {
  type: string; at: number; commandId: string; role: string;
  threadId?: string; turnId?: string; status?: string; afterCancellation?: boolean;
}
export function readP9Snapshot(database: string, runId: string): RunSnapshot {
  const db = new DatabaseSync(database, { readOnly: true });
  try {
    db.exec('PRAGMA query_only=ON; BEGIN');
    const run = db.prepare('SELECT body FROM runs WHERE id=?').get(runId);
    ensure(run, 'P9_RUN_MISSING');
    const records = (table: string) => db.prepare(`SELECT body FROM ${table} WHERE run_id=? ORDER BY rowid`).all(runId).map(row => JSON.parse(String(row.body)));
    const row = db.prepare('SELECT * FROM run_cancellations WHERE run_id=?').get(runId);
    return {
      run: JSON.parse(String(run.body)),
      ...(row ? {cancellation:{runId:String(row.run_id),requestId:String(row.request_id),requestedAt:Number(row.requested_at),reason:String(row.reason)}} : {}),
      tasks: records('tasks'), commands: records('commands'), artifacts: records('artifacts'),
      clarifications: records('clarifications'), userInputs: records('user_inputs'), userInputResolutions: records('user_input_resolutions'),
      peerConsultations: records('peer_consultations'), peerReplies: records('peer_replies'), peerReviews: records('peer_reviews'),
      events: db.prepare('SELECT * FROM events WHERE run_id=? ORDER BY sequence').all(runId).map(row => ({
        sequence:Number(row.sequence),runId:String(row.run_id),key:String(row.event_key),type:String(row.type),
        payload:JSON.parse(String(row.payload)),handled:row.handled===1,createdAt:Number(row.created_at),
      })),
    };
  } finally { db.close(); }
}

/** Independent business-state invariant; remote termination needs separate evidence. */
export function checkP9Cancellation(before: RunSnapshot, after: RunSnapshot, trace: P9ExecutionEvent[]) {
  ensure(after.run.id === before.run.id && after.run.status === 'cancelled' && after.cancellation
    && after.cancellation.runId === after.run.id, 'P9_CANCELLATION_MISSING');
  ensure(JSON.stringify(after.commands.map(c => c.id)) === JSON.stringify(before.commands.map(c => c.id)), 'P9_NEW_COMMAND_AFTER_CANCEL');
  ensure(after.run.mainTurns === before.run.mainTurns, 'P9_MAIN_BUDGET_CHANGED');
  for (const field of ['artifacts','clarifications','userInputs','userInputResolutions','peerConsultations','peerReplies','peerReviews'] as const) {
    ensure(JSON.stringify(before[field] ?? []) === JSON.stringify(after[field] ?? []), 'P9_LATE_BUSINESS_WRITE_' + field.toUpperCase());
  }
  ensure(after.tasks.length === before.tasks.length, 'P9_TASK_COUNT_CHANGED');
  for (const task of before.tasks) {
    const expected = { ...task, status: task.status === 'accepted' ? 'accepted' : 'cancelled' };
    ensure(JSON.stringify(after.tasks.find(t => t.id === task.id)) === JSON.stringify(expected), 'P9_TASK_HISTORY_CHANGED');
  }
  for (const command of before.commands) {
    const current = after.commands.find(c => c.id === command.id)!;
    const frozen = ({status:_status,output:_output,errorCode:_error,submissionState:_submission,turnId:_turn,threadId:_thread,...fields}:typeof command) => fields;
    ensure(JSON.stringify(frozen(current)) === JSON.stringify(frozen(command)), 'P9_COMMAND_IDENTITY_CHANGED');
    ensure(!command.threadId || current.threadId === command.threadId, 'P9_THREAD_ID_CHANGED');
    ensure(!command.turnId || current.turnId === command.turnId, 'P9_TURN_ID_CHANGED');
    ensure(command.status !== 'completed' && command.status !== 'failed' || JSON.stringify(current) === JSON.stringify(command), 'P9_PREEXISTING_TERMINAL_CHANGED');
  }
  ensure(after.run.finalReport === before.run.finalReport && after.run.ownContribution === before.run.ownContribution, 'P9_REPORT_HISTORY_CHANGED');
  const frozenRun = ({status:_status,blockedReason:_reason,blockedByCommandId:_blocked,updatedAt:_updated,mainThreadId:_thread,...fields}:RunSnapshot['run']) => fields;
  ensure(JSON.stringify(frozenRun(before.run)) === JSON.stringify(frozenRun(after.run))
    && (!before.run.mainThreadId || before.run.mainThreadId === after.run.mainThreadId), 'P9_RUN_HISTORY_CHANGED');
  for (const event of before.events) {
    const current = after.events.find(value => value.sequence === event.sequence);
    ensure(current && (!event.handled || current.handled) && JSON.stringify({...current,handled:event.handled}) === JSON.stringify(event), 'P9_EVENT_HISTORY_CHANGED');
  }
  ensure(trace.every(e => !(e.afterCancellation || e.at > after.cancellation!.requestedAt)
    || !['runTurn','turn/start','thread/start'].includes(e.type)), 'P9_EXECUTED_AFTER_CANCEL');
  return { commands: after.commands.length, tasks: after.tasks.length, artifacts: after.artifacts.length,
    cancelledPermanently: true, allBusinessHistoryPreserved: true, noNewCommands: true, noNewExecutionAfterCancellation: true,
    acceptedTargetsPreserved: true, originalReportPreserved: true };
}

export function parseP9LiveArgs(args: string[]) {
  ensure(args[0] === '--live', 'P9_LIVE_OPT_IN_REQUIRED');
  const values: Record<string,string> = {};
  ensure(args.length === 5, 'P9_ARGUMENTS_INVALID');
  for (let i = 1; i < args.length; i += 2) {
    ensure(['--data-dir','--codex'].includes(args[i]) && !(args[i] in values) && args[i+1], 'P9_ARGUMENTS_INVALID');
    values[args[i]] = args[i+1];
  }
  ensure(isAbsolute(values['--data-dir'] ?? '') && isAbsolute(values['--codex'] ?? ''), 'P9_ABSOLUTE_PATH_REQUIRED');
  return { dataDir: values['--data-dir'], codexBin: values['--codex'] };
}
function freshDirectory(directory: string) {
  ensure(isAbsolute(directory) && !existsSync(directory), 'P9_NEW_DIRECTORY_REQUIRED');
  for (let current = resolve(directory); ; current = dirname(current)) {
    ensure(!existsSync(current) || !lstatSync(current).isSymbolicLink(), 'P9_SYMLINK_REJECTED');
    ensure(!existsSync(join(current,'run.json')) && !existsSync(join(current,'orchestration.sqlite')), 'P9_EXISTING_RUN_REJECTED');
    if (current === dirname(current)) break;
  }
  mkdirSync(directory, { recursive:true, mode:0o700 });
  ensure((lstatSync(directory).mode & 0o077) === 0 && lstatSync(directory).uid === process.getuid?.(), 'P9_PRIVATE_DIRECTORY_REQUIRED');
}
async function until<T>(read: () => T | Promise<T>, ready: (value:T)=>boolean, timeout=240000):Promise<T> {
  const end = Date.now()+timeout;
  for (;;) { const value=await read(); if(ready(value))return value; ensure(Date.now()<end,'P9_TIMEOUT'); await delay(500); }
}

export const P9_PARALLEL_OBJECTIVE = '这是取消运行的合成协议演练。主Agent必须选择delegated，恰好创建两个独立且无依赖任务，taskKey为series和squares，同批并行。series的任务是按1到120逐项给出前n个正整数之和，并用公式n*(n+1)/2核对每行；squares的任务是按1到120逐项给出前n个平方数之和，并用公式n*(n+1)*(2n+1)/6核对每行。每个worker只依据给定数学规则，按合同返回结果与证据，不提问、不使用工具、不省略中间行。先派发并yield waiting，后续主Agent只在收到结果后独立核验。不要替worker提前执行这两项任务，不要增加额外任务。';

export async function runP9Live(options:{dataDir:string;codexBin:string}) {
  freshDirectory(options.dataDir);
  const previewDir=join(options.dataDir,'preview'),dataDir=join(previewDir,'orchestration'),database=join(dataDir,'orchestration.sqlite');
  const modulePath=(name:string)=>join(root,'dist/server/server/orchestration',name+'.js');
  const compiled=await import(pathToFileURL(modulePath('owned-runtime')).href) as typeof import('../src/server/orchestration/owned-runtime.js');
  const native=await import(pathToFileURL(modulePath('codex-adapter')).href) as typeof import('../src/server/orchestration/codex-adapter.js');
  const release=JSON.parse(readFileSync(join(root,'dist/server/release-info.json'),'utf8'));
  const trace:P9ExecutionEvent[]=[],mutations:{path:string;body:any}[]=[];
  const evidence:Record<string,any>={schemaVersion:1,passed:false,startedAt:Date.now(),compiledBuildId:release.buildId,
    binarySha256:sha(readFileSync(options.codexBin)),scope:'Real compiled service, browser, MCP main and two concurrent native workers. Browser cancellation response loss and service-instance restart. No model result is simulated.'};
  let runId='',preview:Awaited<ReturnType<typeof startOrchestrationPreview>>|undefined,browser:Browser|undefined,page:Page|undefined,failed:unknown;
  const cancelled=()=>runId&&existsSync(database)&&Boolean(readP9Snapshot(database,runId).cancellation);
  const log=(event:P9ExecutionEvent)=>{ensure(trace.length<256,'P9_TRACE_LIMIT');trace.push(event);savePrivateJson(join(options.dataDir,'trace.private.json'),trace);};
  const makeFactory=():AdapterFactory=>{
    const factory=compiled.createOwnedAdapterFactory({codexBin:options.codexBin,dataDir,dbPath:database,
      dependenciesForCommand(command){
        const processFactory:NonNullable<OwnedCodexDependencies['processFactory']>=async(launch:OwnedProcessLaunch)=>{
          const connection=await native.createOwnedProcess(launch),rpc=connection.rpc;
          let threadId='';
          const add=(type:string,extra:Partial<P9ExecutionEvent>={})=>log({type,at:Date.now(),commandId:command.id,role:command.role,threadId,afterCancellation:Boolean(cancelled()),...extra});
          const unsubscribe=rpc.onEvent(event=>{
            const params=event.params as {threadId?:string;turn?:{id?:string;status?:string}};
            if(threadId&&params?.threadId===threadId&&params.turn?.id&&['turn/started','turn/completed'].includes(event.method))
              add(event.method,{turnId:params.turn.id,status:params.turn.status});
          });
          return {...connection,rpc:{
            get cursor(){return rpc.cursor;},
            async request<T>(method:string,params?:unknown,requestOptions?:{timeoutMs?:number}):Promise<T>{
              const input=params as {threadId?:string;turnId?:string}|undefined;
              if(method==='turn/start')threadId=input!.threadId!;
              if(['turn/start','thread/start','turn/interrupt'].includes(method))add(method,{threadId:input?.threadId,turnId:input?.turnId});
              const result = await rpc.request<T>(method,params,requestOptions);
              if(method==='thread/turns/list') {
                const turns=(result as {data?:Array<{id?:string;status?:string}>}).data;
                for(const turn of turns??[]) if(turn.id && turn.status)
                  add('native.turn.history',{threadId:input?.threadId,turnId:turn.id,status:turn.status});
              }
              return result;
            },
            notify:(method,params)=>rpc.notify(method,params),onEvent:listener=>rpc.onEvent(listener),
            waitForEvent:(predicate,waitOptions)=>rpc.waitForEvent(predicate,waitOptions),close:()=>rpc.close(),
          },async stop(){unsubscribe();await connection.stop();}};
        };
        return {processFactory};
      }});
    return Object.assign((...args:Parameters<AdapterFactory>)=>{
      const adapter=factory(...args),runTurn=adapter.runTurn.bind(adapter);
      adapter.runTurn=(request,accepted)=>{log({type:'runTurn',at:Date.now(),commandId:args[0].id,role:args[0].role,afterCancellation:Boolean(cancelled())});return runTurn(request,accepted);};
      return adapter;
    },{prepareRecovery:()=>factory.prepareRecovery()});
  };
  try{
    preparePreviewDirectory(previewDir,root);
    preview=await startOrchestrationPreview({projectRoot:root,dataDir:previewDir,codexBin:options.codexBin,adapterFactory:makeFactory()});
    ensure(preview.manifest.compiledBuildId===release.buildId,'P9_BUILD_MISMATCH');
    browser=await chromium.launch({channel:'chrome',headless:true});
    page=await browser.newPage({viewport:{width:1440,height:1100}});page.setDefaultTimeout(20000);
    page.on('request',request=>{const path=new URL(request.url()).pathname;if(request.method()==='POST'&&path.startsWith('/api/'))mutations.push({path,body:request.postDataJSON()});});
    await page.goto(preview.url);
    const skip=page.getByRole('button',{name:'稍后设置',exact:true});
    await Promise.race([skip.waitFor(),page.getByRole('button',{name:'打开多 Agent 协作',exact:true}).waitFor()]);
    if(await skip.isVisible())await skip.click();
    await page.getByRole('button',{name:'打开多 Agent 协作',exact:true}).click();
    await page.getByLabel('协作目标',{exact:true}).fill(P9_PARALLEL_OBJECTIVE);
    const creation=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/orchestration/runs'&&r.request().method()==='POST');
    await page.getByRole('button',{name:'创建协作任务',exact:true}).click();
    const created=await (await creation).json() as OrchestrationDetail;runId=created.run.id;
    const read=async()=>{const r=await page!.request.get(preview!.url+'/api/orchestration/runs/'+runId);ensure(r.ok(),'P9_READ_FAILED');return await r.json() as OrchestrationDetail;};
    await page.getByRole('button',{name:'执行下一批',exact:true}).click();
    await until(read,d=>!d.run.control.active&&d.tasks.length===2);
    const planned=readP9Snapshot(database,runId);
    ensure(planned.commands.length===1&&planned.commands[0].status==='completed'&&planned.tasks.every(t=>t.status==='queued'&&!t.dependsOnTaskIds.length),'P9_PLAN_INVALID');
    await page.getByRole('button',{name:'刷新协作记录',exact:true}).click();
    let resumeDropped=false;
    await page.route('**/api/orchestration/runs/'+runId+'/resume',async route=>{
      if(route.request().postDataJSON()?.mode==='continuous'&&!resumeDropped){
        const response=await route.fetch();ensure(response.ok(),'P9_RESUME_FAILED');resumeDropped=true;await route.abort('failed');
      } else await route.continue();
    });
    await page.getByRole('button',{name:'连续执行',exact:true}).click();
    await until(()=>resumeDropped,Boolean);
    await until(()=>page!.getByRole('button',{name:'重试同一次操作',exact:true}).isEnabled(),Boolean);
    await until(()=>new Set(trace.filter(e=>e.role==='worker'&&e.type==='turn/started').map(e=>e.commandId)).size===2
      && readP9Snapshot(database,runId).commands.filter(c=>c.role==='worker'&&c.status==='acked').length===2,Boolean);
    const before=readP9Snapshot(database,runId),workers=before.commands.filter(c=>c.role==='worker');
    ensure(workers.length===2&&workers.every(c=>c.status==='acked')&&!trace.some(e=>e.role==='worker'&&e.type==='turn/completed'),'P9_WORKERS_NOT_GENUINELY_ACTIVE');
    savePrivateJson(join(options.dataDir,'before-cancel.private.json'),before);
    let dropped=false;
    await page.route('**/api/orchestration/runs/'+runId+'/cancel',async route=>{
      if(!dropped){const response=await route.fetch();ensure(response.ok(),'P9_CANCEL_FAILED');dropped=true;await route.abort('failed');}
      else await route.continue();
    });
    await page.getByRole('button',{name:'取消运行',exact:true}).click();
    await page.getByLabel('取消原因',{exact:true}).fill('取消演练：停止当前并行运行并保留历史。');
    await page.getByRole('button',{name:'永久取消此运行',exact:true}).click();
    await until(()=>dropped&&Boolean(readP9Snapshot(database,runId).cancellation),Boolean);
    await until(async()=>await page!.getByRole('button',{name:'重试同一次操作',exact:true}).isEnabled()
      && (await page!.locator('.orchestration-pending').innerText()).includes('永久取消此运行'),Boolean);
    await preview.service.waitForIdle();
    const committed=readP9Snapshot(database,runId);
    ensure(dropped&&committed.cancellation,'P9_CANCELLATION_NOT_COMMITTED');
    ensure(trace.filter(e=>e.role==='worker'&&e.type==='turn/interrupt').length===2,'P9_EXACT_INTERRUPTS_MISSING');
    ensure(workers.every(c=>trace.some(e=>e.type==='turn/interrupt'&&e.commandId===c.id&&e.threadId===c.threadId&&e.turnId===c.turnId)), 'P9_INTERRUPT_IDENTITY_MISMATCH');
    ensure(!trace.some(e=>e.role==='worker'&&e.type==='turn/completed'&&e.status==='completed'&&e.at<committed.cancellation!.requestedAt),'P9_COMPLETED_BEFORE_CANCEL');
    const count=mutations.length;
    await page.reload();await page.getByRole('button',{name:'重试同一次操作',exact:true}).waitFor();
    ensure(mutations.length===count,'P9_RELOAD_POSTED');
    const replayReceipt=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/orchestration/runs/'+runId+'/cancel'
      && response.request().method()==='POST' && response.request().postDataJSON()?.requestId===committed.cancellation!.requestId);
    await page.getByRole('button',{name:'重试同一次操作',exact:true}).click();
    ensure((await replayReceipt).ok(),'P9_CANCEL_REPLAY_FAILED');
    await until(()=>page!.getByRole('button',{name:'重试同一次操作',exact:true}).count(),count=>count===0);
    await page.getByRole('region',{name:'取消记录',exact:true}).waitFor();
    const cancellations=mutations.filter(m=>m.path.endsWith('/cancel'));
    ensure(cancellations.length===2&&JSON.stringify(cancellations[0].body)===JSON.stringify(cancellations[1].body),'P9_REPLAY_IDENTITY_CHANGED');
    const beforeRestart=readP9Snapshot(database,runId),port=Number(new URL(preview.url).port);
    await preview.close();
    preview=await startOrchestrationPreview({projectRoot:root,dataDir:previewDir,port,codexBin:options.codexBin,adapterFactory:makeFactory()});
    ensure(preview.manifest.compiledBuildId===release.buildId,'P9_BUILD_CHANGED');
    await page.reload();await page.getByRole('region',{name:'取消记录',exact:true}).waitFor();
    ensure(JSON.stringify(readP9Snapshot(database,runId))===JSON.stringify(beforeRestart),'P9_RESTART_CHANGED_HISTORY');
    ensure(mutations.length===count+1,'P9_RESTART_POSTED');
    const current=await read();
    if(current.run.control.canReconcile){
      const receipt=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/orchestration/runs/'+runId+'/resume'
        && response.request().method()==='POST' && response.request().postDataJSON()?.mode==='reconcile');
      await page.getByRole('button',{name:'核对执行状态',exact:true}).click();
      ensure((await receipt).ok(),'P9_RECONCILE_FAILED');
      await preview.service.waitForIdle();
    }
    const final=readP9Snapshot(database,runId),detail=await read();
    ensure(detail.run.control.settled&&!detail.run.control.canResume&&!detail.run.control.canAccept&&!detail.run.control.canCancel,'P9_CANCEL_NOT_SETTLED');
    ensure(final.commands.filter(c=>c.role==='worker').every(c=>['completed','failed'].includes(c.status)),'P9_TERMINAL_NOT_CONFIRMED');
    const nativeTerminals=final.commands.filter(c=>c.role==='worker').map(command=>{
      const proof=trace.find(e=>e.commandId===command.id && e.threadId===command.threadId && e.turnId===command.turnId
        && ['turn/completed','native.turn.history'].includes(e.type)
        && (command.status==='completed'?e.status==='completed':['failed','interrupted'].includes(e.status??'')));
      ensure(proof,'P9_NATIVE_TERMINAL_PROOF_MISSING');
      return {source:proof.type,nativeStatus:proof.status,storedStatus:command.status};
    });
    const checks=checkP9Cancellation(before,final,trace);
    ensure(trace.filter(e=>e.type==='runTurn').length===3&&trace.filter(e=>e.type==='turn/start').length===3,'P9_DUPLICATE_EXECUTION');
    await page.getByRole('button',{name:'刷新协作记录',exact:true}).click();
    await page.getByRole('region',{name:'取消记录',exact:true}).scrollIntoViewIfNeeded();
    await page.getByRole('region',{name:'取消记录',exact:true}).getByText('已取消，执行记录已收尾',{exact:true}).waitFor();
    const screenshots:string[]=[];
    for(const [name,width,height] of [['desktop',1440,1100],['mobile',390,844]] as const){
      await page.setViewportSize({width,height});await page.getByRole('region',{name:'取消记录',exact:true}).scrollIntoViewIfNeeded();
      const fits=await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth&&document.body.scrollWidth<=innerWidth);
      ensure(fits,'P9_HORIZONTAL_OVERFLOW');
      const file=join(options.dataDir,name+'.private.png');writeFileSync(file,await page.screenshot({fullPage:false}),{mode:0o600,flag:'wx'});screenshots.push(file);
      const posts=mutations.length;await page.reload();await page.getByRole('region',{name:'取消记录',exact:true}).getByText('已取消，执行记录已收尾',{exact:true}).waitFor();ensure(mutations.length===posts,'P9_FINAL_RELOAD_POSTED');
    }
    const audit=checkP3ProcessAudits(dataDir,final);ensure(audit.passed,'P9_PROCESS_AUDIT_FAILED');
    savePrivateJson(join(options.dataDir,'final.private.json'),final);
    evidence.passed=true;evidence.checks=checks;evidence.processAudit=audit;evidence.genuineConcurrentWorkers=2;
    evidence.resumeResponseLostAfterCommit=true;evidence.cancelSupersededPendingResume=true;evidence.responseLostAfterCommit=true;evidence.replaySameBody=true;evidence.serviceRestarts=1;
    evidence.realTurns=3;evidence.newTurnsAfterCancellation=0;evidence.screenshots=screenshots;
    evidence.nativeWorkerTerminals=nativeTerminals;
    evidence.traceSha256=sha(JSON.stringify(trace));
  }catch(error){failed=error;evidence.errorCode=(error as {code?:string}).code??'P9_LIVE_FAILED';evidence.errorMessage=error instanceof Error?error.message.slice(0,1000):String(error);}
  finally{
    try{await browser?.close();evidence.browserClosed=true;}catch(error){failed??=error;evidence.passed=false;}
    try{await preview?.close();evidence.previewClosed=true;}catch(error){failed??=error;evidence.passed=false;}
    savePrivateJson(join(options.dataDir,'mutations.private.json'),mutations);
    if(runId&&existsSync(database))savePrivateJson(join(options.dataDir,'cleanup-snapshot.private.json'),readP9Snapshot(database,runId));
    evidence.finishedAt=Date.now();savePrivateJson(join(options.dataDir,'evidence.private.json'),evidence);
  }
  if(failed)throw failed;
  return evidence;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  void runP9Live(parseP9LiveArgs(process.argv.slice(2))).then(result=>process.stdout.write(JSON.stringify({passed:result.passed,realTurns:result.realTurns,processes:result.processAudit.processRecords})+'\n'))
    .catch(error=>{process.stderr.write(String(error?.code??'P9_LIVE_FAILED')+'\n');process.exitCode=1;});
}
