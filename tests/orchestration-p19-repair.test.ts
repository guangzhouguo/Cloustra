import {afterEach, expect, it} from 'vitest';
import {execFileSync} from 'node:child_process';
import {readFileSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {p13Fixture} from './helpers/p13-code.js';
import {DeepSeekRepairAdapter} from '../src/server/orchestration/deepseek-repair-adapter.js';
import type {DeepSeekCodeOptions} from '../src/server/orchestration/deepseek-code-adapter.js';
import {defaultCodeGatewayContract, gatewayHash} from '../src/server/orchestration/gateway-contract.js';

interface Context {
  round: number;
  baselineFiles?: {path:string;content:string|null;contentHash:string|null}[];
  files: {path: string; content: string | null; contentHash: string | null}[];
  previousOutcomeHash: string | null;
  feedback: {passed: boolean; state: string; receiptKey: string; treeHash: string; stdout: string; stderr: string} | null;
}
const fixtures: ReturnType<typeof fixture>[] = [];
function fixture(maxRounds = 3, values = [2, 1]) {
  const contract = defaultCodeGatewayContract();
  const f = p13Fixture(false, contract, c => {
    c.repair = {maxRounds};
    // These immutable tests execute in the actual host sandbox. A wrong proposal
    // fails for its implementation, rather than for a synthetic transport flag.
    writeFileSync(join(c.sourceRepo, 'tests.test.mjs'), 'import assert from "node:assert/strict"; import {worker} from "./worker.mjs"; assert.equal(worker,1,"worker implementation must equal one");\n');
    const git = (...args: string[]) => execFileSync('/usr/bin/git', args, {
      cwd: c.sourceRepo, encoding: 'utf8',
      env: {PATH: process.env.PATH, HOME: '/nonexistent', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null'},
    }).trim();
    git('add', 'tests.test.mjs');
    git('-c', 'user.name=P19', '-c', 'user.email=p19@example.invalid', 'commit', '-qm', 'Require correct worker implementation');
    c.baseline = git('rev-parse', 'HEAD');
  });
  let calls = 0;
  const contexts: Context[] = [];
  let changeProposal: ((p: any, context: Context) => void) | undefined;
  const adapter = (extra: Partial<DeepSeekCodeOptions> = {}) => new DeepSeekRepairAdapter({
    store: f.store, scope: f.workerScope, contract, commandId: f.worker.id,
    clientMessageId: f.worker.clientMessageId, input: f.worker.input,
    credential: async () => 'unit-secret',
    fetch: async (_url, init) => {
      calls++;
      const body = JSON.parse(String(init?.body));
      expect(body.tools).toBeUndefined();
      expect(JSON.stringify(body)).not.toContain('unit-secret');
      const raw = body.messages[0].content.split('Frozen host context JSON:\n')[1].split('\nReturn ONLY JSON matching schema: ')[0];
      const context: Context = JSON.parse(raw);
      contexts.push(context);
      const current = context.files.find(file => file.path === 'worker.mjs')!;
      const proposal = {
        summary: 'Implement the worker slot',
        files: [{path: 'worker.mjs', beforeHash: current.contentHash, content: `export const worker=${values[Math.min(calls - 1, values.length - 1)]};\n`}],
        output: {summary: 'Worker implementation proposal', tests: 'Host must verify declared tests', limits: 'Only the declared worker file changes'},
      };
      changeProposal?.(proposal, context);
      return new Response(JSON.stringify({
        id: `repair-provider-${f.worker.id}-${calls}`, model: 'deepseek-flash',
        choices: [{finish_reason: 'stop', message: {content: JSON.stringify(proposal)}}],
        usage: {prompt_tokens: 10, prompt_cache_hit_tokens: 0, completion_tokens: 20, total_tokens: 30},
      }));
    }, ...extra,
  });
  const dispatch = async (a: DeepSeekRepairAdapter) => {
    await a.start(); await a.prepareSubmission();
    const threadId = await a.createThread();
    f.store.beginSubmission(f.lease, f.worker.id);
    return a.runTurn({commandId: f.worker.id, clientMessageId: f.worker.clientMessageId, threadId, input: f.worker.input},
      id => { f.store.ackCommand(f.lease, f.worker.id, id); });
  };
  const recover = () => {
    f.store.markUnknown(f.lease, f.worker.id, 'TEST_ACK_LOST');
    f.store.releaseLease(f.lease);
    const lease = f.store.acquireLease(f.run.id, 'p19-recovery', 300000);
    const a = adapter({
      scope: {...f.workerScope, owner: lease.owner, epoch: lease.epoch},
      credential: async () => { throw Error('Recovery must not read a credential'); },
      fetch: async () => { throw Error('Recovery must not dispatch HTTP'); },
    });
    const receipt = f.store.repairReceipt(f.worker.id, 1)!;
    return {a, lease, receipt};
  };
  return Object.assign(Object.create(f) as typeof f, {
    adapter, dispatch, recover, contexts, callCount: () => calls,
    mutateProposal: (fn: typeof changeProposal) => {changeProposal = fn;},
    path: join(f.contract.workspaceRoot, 'workspaces/fix/worker.mjs'),
    outcome: (round: number) => f.store.codeRecord(f.run.id, `gateway-code-repair-outcome:${f.worker.id}:${round}`),
  });
}
const setup = (maxRounds = 3, values = [2, 1]) => {const f = fixture(maxRounds, values); fixtures.push(f); return f;};
afterEach(() => {for (const f of fixtures.splice(0)) {f.store.close(); rmSync(f.directory, {recursive: true, force: true});}});

it('repairs a real failed test using the current file snapshot and exact host feedback', async () => {
  const f = setup(), result = await f.dispatch(f.adapter());
  expect(result.status).toBe('completed');
  expect(f.callCount()).toBe(2);
  expect(f.contexts[0].feedback).toBeNull();
  const second = f.contexts[1], firstOutcome = f.outcome(1);
  expect(second.round).toBe(2);
  expect(second.baselineFiles).toEqual([{path:'worker.mjs',content:'export const worker=0;\n',contentHash:f.codeHash('export const worker=0;\n')}]);
  expect(second.files.find(file => file.path === 'worker.mjs')).toMatchObject({content: 'export const worker=2;\n', contentHash: f.codeHash('export const worker=2;\n')});
  expect(second.feedback).toMatchObject({passed: false, state: 'completed', receiptKey: firstOutcome.testReceipt});
  expect(second.feedback!.stdout + second.feedback!.stderr).toContain('worker implementation must equal one');
  expect(second.previousOutcomeHash).toBe(f.codeHash(firstOutcome));
  expect(readFileSync(f.path, 'utf8')).toBe('export const worker=1;\n');
  expect(readFileSync(join(f.source, 'worker.mjs'), 'utf8')).toBe('export const worker=0;\n');
  const first = f.store.repairReceipt(f.worker.id, 1)!, next = f.store.repairReceipt(f.worker.id, 2)!;
  expect(first.requestId).not.toBe(next.requestId);
  expect(result.turnId).toBe(first.requestId);
  expect(f.store.snapshot(f.run.id).commands.find(c => c.id === f.worker.id)?.turnId).toBe(first.requestId);
  const records = f.store.codeRecords(f.run.id), publication = records.find(r => r.key.startsWith('published:'))!;
  expect(records.filter(r => r.key.startsWith('test:')).map(r => r.value.passed)).toEqual([false, true]);
  expect(publication.value.testReceipt).toBe(f.outcome(2).testReceipt);
  expect(JSON.parse(JSON.parse(result.text!).evidence).repairRounds).toBe(2);
});

it('exhausts the frozen round limit without publication or a hidden extra request', async () => {
  const f = setup(2, [2, 3]), result = await f.dispatch(f.adapter());
  expect(result.status).toBe('failed'); expect(f.callCount()).toBe(2);
  expect(f.outcome(2)).toMatchObject({decision: 'stop', reason: 'CODE_REPAIR_LIMIT'});
  expect(f.store.repairReceipt(f.worker.id, 3)).toBeUndefined();
  expect(f.store.codeRecords(f.run.id).some(r => r.key.startsWith('published:'))).toBe(false);
  expect(readFileSync(f.path, 'utf8')).toBe('export const worker=3;\n');
});

it('recovers a round-two write ACK loss offline without replaying the earlier failed patch', async () => {
  const f = setup(); let injected = false;
  await expect(f.dispatch(f.adapter({codeFaultAfterEffect: key => {
    if (key.startsWith('effect:') && key.includes('_r2_') && !injected) {injected = true; throw Error('round two write ACK lost');}
  }}))).rejects.toThrow();
  expect(readFileSync(f.path, 'utf8')).toBe('export const worker=1;\n');
  const {a, receipt} = f.recover(), found = await a.reconcile(receipt.threadId, receipt.clientMessageId, receipt.requestId);
  expect(found.kind).toBe('terminal');
  if (found.kind === 'terminal') {expect(found.result.status).toBe('completed'); expect(found.result.turnId).toBe(receipt.requestId);}
  expect(f.callCount()).toBe(2);
  expect(f.store.codeRecords(f.run.id).filter(r => r.key.startsWith('effect:')).every(r => r.value.state === 'applied')).toBe(true);
  expect(f.outcome(1).decision).toBe('repair'); expect(f.outcome(2).decision).toBe('publish');
});

it('recovers publication-before-ACK exactly once using the saved latest round outcome', async () => {
  const f = setup();
  await expect(f.dispatch(f.adapter({onCodeStage: (stage, receipt) => {
    if (stage === 'after-outcome' && receipt.repairRound === 2) throw Error('publication ACK lost');
  }}))).rejects.toThrow();
  const before = f.store.codeRecords(f.run.id), {a, receipt} = f.recover();
  const found = await a.reconcile(receipt.threadId, receipt.clientMessageId, receipt.requestId);
  expect(found.kind).toBe('terminal');
  if (found.kind === 'terminal') expect(found.result.status).toBe('completed');
  expect(f.store.codeRecords(f.run.id)).toEqual(before);
  expect(f.callCount()).toBe(2);
});

it('keeps a round-two unknown response blocked and never starts HTTP during reconciliation', async () => {
  const f = setup();
  await expect(f.dispatch(f.adapter({onStage: (stage, receipt) => {
    if (stage === 'before-save-response' && receipt.repairRound === 2) throw Error('second response not saved');
  }}))).rejects.toThrow();
  expect(f.store.repairReceipt(f.worker.id, 2)?.state).toBe('unknown');
  const {a, receipt} = f.recover();
  expect(await a.reconcile(receipt.threadId, receipt.clientMessageId, receipt.requestId)).toEqual({kind: 'ambiguous'});
  expect(await a.reconcile(receipt.threadId, receipt.clientMessageId, receipt.requestId)).toEqual({kind: 'ambiguous'});
  expect(f.callCount()).toBe(2);
  expect(readFileSync(f.path, 'utf8')).toBe('export const worker=2;\n');
  expect(f.outcome(2)).toBeUndefined();
  expect(f.store.codeRecords(f.run.id).some(r => r.key.startsWith('published:'))).toBe(false);
});

it('blocks an unknown test result without replaying the test or authorizing another proposal', async () => {
  const f = setup();
  await expect(f.dispatch(f.adapter({codeFaultAfterEffect: key => {if (key.startsWith('test:')) throw Error('test result lost');}}))).rejects.toThrow();
  const {a, receipt} = f.recover();
  expect(await a.reconcile(receipt.threadId, receipt.clientMessageId, receipt.requestId)).toEqual({kind: 'ambiguous'});
  expect(await a.reconcile(receipt.threadId, receipt.clientMessageId, receipt.requestId)).toEqual({kind: 'ambiguous'});
  const tests = f.store.codeRecords(f.run.id).filter(r => r.key.startsWith('test:'));
  expect(tests).toHaveLength(1); expect(tests[0].value.state).toBe('unknown');
  expect(f.outcome(1)).toMatchObject({decision: 'blocked', reason: 'CODE_TEST_RESULT_UNKNOWN'});
  expect(f.callCount()).toBe(1); expect(f.store.repairReceipt(f.worker.id, 2)).toBeUndefined();
});

it('cancels between rounds before a second HTTP request, retaining the failed implementation', async () => {
  const f = setup();
  await expect(f.dispatch(f.adapter({onCodeStage: stage => {
    if (stage === 'before-next-round') f.store.requestUiCancel(f.run.id, {requestId: 'cancel-between-rounds', reason: 'Stop before another proposal'});
  }}))).rejects.toThrow();
  const receipt = f.store.repairReceipt(f.worker.id, 1)!, found = await f.adapter().reconcile(receipt.threadId, receipt.clientMessageId, receipt.requestId);
  expect(found.kind).toBe('terminal'); if (found.kind === 'terminal') expect(found.result.status).toBe('interrupted');
  expect(f.callCount()).toBe(1); expect(f.store.repairReceipt(f.worker.id, 2)).toBeUndefined();
  expect(readFileSync(f.path, 'utf8')).toBe('export const worker=2;\n');
  expect(f.store.codeRecords(f.run.id).some(r => r.key.startsWith('published:'))).toBe(false);
});

it('fences cancellation during next-round credential preparation before dispatch', async () => {
  const f = setup(); let credentials = 0;
  await expect(f.dispatch(f.adapter({credential: async () => {
    if (++credentials === 2) f.store.requestUiCancel(f.run.id, {requestId: 'cancel-preparing-round', reason: 'Stop before the prepared round dispatches'});
    return 'unit-secret';
  }}))).rejects.toThrow();
  expect(credentials).toBe(2); expect(f.callCount()).toBe(1);
  expect(f.store.repairReceipt(f.worker.id, 2)).toBeUndefined();
  expect(f.store.codeRecords(f.run.id).some(r => r.key.startsWith('published:'))).toBe(false);
});

it('rejects a next-round context whose prior outcome hash does not authorize it', async () => {
  const f = setup();
  await expect(f.dispatch(f.adapter({onCodeStage: stage => {
    if (stage !== 'before-next-round') return;
    const previous = f.store.codeRecord(f.run.id, `gateway-code-repair-input:${f.worker.id}:1`).context;
    f.store.codeAccess(f.workerScope, (_run, _command, put) => put(`gateway-code-repair-input:${f.worker.id}:2`, {
      context: {...previous, round: 2, previousOutcomeHash: '0'.repeat(64)},
    }));
  }}))).rejects.toMatchObject({code: 'CODE_REPAIR_NOT_AUTHORIZED'});
  expect(f.callCount()).toBe(1); expect(f.store.repairReceipt(f.worker.id, 2)).toBeUndefined();
  expect(readFileSync(f.path, 'utf8')).toBe('export const worker=2;\n');
});

it('settles an interrupted failed round offline without silently continuing model work', async () => {
  const f = setup();
  await expect(f.dispatch(f.adapter({onCodeStage: stage => {if (stage === 'before-next-round') throw Error('controller interrupted between rounds');}}))).rejects.toThrow();
  const {a, receipt} = f.recover(), found = await a.reconcile(receipt.threadId, receipt.clientMessageId, receipt.requestId);
  expect(found.kind).toBe('terminal'); if (found.kind === 'terminal') expect(found.result.status).toBe('failed');
  expect(f.outcome(1).decision).toBe('repair'); expect(f.callCount()).toBe(1);
  expect(f.store.repairReceipt(f.worker.id, 2)).toBeUndefined();
});

it('aggregates every round response once under the stable outer command binding', async () => {
  const f = setup(), a = f.adapter(), result = await f.dispatch(a);
  const usage = await a.readUsage(result.threadId, result.turnId);
  expect(usage).toMatchObject({status: 'observed', sourceVersion: 'deepseek-code-repair-v1', reasonCode: null});
  expect(usage.responses).toHaveLength(2);
  f.store.recordCommandUsage(f.worker.id, usage); f.store.recordCommandUsage(f.worker.id, usage);
  const record = f.store.commandUsage(f.run.id).find(r => r.commandId === f.worker.id)!;
  expect(record.responses).toHaveLength(2); expect(record.reads).toHaveLength(1);
  expect(record.responses.reduce((sum, r) => sum + r.usage.totalTokens, 0)).toBe(60);
  const first = f.store.repairReceipt(f.worker.id, 1)!;
  await expect(a.readUsage(first.threadId, f.store.repairReceipt(f.worker.id, 2)!.requestId)).rejects.toMatchObject({code: 'GATEWAY_BINDING_MISMATCH'});
});

it('retains observed first-round usage even when the second response is unknown', async () => {
  const f = setup(), a = f.adapter({onStage: (stage, receipt) => {
    if (stage === 'before-save-response' && receipt.repairRound === 2) throw Error('lost second usage');
  }});
  await expect(f.dispatch(a)).rejects.toThrow();
  const first = f.store.repairReceipt(f.worker.id, 1)!, usage = await a.readUsage(first.threadId, first.requestId);
  expect(usage).toMatchObject({status: 'observed', reasonCode: 'GATEWAY_REPAIR_PARTIAL_USAGE'});
  expect(usage.responses).toHaveLength(1); expect(usage.responses[0].usage.totalTokens).toBe(30);
});

it.each(['path', 'hash', 'fields', 'bytes'])('rejects an invalid %s proposal before effects and without automatic repair', async kind => {
  const f = setup(); f.mutateProposal(p => {
    if (kind === 'path') p.files[0].path = 'main.mjs';
    if (kind === 'hash') p.files[0].beforeHash = '0'.repeat(64);
    if (kind === 'fields') delete p.output.limits;
    if (kind === 'bytes') p.files[0].content = '中'.repeat(23000);
  });
  expect((await f.dispatch(f.adapter())).status).toBe('failed');
  expect(f.outcome(1)).toMatchObject({decision: 'stop', reason: 'GATEWAY_CODE_INVALID_PROPOSAL'});
  expect(f.callCount()).toBe(1); expect(readFileSync(f.path, 'utf8')).toBe('export const worker=0;\n');
  expect(f.store.codeRecords(f.run.id).some(r => r.key.startsWith('effect:') || r.key.startsWith('test:'))).toBe(false);
});

it('fences saved repair input, outcome, receipt and recovery against changed round identity', async () => {
  const f = setup(); await f.dispatch(f.adapter());
  const first = f.store.repairReceipt(f.worker.id, 1)!;
  expect(() => f.store.codeAccess(f.workerScope, () => {}, {round: 2, receiptHash: gatewayHash(first)})).toThrow();
  const second = f.store.repairReceipt(f.worker.id, 2)!;
  expect(() => f.store.saveRepairReceipt(f.workerScope, {...second, contextSha256: '0'.repeat(64)})).toThrow(expect.objectContaining({code: 'GATEWAY_BINDING_MISMATCH'}));
  const db = new DatabaseSync(join(f.directory, 'state.sqlite'));
  try {
    for (const key of [`gateway-code-repair-input:${f.worker.id}:2`, `gateway-code-repair-outcome:${f.worker.id}:1`]) {
      expect(() => db.prepare("UPDATE code_state SET body='{}' WHERE key=?").run(key)).toThrow(/immutable/);
      expect(() => db.prepare('DELETE FROM code_state WHERE key=?').run(key)).toThrow(/immutable/);
      expect(() => db.prepare("INSERT OR REPLACE INTO code_state(run_id,key,body) VALUES(?,?,'{}')").run(f.run.id, key)).toThrow(/immutable/);
    }
    expect(() => db.exec("UPDATE gateway_code_rounds SET body=json_set(body,'$.requestId','different') WHERE round=2")).toThrow(/immutable/);
    expect(() => db.exec('DELETE FROM gateway_code_rounds WHERE round=1')).toThrow(/immutable/);
    expect(() => db.exec('INSERT OR REPLACE INTO gateway_code_rounds SELECT * FROM gateway_code_rounds WHERE round=1')).toThrow();
  } finally {db.close();}
});

it('migrates schema 15 only without an active lease and preserves all legacy rows', () => {
  const f = setup(), db = new DatabaseSync(join(f.directory, 'state.sqlite'));
  f.store.close();
  for (const row of db.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND name LIKE 'repair_%'").all()) db.exec(`DROP TRIGGER ${row.name}`);
  db.exec('DROP TABLE gateway_code_rounds; PRAGMA user_version=15;');
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(r => String(r.name));
  const rows = () => Object.fromEntries(tables.map(table => [table, db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()]));
  const before = rows();
  try {
    expect(() => f.reopen()).toThrow(expect.objectContaining({code: 'MIGRATION_LEASE_ACTIVE'}));
    expect(rows()).toEqual(before); expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(15);
    f.advance(); f.reopen();
    expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(17); expect(rows()).toEqual(before);
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  } finally {db.close();}
});

it('does not allow frozen round evidence to be relabeled by direct SQL',async()=>{
 const f=setup();await f.dispatch(f.adapter());const db=new DatabaseSync(join(f.directory,'state.sqlite'));
 try{expect(()=>db.exec("UPDATE code_state SET key='renamed' WHERE key LIKE 'gateway-code-repair-input:%'")).toThrow(/immutable/);expect(()=>db.prepare("UPDATE code_state SET run_id=? WHERE key LIKE 'gateway-code-repair-outcome:%'").run('other')).toThrow(/immutable/);}finally{db.close();}
});

it('never treats the read-only baseline hash as a current write precondition',async()=>{
 const f=setup();f.mutateProposal((p,c)=>{if(c.round===2)p.files[0].beforeHash=c.baselineFiles![0].contentHash;});
 const result=await f.dispatch(f.adapter());expect(result.status).toBe('failed');expect(f.callCount()).toBe(2);expect(f.outcome(2)).toMatchObject({decision:'stop',reason:'GATEWAY_CODE_INVALID_PROPOSAL'});expect(readFileSync(f.path,'utf8')).toBe('export const worker=2;\n');expect(f.store.codeRecords(f.run.id).filter(r=>r.key.startsWith('test:'))).toHaveLength(1);
});

it('uses the immutable run baseline even when a new attempt starts from already modified files',async()=>{
 const f=setup();f.workspace().write('known-prior-change','worker.mjs',f.codeHash('export const worker=0;\n'),'export const worker=2;\n');
 const result=await f.dispatch(f.adapter());expect(result.status).toBe('completed');expect(f.contexts[0].files.find(x=>x.path==='worker.mjs')?.content).toBe('export const worker=2;\n');expect(f.contexts[0].baselineFiles?.[0].content).toBe('export const worker=0;\n');expect(f.contexts[1].baselineFiles).toEqual(f.contexts[0].baselineFiles);
});

it('P23 reserves every repair POST and denies round two without sending it',async()=>{
 const {EconomicsLedger}=await import('../src/server/orchestration/economics-ledger.js');const f=setup();
 const ledger=new EconomicsLedger(join(f.directory,'economics.sqlite'),{version:1,tokenLimit:100,maxRequests:4,elapsedMsLimit:60000,reserveTokens:{codex:100,deepseek:100},contextMode:'minimal'},true);
 try{const result=await f.dispatch(f.adapter({economics:ledger}));expect(result.status).toBe('failed');expect(f.callCount()).toBe(1);expect(f.store.repairReceipt(f.worker.id,2)).toMatchObject({state:'rejected',notDispatched:true,errorCode:'BUDGET_TOKEN_ADMISSION'});expect(ledger.calls().map(c=>c.state)).toEqual(['observed','denied']);expect(ledger.calls()[0].tokens).toBe(30);}finally{ledger.close();}
});
