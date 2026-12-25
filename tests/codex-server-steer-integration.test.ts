import {randomUUID} from 'node:crypto';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect, it, vi} from 'vitest';
import {CodexServerConnection} from '../src/server/agent-workbench/connection';
import {CodexServerService} from '../src/server/agent-workbench/service';
import {CodexServerStore} from '../src/server/agent-workbench/store';
import {OwnerInferenceDevice} from '../src/server/brain-inference/device';
import {InferenceJobs} from '../src/server/brain-inference/jobs';
import {OwnedCodexInference} from '../src/server/brain-inference/owned-codex';

const engine = process.env.CLOUSTRA_CODEX_BODY_FIXTURE_EXECUTABLE;
const model = 'gpt-5.4';
const initial = 'First fixture input.';
const correction = 'Additional fixture input.';
const answer = 'Correction received in the original turn.';
const frame = (type: string, data: Record<string, unknown>) =>
  'event: ' + type + '\ndata: ' + JSON.stringify({type, ...data}) + '\n\n';

it.runIf(process.env.CLOUSTRA_BRAIN_AGENT_INTEGRATION === '1' && engine)(
  'steers a collaboration session on the original owner lease while its device has a group selected', async () => {
    const root = mkdtempSync(join(tmpdir(), 'room-steer-integration-'));
    const accountId = randomUUID(), hostId = randomUUID(), brainId = randomUUID(), sessionId = randomUUID();
    const policy = {mode: 'group-pool', state: 'active', revision: 3, deviceId: hostId, poolId: randomUUID(), brainId: null};
    const generations: string[][] = [], leases: string[] = [], releases: string[] = [];
    const stopped = new WeakSet<AbortSignal>();
    const jobs = new InferenceJobs({
      directory: join(root, 'head'), authorize: async () => ({authorized:true}),
      responseStopped: async signal => signal.aborted && stopped.has(signal),
      stream: async (_actor, raw, signal) => {
        const input = (raw as {input: Array<{role?: string; content?: Array<{text?: string}>}>}).input;
        const messages = input.filter(row => row.role === 'user' && Array.isArray(row.content))
          .flatMap(row => row.content!.map(part => part.text)).filter((s): s is string => s === initial || s === correction);
        generations.push(messages);
        const response = {id: 'resp_' + randomUUID(), object:'response', model, created_at: 1700000000};
        const created = frame('response.created', {response: {...response, status:'in_progress', output:[]}});
        if (!messages.includes(correction)) {
          return new Response(new ReadableStream({
            start(controller) { controller.enqueue(Buffer.from(created)); },
            cancel() { stopped.add(signal); }
          }), {headers:{'Content-Type':'text/event-stream'}});
        }
        const item = {id:'msg_' + randomUUID(), type:'message', role:'assistant', status:'completed',
          content:[{type:'output_text', text:answer, annotations:[]}]};
        return new Response(created + frame('response.output_item.added', {output_index:0, item:{...item, status:'in_progress', content:[]}}) +
          frame('response.output_text.delta', {output_index:0, content_index:0, item_id:item.id, delta:answer}) +
          frame('response.output_item.done', {output_index:0, item}) + frame('response.completed',
            {response:{...response, status:'completed', output:[item], usage:{input_tokens:7, output_tokens:2, total_tokens:9}}}),
          {headers:{'Content-Type':'text/event-stream'}});
      }
    });
    const member = {id:sessionId, agent:'codex'};
    const device = new OwnerInferenceDevice({
      directory:join(root, 'device'), inventory:() => ({revision:'fixture', ready:true, groupReady:true, deviceSources:1,
        inFlight:0, reason:'', engines:['codex'], sessions:[member], scopedSessions:[member]}),
      call:async (operation, input) => {
        const v = input as Record<string, any>;
        if (operation === 'device-state') return {accountId, hostId, brainId, policy};
        if (operation === 'group-capabilities') return {protocol:1, groupReadiness:true, deviceSources:1, instantDeviceSources:true};
        if (operation === 'observe') return policy;
        if (operation === 'supply') return {authorized:true, available:true, ownedCodexSteer:true, models:[{id:model, label:model, efforts:['medium'], defaultEffort:'medium'}]};
        expect(v.headId).toBe(brainId);
        expect(v.sessionId).toBe(sessionId);
        if (operation === 'lease-acquire') {
          leases.push(v.invocationId);
          return {policy, lease:{...v, hostId, state:'active'}};
        }
        if (operation === 'lease-state') return {...v, hostId, state:'active'};
        if (operation === 'lease-release') { releases.push(v.result); return {...v, hostId, state:'released'}; }
        const envelope = {accountId, hostId, brainId, headId:brainId, sessionId, invocationId:v.invocationId,
          agent:'codex', sourceRevision:policy.revision, requestId:v.requestId};
        if (operation === 'submit') return jobs.submit(envelope, v.body);
        if (operation === 'poll') return jobs.poll(envelope, v.after);
        if (operation === 'cancel') return jobs.cancel(envelope);
        throw Error('Unexpected fixture operation ' + operation);
      }
    });
    const local = new CodexServerConnection({executable:() => null});
    const errors: string[] = [];
    const owner = new OwnedCodexInference({directory:join(root,'policy'), home:join(root,'codex-home'), executable:() => engine!, device,
      create: options => {
        const rpc = new CodexServerConnection({...options, env:{HOME:root, CODEX_HOME:options.env!.CODEX_HOME,
          CLOUSTRA_SOURCE_AUTHORIZE_URL: options.env!.CLOUSTRA_SOURCE_AUTHORIZE_URL,
          CLOUSTRA_SOURCE_CAPABILITY: options.env!.CLOUSTRA_SOURCE_CAPABILITY, PATH:'/usr/bin:/bin', TMPDIR:root}});
        rpc.onEvent(e => { if (e.method === 'error') errors.push(String(e.params.willRetry)); });
        return rpc;
      }});
    const service = new CodexServerService({rpc:local, directory:root, store:new CodexServerStore(join(root,'sessions.sqlite')),
      projects:() => [], collaborationSession:() => true, inference:owner, inferenceCatalog:source => device.catalog(source)});
    try {
      service.create({requestId:randomUUID(), projectId:null, title:'Fixture room'}, {id:sessionId});
      const send = {model, effort:'medium', requestId:randomUUID(), text:initial};
      await service.sendRequest(sessionId, send);
      await vi.waitFor(() => expect(generations).toEqual([[initial]]), {timeout:10000});
      const current = service.session(sessionId);
      expect(current.state).toBe('running');
      const next = {...send, requestId:randomUUID(), text:correction, expectedTurnId:current.turnId!};
      await service.sendRequest(sessionId, next);
      await service.sendRequest(sessionId, next);
      await vi.waitFor(() => expect(service.session(sessionId).state).toBe('completed'), {timeout:10000});
      await vi.waitFor(() => expect(releases).toEqual(['completed']));
      const detail = service.session(sessionId);
      expect(detail.turnId).toBe(current.turnId);
      expect(detail.messages.filter(m => m.role === 'user').map(m => [m.text, m.turnId])).toEqual([[initial,current.turnId],[correction,current.turnId]]);
      expect(detail.messages.some(m => m.role === 'assistant' && m.text === answer)).toBe(true);
      expect(generations).toEqual([[initial],[initial,correction]]);
      expect(leases).toHaveLength(1);
      expect(errors).toEqual([]);
    } finally {
      service.close();
      await owner.close();
      await device.close();
      await jobs.close();
      rmSync(root, {recursive:true, force:true, maxRetries:4, retryDelay:100});
    }
  }, 30000);
