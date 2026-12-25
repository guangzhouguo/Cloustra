import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { p14Fixture } from './helpers/p14-gateway.js';
import { defaultGatewayContract, providerRegistry, requireProviderCapability, validateGatewayContract } from '../src/server/orchestration/gateway-contract.js';
import { readGatewayCredential } from '../src/server/orchestration/gateway-credentials.js';
import { validateCommandUsageRead, projectExecutionMeasurements } from '../src/server/orchestration/execution-measurements.js';
import { OrchestrationStore } from '../src/server/orchestration/store.js';
import { createOwnedAdapterFactory } from '../src/server/orchestration/owned-runtime.js';
const fixtures:ReturnType<typeof p14Fixture>[]=[];const dirs:string[]=[];
const setup=(p?:string)=>{const f=p14Fixture(p);fixtures.push(f);return f;};
afterEach(()=>{for(const f of fixtures.splice(0))f.store.close();for(const d of dirs.splice(0))rmSync(d,{recursive:true,force:true});});
it('declares implemented connector differences without promising provider-wide unsupported features',()=>{
 const c=providerRegistry.get('deepseek-chat');expect(c.cancellation).toBe('transport-abort-only');expect(c.remoteHistory).toBe('not-supported-by-connector');expect(c.unknownRecovery).toBe('local-receipt-only');expect(c.remoteIdempotency).toBe(false);expect(()=>requireProviderCapability('deepseek-chat','files')).toThrow();expect(()=>requireProviderCapability('deepseek-chat','main')).toThrow();expect(providerRegistry.get('codex-owned').remoteHistory).toBe('owned-native-thread');
 expect(()=>validateGatewayContract({...defaultGatewayContract(),registrySha256:'0'.repeat(64)})).toThrow();expect(()=>validateGatewayContract({...defaultGatewayContract(),baseUrl:'https://evil.invalid'})).toThrow();
});
it('sends only the bounded JSON task to the fixed official endpoint and records provider identities/usage separately',async()=>{
 const f=setup();let calls=0;const a=f.adapter({fetch:async(url,init)=>{calls++;expect(url).toBe('https://api.deepseek.com/chat/completions');expect(init?.redirect).toBe('error');const p=JSON.parse(String(init?.body));expect(p.response_format).toEqual({type:'json_object'});expect(p.thinking).toEqual({type:'disabled'});expect(p.tools).toBeUndefined();expect(JSON.stringify(p)).not.toContain('unit-secret');return new Response(JSON.stringify(f.body));}});
 const result=await f.dispatch(a),receipt=f.store.gatewayReceipt(f.command.id)!;expect(calls).toBe(1);expect(receipt.state).toBe('completed');expect(receipt.responseId).toBe('provider-response-1');expect(result.turnId).toMatch(/^gateway-request-/);expect(result.threadId).toMatch(/^deepseek-thread-/);expect(result.turnId).not.toBe(receipt.responseId);await a.close();const usage=validateCommandUsageRead(await a.readUsage(result.threadId,result.turnId));expect(usage.source).toBe('deepseek-chat-response-v1');expect(usage.responses[0].usage.totalTokens).toBe(15);expect(JSON.stringify(receipt)).not.toContain('unit-secret');
});
it('reconciles a saved terminal after lost ACK with zero further HTTP requests or credential reads',async()=>{
 const f=setup();let calls=0;const a=f.adapter({fetch:async()=>{calls++;return new Response(JSON.stringify(f.body));},onStage:stage=>{if(stage==='after-save-response')throw Error('injected lost ack');}});await expect(f.dispatch(a)).rejects.toMatchObject({code:'GATEWAY_ACK_UNKNOWN'});await a.close();
 const r=f.store.gatewayReceipt(f.command.id)!;const next=f.adapter({fetch:async()=>{calls++;throw Error('must never call');},credential:async()=>{throw Error('must never read');}});await next.start();await next.resumeThread(r.threadId);const found=await next.reconcile(r.threadId,r.clientMessageId,null);expect(found.kind).toBe('terminal');expect(calls).toBe(1);expect(f.store.snapshot(f.run.id).artifacts).toHaveLength(0);
});
it('keeps a missing terminal receipt ambiguous even if the test observer saw the real response',async()=>{
 const f=setup();let calls=0,observed=false;const a=f.adapter({fetch:async()=>{calls++;return new Response(JSON.stringify(f.body));},onStage:stage=>{if(stage==='before-save-response'){observed=true;throw Error('lost local receipt');}}});await expect(f.dispatch(a)).rejects.toMatchObject({code:'GATEWAY_RESULT_UNKNOWN'});const r=f.store.gatewayReceipt(f.command.id)!;expect(observed).toBe(true);expect(r.state).toBe('unknown');expect(r.responseId).toBeNull();expect(await f.adapter().reconcile(r.threadId,r.clientMessageId,null)).toEqual({kind:'ambiguous'});expect(calls).toBe(1);
});
it('records a known HTTP rejection without persisting its potentially sensitive error body',async()=>{
 const f=setup(),a=f.adapter({fetch:async()=>new Response('unit-secret must never be logged',{status:401})});const result=await f.dispatch(a);expect(result.status).toBe('failed');const r=f.store.gatewayReceipt(f.command.id)!;expect(r.state).toBe('rejected');expect(r.httpStatus).toBe(401);expect(JSON.stringify(r)).not.toContain('unit-secret');
});
it('does not treat 5xx as proof of nonexecution or repeat a request',async()=>{
 const f=setup();let calls=0;await expect(f.dispatch(f.adapter({fetch:async()=>{calls++;return new Response('server error',{status:500});}}))).rejects.toMatchObject({code:'GATEWAY_RESULT_UNKNOWN'});expect(calls).toBe(1);expect(f.store.gatewayReceipt(f.command.id)?.state).toBe('unknown');
});
it('fails missing credential preflight before submission and without fallback or HTTP',async()=>{
 const f=setup();let calls=0;const before=f.store.snapshot(f.run.id),a=f.adapter({credential:async()=>null,fetch:async()=>{calls++;throw Error('unexpected request');}});
 await a.start();await expect(a.prepareSubmission()).rejects.toMatchObject({code:'GATEWAY_CREDENTIAL_UNAVAILABLE'});expect(calls).toBe(0);expect(f.store.snapshot(f.run.id)).toEqual(before);expect(f.store.gatewayReceipts(f.run.id)).toEqual([]);
});
it('aborts local transport after durable cancellation without claiming remote cancellation',async()=>{
 const f=setup();let adapter:ReturnType<typeof f.adapter>;
 adapter=f.adapter({fetch:async(_u,init)=>new Promise((_yes,no)=>{init?.signal?.addEventListener('abort',()=>no(new Error('aborted')),{once:true});}),onStage:async stage=>{if(stage==='after-dispatch'){f.store.requestUiCancel(f.run.id,{requestId:'cancel',reason:'operator stop'});await adapter.close();}}});await expect(f.dispatch(adapter)).rejects.toMatchObject({code:'GATEWAY_TRANSPORT_ABORTED'});const r=f.store.gatewayReceipt(f.command.id)!;expect(r.cancel?.remoteCancelConfirmed).toBe(false);expect(r.cancel?.transportAbortRequested).toBe(true);expect(f.store.snapshot(f.run.id).artifacts).toHaveLength(0);
});
it('retains a late terminal response as evidence after cancellation, never as accepted work',async()=>{
 const f=setup(),a=f.adapter({onStage:stage=>{if(stage==='before-save-response')f.store.requestUiCancel(f.run.id,{requestId:'late_cancel',reason:'cancel before local receipt'});}});const result=await f.dispatch(a);f.store.finishCommand(f.lease,f.command.id,{status:result.status,text:result.text});expect(f.store.snapshot(f.run.id).run.status).toBe('cancelled');expect(f.store.snapshot(f.run.id).artifacts).toHaveLength(0);expect(f.store.gatewayReceipt(f.command.id)?.state).toBe('completed');
});
it('rejects repeated submission and wrong recovery bindings',async()=>{
 const f=setup(),a=f.adapter();const result=await f.dispatch(a);await a.prepareSubmission();await expect(a.runTurn({commandId:f.command.id,clientMessageId:f.command.clientMessageId,threadId:result.threadId,input:f.command.input},()=>{})).rejects.toMatchObject({code:'GATEWAY_REQUEST_ALREADY_EXISTS'});await expect(a.reconcile(result.threadId,'wrong',result.turnId)).rejects.toThrow();await expect(a.reconcile(result.threadId,f.command.clientMessageId,'wrong')).rejects.toThrow();
});
it('rejects receipt writes by a controller whose lease has been replaced',async()=>{
 const f=setup(),a=f.adapter();await f.dispatch(a);const r=f.store.gatewayReceipt(f.command.id)!;f.store.releaseLease(f.lease);const replacement=f.store.acquireLease(f.run.id,'new-owner',10000);
 expect(()=>f.store.saveGatewayReceipt(f.workerScope,{...r,cancel:{at:Date.now(),transportAbortRequested:true,remoteCancelConfirmed:false}})).toThrow(expect.objectContaining({code:'STALE_LEASE'}));expect(f.store.gatewayReceipt(f.command.id)).toEqual(r);f.store.releaseLease(replacement);
});
it('rejects code permissions and HTTP injection before scheduling a Gateway run',()=>{
 const f=setup();expect(()=>f.store.createRun({objective:'bad',coordinationPolicy:'peer-v1',gatewayContract:f.contract})).toThrow();expect(()=>f.store.createUiRun({requestId:'inject',objective:'bad',parallelWorkers:1,gatewayContract:f.contract} as any)).toThrow();
});
it('reads only the explicit DSH API-key ref, never token/grant records, and refuses links or public files',async()=>{
 const d=realpathSync(mkdtempSync(join(tmpdir(),'p14-credentials-')));dirs.push(d);const path=join(d,'credentials.yaml');const text='version: 1\nrefs:\n  DEEPSEEK_API_KEY: unit-secret\nrecords:\n  example:\n    payload:\n      token: never-use-this\n';writeFileSync(path,text,{mode:0o600});expect(await readGatewayCredential({kind:'dsh-reference',path})).toBe('unit-secret');expect(readFileSync(path,'utf8')).toBe(text);const link=join(d,'link');symlinkSync(path,link);await expect(readGatewayCredential({kind:'dsh-reference',path:link})).rejects.toThrow();writeFileSync(join(d,'public'),text,{mode:0o644});await expect(readGatewayCredential({kind:'dsh-reference',path:join(d,'public')})).rejects.toThrow();
});
it('protects terminal receipts/contracts in schema 14',async()=>{
 const d=realpathSync(mkdtempSync(join(tmpdir(),'p14-store-')));dirs.push(d);const p=join(d,'state.sqlite'),f=setup(p),a=f.adapter();await f.dispatch(a);const db=new DatabaseSync(p);expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(17);expect(()=>db.prepare("UPDATE runs SET body=json_set(body,'$.gatewayContract.workerModel','other') WHERE id=?").run(f.run.id)).toThrow(/immutable/);expect(()=>db.prepare("UPDATE gateway_requests SET body=json_set(body,'$.text','forged')").run()).toThrow(/immutable/);expect(()=>db.exec('DELETE FROM gateway_requests')).toThrow(/immutable/);db.close();
});
it('fences a live v13 controller during migration and preserves every old business row',()=>{
 const d=realpathSync(mkdtempSync(join(tmpdir(),'p14-migration-')));dirs.push(d);const path=join(d,'state.sqlite');let now=1000;
 const old=new OrchestrationStore(path,{now:()=>now}),run=old.createRun({objective:'Legacy Codex run'});old.acquireLease(run.id,'old-controller',1000);old.close();
 const raw=new DatabaseSync(path);raw.exec('DROP TABLE gateway_requests; DROP TRIGGER immutable_gateway_contract; PRAGMA user_version=13;');
 const tables=raw.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(r=>String(r.name));
 const rows=()=>Object.fromEntries(tables.map(t=>[t,raw.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all()]));const before=rows();
 expect(()=>new OrchestrationStore(path,{now:()=>now})).toThrow(expect.objectContaining({code:'MIGRATION_LEASE_ACTIVE'}));expect(raw.prepare('PRAGMA user_version').get()?.user_version).toBe(13);expect(rows()).toEqual(before);
 now=2001;const migrated=new OrchestrationStore(path,{now:()=>now});try{expect(rows()).toEqual(before);expect(migrated.snapshot(run.id).run.gatewayContract).toBeUndefined();expect(raw.prepare('PRAGMA user_version').get()?.user_version).toBe(17);}finally{migrated.close();raw.close();}
});
it('counts only real Codex turns as native and exposes DeepSeek usage without mutating business evidence',async()=>{
 const f=setup(),a=f.adapter(),result=await f.dispatch(a);const before=f.store.snapshot(f.run.id);
 f.store.recordCommandUsage(f.command.id,await a.readUsage(result.threadId,result.turnId));const m=f.store.measurements(f.run.id);
 expect(m.counts).toMatchObject({knownTurns:1,localRequestBindings:1});expect(m.commands.find(c=>c.commandId===f.command.id)).toMatchObject({providerId:'deepseek-chat',bindingKind:'local-request',usageSource:'deepseek-chat-response-v1',tokens:{totalTokens:15}});expect(f.store.snapshot(f.run.id)).toEqual(before);
 const read=await a.readUsage(result.threadId,result.turnId);expect(()=>validateCommandUsageRead({...read,source:['deepseek-chat-response-v1']})).toThrow();
});
it('never silently falls back to Codex if a Gateway worker reaches the legacy factory',()=>{
 const f=setup(),d=realpathSync(mkdtempSync(join(tmpdir(),'p14-factory-')));dirs.push(d);const factory=createOwnedAdapterFactory({dataDir:d,dbPath:join(d,'state.sqlite'),codexBin:'/not-used/codex'});
 expect(()=>factory(f.command,f.lease,f.store.snapshot(f.run.id))).toThrow(expect.objectContaining({code:'GATEWAY_FACTORY_REQUIRED'}));
});

it('requires the host to supply an authorized key even when an old environment key exists',async()=>{
 const old=process.env.DEEPSEEK_API_KEY;
 process.env.DEEPSEEK_API_KEY='synthetic-unbound';
 try{expect(await readGatewayCredential({kind:'butler'})).toBeNull();}
 finally{if(old===undefined)delete process.env.DEEPSEEK_API_KEY;else process.env.DEEPSEEK_API_KEY=old;}
});
