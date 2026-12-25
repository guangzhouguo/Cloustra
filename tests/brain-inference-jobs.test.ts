import {afterEach,expect,it,vi} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';import {randomUUID} from 'node:crypto';
import {InferenceJobs,recordUnsubmittedNativeCancellation} from '../src/server/brain-inference/jobs';
import {DatabaseSync} from 'node:sqlite';
const cleanup:Array<()=>unknown>=[];afterEach(async()=>{for(const fn of cleanup.splice(0).reverse())await fn();});
const done='event: response.completed\ndata: {"type":"response.completed","response":{"status":"completed"}}\n\n';
it.each([
 [true,['tls_handshake_eof'],true],
 [false,['tls_handshake_eof'],false],
 [undefined,['tls_handshake_eof'],false],
 [true,['tls_certificate'],false],
 [true,['tls_hostname','connection_reset'],false],
 [true,['tls_protocol'],false],
 [true,[],false],
 [true,['unknown_reason','tls_handshake_eof'],false],
] as const)('only retries proven transient TLS before sending (preSend=%s causes=%s)',async(preSend,causes,retry)=>{
 const directory=mkdtempSync(join(tmpdir(),'brain-tls-'));cleanup.push(()=>rmSync(directory,{recursive:true,force:true}));
 let calls=0,checks=0;const seen:unknown[]=[];
 const jobs=new InferenceJobs({directory,authorize:async()=>{checks++;},stream:async(actor,body,_signal,envelope)=>{
  calls++;seen.push({actor,body,envelope});return calls===1?Response.json({error:{code:'native_tls_error',transport:{stage:'response_headers',kind:'tls',elapsedMs:5,preSend,causes}}},{status:503}):new Response(done);
 }});cleanup.push(()=>jobs.close());
 const e={accountId:randomUUID(),brainId:randomUUID(),hostId:randomUUID(),sessionId:'original',agent:'codex-native',sourceRevision:1,requestId:randomUUID()},body={model:'fixture'};
 const {id}=await jobs.submit(e,body);await vi.waitFor(()=>expect(['completed','unknown']).toContain(jobs.state(id).state),{timeout:2000,interval:10});
 expect(jobs.state(id).state).toBe(retry?'completed':'unknown');expect(calls).toBe(retry?2:1);expect(checks).toBe(1);
 expect(seen.every(v=>JSON.stringify(v)===JSON.stringify({actor:e.accountId,body,envelope:e}))).toBe(true);
 await jobs.submit(e,body);expect(calls).toBe(retry?2:1);
});
it('bounds transient TLS recovery to one retry and retains the final typed diagnosis',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'brain-tls-limit-'));cleanup.push(()=>rmSync(directory,{recursive:true,force:true}));let calls=0;
 const transport={stage:'response_headers',kind:'tls',elapsedMs:5,preSend:true,causes:['tls_handshake_eof']};
 const jobs=new InferenceJobs({directory,authorize:async()=>{},stream:async()=>{calls++;return Response.json({error:{code:'native_tls_error',transport}},{status:503});}});cleanup.push(()=>jobs.close());
 const e={accountId:randomUUID(),brainId:randomUUID(),hostId:randomUUID(),sessionId:'original',agent:'codex-native',sourceRevision:1,requestId:randomUUID()};
 const {id}=await jobs.submit(e,{model:'fixture'});await vi.waitFor(()=>expect(jobs.state(id).state).toBe('unknown'),{timeout:2000,interval:10});
 expect(calls).toBe(2);const db=new DatabaseSync(join(directory,'owner-inference-jobs.sqlite'));cleanup.push(()=>db.close());
 const attempts=db.prepare('SELECT failure FROM transport_attempts WHERE jobId=? ORDER BY attempt').all(id).map(row=>JSON.parse(String(row.failure)));
 expect(attempts).toEqual(Array(2).fill({code:'native_tls_error',status:503,transport}));
 expect((await jobs.poll(e,0)).failure).toEqual({code:'native_tls_error',status:503});
});
it('keeps bounded native transport diagnostics locally without changing receipts or replaying the request',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'brain-diagnostics-'));cleanup.push(()=>rmSync(directory,{recursive:true,force:true}));
 let calls=0;
 const jobs=new InferenceJobs({directory,authorize:async()=>{},stream:async()=>{calls++;return Response.json({error:{code:'native_request_uncertain',transport:{stage:'response_headers',kind:'request',elapsedMs:53651,causes:['incomplete_message','secret-url'],url:'https://private',message:'private body'}}},{status:503});}});cleanup.push(()=>jobs.close());
 const envelope={accountId:randomUUID(),brainId:randomUUID(),hostId:randomUUID(),sessionId:'original',agent:'codex-native',sourceRevision:1,requestId:randomUUID()};
 const first=await jobs.submit(envelope,{model:'fixture'});await until(()=>jobs.state(first.id).state==='unknown');
 expect((await jobs.poll(envelope,0)).failure).toEqual({code:'native_request_uncertain',status:503});
 const db=new DatabaseSync(join(directory,'owner-inference-jobs.sqlite'));cleanup.push(()=>db.close());
 const record=JSON.parse(String(db.prepare('SELECT failure FROM transport_attempts WHERE jobId=?').get(first.id)!.failure));
 expect(record).toEqual({code:'native_request_uncertain',status:503,transport:{stage:'response_headers',kind:'request',elapsedMs:53651,causes:['incomplete_message']}});
 await jobs.submit(envelope,{model:'fixture'});expect(calls).toBe(1);
});
it('preserves an uncertain upstream result without submitting it a second time',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'brain-reconnect-'));cleanup.push(()=>rmSync(directory,{recursive:true,force:true}));const inputs:unknown[]=[];
 const jobs=new InferenceJobs({directory,authorize:async()=>{},stream:async(actor,body)=>{inputs.push({actor,body});return inputs.length===1?Response.json({error:{code:'native_request_uncertain'}},{status:503}):new Response(done);}});cleanup.push(()=>jobs.close());
 const envelope={accountId:randomUUID(),brainId:randomUUID(),hostId:randomUUID(),sessionId:'original',agent:'codex',sourceRevision:1,requestId:randomUUID()},body={model:'fixture',tools:[],input:'same input'};
 const first=await jobs.submit(envelope,body);await until(()=>jobs.state(first.id).state==='unknown'||jobs.state(first.id).state==='completed');
 expect((await jobs.poll(envelope,0)).state).toBe('unknown');expect(inputs).toEqual([{actor:envelope.accountId,body}]);expect((await jobs.submit(envelope,body)).id).toBe(first.id);expect(inputs).toHaveLength(1);
});
it.each([
 {stage:'secret',kind:'request',elapsedMs:1,causes:[]},
 {stage:'response_headers',kind:'secret',elapsedMs:1,causes:[]},
 {stage:'response_headers',kind:'request',elapsedMs:-1,causes:[]},
 {stage:'response_headers',kind:'request',elapsedMs:1.5,causes:[]},
 {stage:'response_headers',kind:'request',elapsedMs:86_400_001,causes:[]},
 {stage:'response_headers',kind:'request',elapsedMs:1,causes:Array(13).fill('secret')},
])('ignores malformed transport diagnostics without hiding the failure',async transport=>{
 const directory=mkdtempSync(join(tmpdir(),'brain-diagnostics-invalid-'));cleanup.push(()=>rmSync(directory,{recursive:true,force:true}));
 const jobs=new InferenceJobs({directory,authorize:async()=>{},stream:async()=>Response.json({error:{code:'native_request_uncertain',transport}},{status:503})});cleanup.push(()=>jobs.close());
 const envelope={accountId:randomUUID(),brainId:randomUUID(),hostId:randomUUID(),sessionId:'original',agent:'codex-native',sourceRevision:1,requestId:randomUUID()};
 const {id}=await jobs.submit(envelope,{model:'fixture'});await until(()=>jobs.state(id).state==='unknown');
 expect((await jobs.poll(envelope,0)).failure).toEqual({code:'native_request_uncertain',status:503});
 const db=new DatabaseSync(join(directory,'owner-inference-jobs.sqlite'));cleanup.push(()=>db.close());
 expect(JSON.parse(String(db.prepare('SELECT failure FROM transport_attempts WHERE jobId=?').get(id)!.failure))).toEqual({code:'native_request_uncertain',status:503});
});
it('retains only a safe upstream failure code and status without retrying or exposing response content',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'brain-rejection-'));cleanup.push(()=>rmSync(directory,{recursive:true,force:true}));let calls=0;
 const jobs=new InferenceJobs({directory,authorize:async()=>{},stream:async()=>{calls++;return Response.json({error:{code:'native_upstream_rejected',upstreamStatus:429,secret:'never expose'}},{status:429});}});cleanup.push(()=>jobs.close());
 const envelope={accountId:randomUUID(),brainId:randomUUID(),hostId:randomUUID(),sessionId:'original',agent:'codex',sourceRevision:1,requestId:randomUUID()};
 const first=await jobs.submit(envelope,{model:'fixture'});await until(()=>jobs.state(first.id).state==='unknown');const r=await jobs.poll(envelope,0);
 expect(r).toMatchObject({state:'unknown',failure:{code:'native_upstream_rejected',status:429}});expect(JSON.stringify(r)).not.toContain('never expose');
 await jobs.submit(envelope,{model:'fixture'});expect(calls).toBe(1);
});
it('reuses the admission grant during retries without another authorization round trip',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'brain-dequeue-'));
 cleanup.push(()=>rmSync(directory,{recursive:true,force:true}));
 const authorize=vi.fn(async()=>{});
 const checks:number[]=[];
 const jobs=new InferenceJobs({directory,authorize,stream:async()=>{
  checks.push(authorize.mock.calls.length);
  return checks.length===1?Response.json({error:{code:'native_network_unavailable'}},{status:503}):new Response(done);
 }});
 cleanup.push(()=>jobs.close());
 const envelope={accountId:randomUUID(),brainId:randomUUID(),hostId:randomUUID(),sessionId:'dequeue',agent:'codex-native',sourceRevision:1,requestId:randomUUID()};
 const {id}=await jobs.submit(envelope,{model:'fixture'});
 await vi.waitFor(()=>expect(jobs.state(id).state).toBe('completed'),{timeout:2000,interval:10});
 expect(checks).toEqual([1,1]);
});
it.each(['native_connect_failed','native_connect_timeout'])('recovers %s on the same selected host without repeating admission',async code=>{
 for(const shared of [false,true]){
  const directory=mkdtempSync(join(tmpdir(),'brain-safe-connect-'));cleanup.push(()=>rmSync(directory,{recursive:true,force:true}));
  const authorize=vi.fn(async()=>{}),calls:any[]=[];
  const jobs=new InferenceJobs({directory,authorize,stream:async(actor,body,_signal,envelope)=>{
   calls.push({actor,body,envelope});
   return calls.length===1?Response.json({error:{code}},{status:503}):new Response(done);
  }});cleanup.push(()=>jobs.close());
  const envelope={accountId:randomUUID(),brainId:randomUUID(),hostId:randomUUID(),sessionId:'original',agent:'codex-native',sourceRevision:1,requestId:randomUUID(),...(shared?{sharedHost:{poolId:randomUUID(),providerAccountId:randomUUID(),authorizationId:randomUUID(),consumerEpoch:'a',providerEpoch:'b'}}:{})};
  const body={model:'fixture',input:'original',tools:[]},first=await jobs.submit(envelope,body);
  await vi.waitFor(()=>expect(jobs.state(first.id).state).toBe('completed'),{timeout:2000,interval:10});
  expect(calls).toEqual([{actor:envelope.accountId,body,envelope},{actor:envelope.accountId,body,envelope}]);expect(authorize).toHaveBeenCalledTimes(1);
  expect(await jobs.poll(envelope,0)).not.toHaveProperty('failure');
 }
});
it('bounds proven connection retries and retains the final failure without replay on polling',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'brain-connect-bound-'));cleanup.push(()=>rmSync(directory,{recursive:true,force:true}));
 let calls=0;const jobs=new InferenceJobs({directory,authorize:async()=>{},stream:async()=>{calls++;return Response.json({error:{code:'native_connect_failed'}},{status:503});}});cleanup.push(()=>jobs.close());
 const envelope={accountId:randomUUID(),brainId:randomUUID(),hostId:randomUUID(),sessionId:'original',agent:'codex-native',sourceRevision:1,requestId:randomUUID()};
 const first=await jobs.submit(envelope,{model:'fixture'});
 await vi.waitFor(()=>expect(jobs.state(first.id).state).toBe('unknown'),{timeout:2000,interval:10});
 expect(calls).toBe(3);expect(await jobs.poll(envelope,0)).toMatchObject({failure:{code:'native_connect_failed',status:503}});
 await jobs.submit(envelope,{model:'fixture'});expect(calls).toBe(3);
});
it.each(['native_request_timeout','native_tls_error','native_proxy_unavailable'])('preserves %s without automatically resubmitting',async code=>{
 const directory=mkdtempSync(join(tmpdir(),'brain-not-replayable-'));cleanup.push(()=>rmSync(directory,{recursive:true,force:true}));
 let calls=0;const jobs=new InferenceJobs({directory,authorize:async()=>{},stream:async()=>{calls++;return Response.json({error:{code}},{status:503});}});cleanup.push(()=>jobs.close());
 const envelope={accountId:randomUUID(),brainId:randomUUID(),hostId:randomUUID(),sessionId:'original',agent:'codex-native',sourceRevision:1,requestId:randomUUID()};
 const first=await jobs.submit(envelope,{model:'fixture'});await until(()=>jobs.state(first.id).state==='unknown');
 expect(await jobs.poll(envelope,0)).toMatchObject({failure:{code,status:503}});expect(calls).toBe(1);
});
it('publishes the terminal receipt with its event even when the upstream HTTP stream remains open',async()=>{
 const f=fixture(),first=await f.jobs.submit(f.envelope,{model:'fixture'});
 await until(()=>f.streams.length===1);
 f.streams[0].enqueue(new TextEncoder().encode(done.slice(0,-1)));
 await until(()=>f.jobs.state(first.id).state==='streaming');
 expect(f.jobs.state(first.id).state).toBe('streaming');
 f.streams[0].enqueue(new TextEncoder().encode(done.slice(-1)));
 await until(()=>f.jobs.state(first.id).state==='completed');
 const receipt=await f.jobs.poll(f.envelope,0);
 expect(Buffer.concat(receipt.events.map(e=>Buffer.from(e.data,'base64'))).toString()).toBe(done);
 await f.jobs.submit({...f.envelope,requestId:randomUUID()},{model:'fixture',input:'next tool result'});
 await until(()=>f.submitted.length===2);
});
async function until(fn:()=>boolean){for(let i=0;i<100;i++){if(fn())return;await new Promise(r=>setTimeout(r,2));}throw Error('job did not settle');}
function fixture(){const directory=mkdtempSync(join(tmpdir(),'brain-jobs-'));cleanup.push(()=>rmSync(directory,{recursive:true,force:true}));const actor=randomUUID(),brainId=randomUUID(),hostId=randomUUID(),sessionId='original-session';let allowed=true;const submitted:any[]=[];const streams:ReadableStreamDefaultController<Uint8Array>[]=[];const jobs=new InferenceJobs({directory,authorize:async()=>{if(!allowed)throw Object.assign(Error('revoked'),{status:403});},stream:async(_actor,input)=>{submitted.push(input);return new Response(new ReadableStream<Uint8Array>({start(c){streams.push(c);}}),{headers:{'Content-Type':'text/event-stream'}});}});cleanup.push(()=>jobs.close());const envelope={accountId:actor,brainId,hostId,sessionId,agent:'codex',sourceRevision:1,requestId:randomUUID()};return {directory,jobs,envelope,submitted,streams,revoke:()=>allowed=false};}
it('deduplicates reconnects, rejects changed context, and replays exact original native events',async()=>{const f=fixture(),input={model:'fixture',input:'hello',tools:[{type:'function',name:'read_file'}]};const first=await f.jobs.submit(f.envelope,input);await until(()=>f.submitted.length===1);expect(await f.jobs.submit(f.envelope,input)).toMatchObject({id:first.id});await expect(f.jobs.submit(f.envelope,{...input,input:'changed'})).rejects.toMatchObject({status:409});f.streams[0].enqueue(new TextEncoder().encode(done));f.streams[0].close();await until(()=>f.jobs.state(first.id).state==='completed');const result=await f.jobs.poll(f.envelope,0);expect(Buffer.concat(result.events.map(e=>Buffer.from(e.data,'base64'))).toString()).toBe(done);expect((await f.jobs.poll(f.envelope,result.cursor)).events).toEqual([]);expect(f.submitted).toHaveLength(1);});
it('runs distinct host sessions in parallel, serializes each session and never replays unknown work',async()=>{
 const f=fixture(),body={model:'fixture'};const first=await f.jobs.submit(f.envelope,body);
 await until(()=>f.submitted.length===1);
 const ownNext={...f.envelope,requestId:randomUUID()},otherSession={...f.envelope,sessionId:'second',requestId:randomUUID()},otherDevice={...f.envelope,hostId:randomUUID(),requestId:randomUUID()};
 await f.jobs.submit(ownNext,{...body,input:'own'});
 await f.jobs.submit(otherSession,{...body,input:'session'});
 await f.jobs.submit(otherDevice,{...body,input:'device'});
 await until(()=>f.submitted.length===3);
 expect(f.submitted.map(v=>v.input)).toEqual([undefined,'session','device']);
 f.streams[0].enqueue(new TextEncoder().encode(done));f.streams[0].close();
 await until(()=>f.submitted.length===4);expect(f.submitted[3].input).toBe('own');
 await f.jobs.close();
 const again=new InferenceJobs({directory:f.directory,authorize:async()=>{},stream:async()=>{throw Error('must not retry');}});cleanup.push(()=>again.close());
 expect((await again.poll(otherSession,0)).state).toBe('unknown');
 expect((await again.poll(f.envelope,0)).id).toBe(first.id);
 expect((await again.submit(otherSession,{...body,input:'session'})).state).toBe('unknown');
});
it('withholds data after revocation and treats cancellation after submission as unknown',async()=>{const f=fixture();const job=await f.jobs.submit(f.envelope,{model:'fixture'});await until(()=>f.submitted.length===1);await f.jobs.cancel(f.envelope);expect(f.jobs.state(job.id).state).toBe('unknown');f.revoke();await expect(f.jobs.poll(f.envelope,0)).rejects.toMatchObject({status:403});await expect(f.jobs.submit({...f.envelope,requestId:randomUUID()},{model:'fixture'})).rejects.toMatchObject({status:403});});
it('does not starve a third device while the first two keep queued work',async()=>{const f=fixture(),host=(n:number)=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');const env=(n:number)=>({...f.envelope,hostId:host(n),requestId:randomUUID()});await f.jobs.submit(env(1),{model:'fixture',input:1});await until(()=>f.submitted.length===1);for(const n of [1,2,2,3])await f.jobs.submit(env(n),{model:'fixture',input:n});await until(()=>f.submitted.length>=3);expect(f.submitted.slice(0,3).map(v=>v.input)).toEqual([1,2,3]);for(let n=0;n<2;n++){f.streams[n].enqueue(new TextEncoder().encode(done));f.streams[n].close();}await until(()=>f.submitted.length===5);});
it('reports additional event pages so a completed large response cannot be cut short',async()=>{const f=fixture();const job=await f.jobs.submit(f.envelope,{model:'fixture'});await until(()=>f.submitted.length===1);const native='event: response.output_text.delta\ndata: '+JSON.stringify({type:'response.output_text.delta',delta:'x'.repeat(700000)})+'\n\n'+done;f.streams[0].enqueue(new TextEncoder().encode(native));f.streams[0].close();await until(()=>f.jobs.state(job.id).state==='completed');const first=await f.jobs.poll(f.envelope,0);expect(first.hasMore).toBe(true);let text='',page=first;for(;;){text+=Buffer.concat(page.events.map(e=>Buffer.from(e.data,'base64'))).toString();if(!page.hasMore)break;page=await f.jobs.poll(f.envelope,page.cursor);}expect(text).toBe(native);});

it('records a pre-admission cancellation for an authorized native request and fences a late submit',async()=>{
 const f=fixture(),e={...f.envelope,agent:'codex-native',invocationId:randomUUID()};
 const cancellation=await f.jobs.cancel(e);
 expect(cancellation).toMatchObject({state:'cancelled',events:[]});
 expect((await f.jobs.poll(e,0)).id).toBe(cancellation.id);
 expect((await f.jobs.cancel(e)).id).toBe(cancellation.id);
 expect((await f.jobs.submit(e,{model:'fixture'})).state).toBe('cancelled');
 expect(f.submitted).toHaveLength(0);
 await expect(f.jobs.cancel({...e,sessionId:'other'})).rejects.toMatchObject({status:409});
 f.revoke();
 await expect(f.jobs.cancel({...e,requestId:randomUUID()})).rejects.toMatchObject({status:403});
});

it('does not cancel a job already accepted by a live worker during pre-admission recovery',async()=>{
 const f=fixture(),e={...f.envelope,agent:'codex-native',invocationId:randomUUID()};
 const original=await f.jobs.submit(e,{model:'fixture'});await until(()=>f.submitted.length===1);
 const prior=f.jobs.state(original.id).state;expect(['submitted','streaming']).toContain(prior);
 const db=new DatabaseSync(join(f.directory,'owner-inference-jobs.sqlite'));
 try{expect(()=>recordUnsubmittedNativeCancellation(db,e)).toThrow();}finally{db.close();}
 expect((await f.jobs.poll(e,0)).id).toBe(original.id);
 expect(f.jobs.state(original.id).state).toBe(prior);
});


it('schedules with a covering index after reopening a database created before the queue index', async()=>{
 const directory=mkdtempSync(join(tmpdir(),'brain-queue-plan-'));
 cleanup.push(()=>rmSync(directory,{recursive:true,force:true}));
 const options={directory,authorize:async()=>{},stream:async()=>new Response(done)};
 const first=new InferenceJobs(options);
 await first.close();
 const legacy=new DatabaseSync(join(directory,'owner-inference-jobs.sqlite'));
 legacy.exec('DROP INDEX IF EXISTS inference_jobs_state_host_session');
 legacy.close();

 const trace=vi.spyOn(DatabaseSync.prototype,'prepare');
 let selection:string|undefined;
 try{
  const reopened=new InferenceJobs(options);
  cleanup.push(()=>reopened.close());
  await new Promise<void>(resolve=>setImmediate(resolve));
  selection=trace.mock.calls.map(([sql])=>sql).find(sql=>sql.includes('JOIN session_cursor'));
 }finally{trace.mockRestore();}
 expect(selection).toBeTruthy();
 const reader=new DatabaseSync(join(directory,'owner-inference-jobs.sqlite'),{readOnly:true});
 try{
  const plan=reader.prepare('EXPLAIN QUERY PLAN '+selection).all('');
  expect(plan.map(row=>row.detail).join(' ')).toMatch(/SEARCH j USING COVERING INDEX .*state=/);
 }finally{reader.close();}
});

it('polls a receipt without selecting its original request body',async()=>{
 const f=fixture();
 const job=await f.jobs.submit(f.envelope,{model:'fixture',input:'x'.repeat(1024*1024)});
 await until(()=>f.streams.length===1);
 f.streams[0].enqueue(new TextEncoder().encode(done));
 f.streams[0].close();
 await until(()=>f.jobs.state(job.id).state==='completed');
 const trace=vi.spyOn(DatabaseSync.prototype,'prepare');
 let queries:string[]=[];
 try{
  expect(await f.jobs.poll(f.envelope,0)).toMatchObject({id:job.id,state:'completed'});
  queries=trace.mock.calls.map(([sql])=>sql).filter(sql=>/FROM jobs\b/i.test(sql));
 }finally{trace.mockRestore();}
 expect(queries.length).toBeGreaterThan(0);
 const reader=new DatabaseSync(join(f.directory,'owner-inference-jobs.sqlite'),{readOnly:true});
 try{
  for(const sql of queries) expect(reader.prepare(sql).columns().map(column=>column.name)).not.toContain('body');
 }finally{reader.close();}
});

it('writes the streaming state once across multiple chunks and preserves the event cursor',async()=>{
 const f=fixture();
 const job=await f.jobs.submit(f.envelope,{model:'fixture',input:'x'.repeat(1024*1024)});
 await until(()=>f.streams.length===1);
 const monitor=new DatabaseSync(join(f.directory,'owner-inference-jobs.sqlite'));
 try{
  monitor.exec(`CREATE TABLE streaming_writes(id TEXT);
   CREATE TRIGGER count_streaming_writes AFTER UPDATE OF state ON jobs WHEN NEW.state='streaming'
   BEGIN INSERT INTO streaming_writes VALUES(NEW.id); END;`);
  const count=()=>Number(monitor.prepare('SELECT COUNT(*) AS n FROM events WHERE jobId=?').get(job.id)?.n);
  for(let i=1;i<=3;i++){
   f.streams[0].enqueue(new TextEncoder().encode(': keepalive\n\n'));
   await until(()=>count()===i);
  }
  f.streams[0].enqueue(new TextEncoder().encode(done));
  f.streams[0].close();
  await until(()=>f.jobs.state(job.id).state==='completed');
  expect((await f.jobs.poll(f.envelope,0)).events.map(event=>event.cursor)).toEqual([1,2,3,4]);
  expect(monitor.prepare('SELECT COUNT(*) AS n FROM streaming_writes').get()?.n).toBe(1);
 }finally{monitor.close();}
});

it('persists an admitted host stream without per-chunk authorization and preserves every SSE byte', async () => {
 const directory = mkdtempSync(join(tmpdir(), 'brain-burst-'));
 cleanup.push(() => rmSync(directory, {recursive: true, force: true}));
 const encoder = new TextEncoder();
 let source: ReadableStreamDefaultController<Uint8Array> | undefined;
 let checks = 0;
 const jobs = new InferenceJobs({
  directory,
  authorize: async () => {
   if (source) {
    checks++;
    await new Promise(resolve => setTimeout(resolve, 2));
   }
  },
  stream: async () => new Response(new ReadableStream<Uint8Array>({
   start(controller) { source = controller; }
  }))
 });
 cleanup.push(() => jobs.close());
 const envelope = {
  accountId: randomUUID(), brainId: randomUUID(), hostId: randomUUID(),
  sessionId: 'burst', agent: 'codex', sourceRevision: 1, requestId: randomUUID()
 };
 const job = await jobs.submit(envelope, {model: 'fixture'});
 await until(() => !!source);
 const first = ': first\n\n';
 source!.enqueue(encoder.encode(first));
 await until(() => jobs.state(job.id).state === 'streaming');
 const deltas = Array.from({length: 48}, (_, i) => ': ' + i + '\n\n');
 for (const delta of deltas) source!.enqueue(encoder.encode(delta));
 source!.enqueue(encoder.encode(done));
 // A complete Responses event must finish even when the connection remains open.
 await until(() => jobs.state(job.id).state === 'completed');
 const result = await jobs.poll(envelope, 0);
 expect(Buffer.concat(result.events.map(e => Buffer.from(e.data, 'base64'))).toString()).toBe(first + deltas.join('') + done);
 expect(checks).toBe(1); // The receipt read is authorized once; streaming does not query the gateway.
});

it.each([true,false])('retains the original owned Server cancellation receipt after checking the actual worker stop (%s)',async stopped=>{
 const directory=mkdtempSync(join(tmpdir(),'owned-steer-worker-'));cleanup.push(()=>rmSync(directory,{recursive:true,force:true}));
 let readerSignal:AbortSignal|undefined;
 const jobs=new InferenceJobs({directory,authorize:async()=>{},responseStopped:async signal=>signal===readerSignal&&signal.aborted&&stopped,stream:async(_actor,_body,signal)=>{readerSignal=signal;return new Response(new ReadableStream({start(c){c.enqueue(new TextEncoder().encode(': working\n\n'));}}));}});cleanup.push(()=>jobs.close());
 const e={accountId:randomUUID(),brainId:randomUUID(),hostId:randomUUID(),sessionId:'original',agent:'codex',sourceRevision:1,requestId:randomUUID(),invocationId:randomUUID()};
 const job=await jobs.submit(e,{model:'fixture'});await until(()=>jobs.state(job.id).state==='streaming');
 expect(await jobs.cancel(e)).toMatchObject({id:job.id,state:stopped?'cancelled':'unknown'});
});
