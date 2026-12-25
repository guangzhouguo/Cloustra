import {mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {afterEach, expect, it} from 'vitest';
import {CredentialStore} from '../src/server/chatgpt/credentials';
import {ChatGptError, ChatGptProvider} from '../src/server/chatgpt/provider';

const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });
function fixture(reply: (request: Request) => Promise<Response> | Response = () => completed('hello')) {
  const directory = mkdtempSync(join(tmpdir(), 'butler-chatgpt-'));
  const requests: Request[] = [];
  const options = {directory, fetch: (async (url, init) => {
    const request = new Request(url, init); requests.push(request); return reply(request);
  }) as typeof fetch};
  const provider = new ChatGptProvider(options);
  cleanup.push(() => rmSync(directory, {recursive: true, force: true}));
  cleanup.push(() => provider.close());
  return {directory, requests, provider, options};
}
function stream(events: unknown[], cutEvery = 7) {
  const bytes = new TextEncoder().encode(events.map(event => `data: ${JSON.stringify(event)}\r\n\r\n`).join(''));
  return new Response(new ReadableStream({start(controller) {
    for (let offset = 0; offset < bytes.length; offset += cutEvery) controller.enqueue(bytes.slice(offset, offset + cutEvery));
    controller.close();
  }}), {headers: {'content-type': 'text/event-stream'}});
}
function completed(text: string) {
  return stream([
    {type: 'response.output_text.delta', delta: text},
    {type: 'response.completed', response: {status: 'completed', model: 'gpt-test', output: [{type: 'message', role: 'assistant', content: [{type: 'output_text', text}]}], usage: {input_tokens: 12, output_tokens: 4}}},
  ]);
}
function complete(provider: ChatGptProvider, onDelta = (_: string) => {}, signal = new AbortController().signal) {
  return provider.complete({input: [{role: 'user', content: 'Visible dialogue'}], instructions: 'Discussion only.', signal, onDelta});
}

it('persists only an explicit connection and never returns a secret from status or settings', async () => {
  const f = fixture();
  expect(await f.provider.status()).toMatchObject({configured: false, source: null, verifiedAt: null});
  const saved = await f.provider.configureApiKey({apiKey: 'sk-test-host-only-secret', model: 'gpt-test'});
  expect(saved).toMatchObject({configured: true, source: 'api-key', model: 'gpt-test', verifiedAt: null});
  expect(JSON.stringify(saved)).not.toContain('sk-test-host-only-secret');
  await f.provider.updateSettings({model: 'gpt-other', reasoningEffort: 'high'});
  await f.provider.close();
  const restarted = new ChatGptProvider(f.options); cleanup.push(() => restarted.close());
  expect(await restarted.status()).toMatchObject({source: 'api-key', model: 'gpt-other', reasoningEffort: 'high'});
  expect(f.requests).toHaveLength(0);
  expect(statSync(f.directory).mode & 0o777).toBe(0o700);
  for (const file of readdirSync(f.directory)) expect(statSync(join(f.directory, file)).mode & 0o777).toBe(0o600);
});

it('sends only whitelisted text context to the official streaming endpoint and waits for completion', async () => {
  const f = fixture(() => completed('你好 👋'));
  await f.provider.configureApiKey({apiKey: 'sk-test-secret', model: 'gpt-test'});
  const deltas: string[] = [];
  expect(await complete(f.provider, delta => deltas.push(delta))).toEqual({text: '你好 👋', model: 'gpt-test', inputTokens: 12, outputTokens: 4});
  expect(deltas.join('')).toBe('你好 👋');
  expect(f.requests).toHaveLength(1);
  expect(f.requests[0].url).toBe('https://api.openai.com/v1/responses');
  expect(f.requests[0].headers.get('authorization')).toBe('Bearer sk-test-secret');
  expect(await f.requests[0].json()).toEqual({model: 'gpt-test', input: [{role: 'user', content: 'Visible dialogue'}], instructions: 'Discussion only.', reasoning: {effort: 'medium'}, store: false, stream: true});
  expect((await f.provider.status()).verifiedAt).toBeTruthy();
});

it.each([
  ['stream_interrupted', [{type: 'response.output_text.delta', delta: 'partial'}]],
  ['response_incomplete', [{type: 'response.incomplete', response: {status: 'incomplete'}}]],
  ['usage_limit', [{type: 'response.output_text.delta', delta: 'partial'}, {type: 'response.failed', response: {error: {code: 'subscription_sharing_usage_limit_exceeded', message: 'sk-secret-must-not-leak'}}}]],
  ['response_failed', [{type: 'error', code: 'unknown_error', message: 'sk-secret-must-not-leak'}]],
])('does not replay or call a partial %s stream successful', async (code, events) => {
  const f = fixture(() => stream(events)); await f.provider.configureApiKey({apiKey: 'sk-test', model: 'gpt-test'});
  await expect(complete(f.provider)).rejects.toMatchObject({code, safeForDisplay: true});
  expect((await f.provider.status()).verifiedAt).toBeNull(); expect(f.requests).toHaveLength(1);
});

it('requires response.completed even when a stream ends with DONE', async () => {
  const f = fixture(() => new Response('data: [DONE]\n\n', {headers: {'content-type': 'text/event-stream'}}));
  await f.provider.configureApiKey({apiKey: 'sk-test'});
  await expect(complete(f.provider)).rejects.toMatchObject({code: 'stream_interrupted'});
});

it.each([401, 403, 429, 503])('redacts HTTP %s bodies and does not fall back or retry', async status => {
  const f = fixture(() => Response.json({detail: 'Bearer sk-private-upstream-secret'}, {status}));
  await f.provider.configureApiKey({apiKey: 'sk-test'});
  let error: unknown; try { await complete(f.provider); } catch (caught) { error = caught; }
  expect(error).toBeInstanceOf(ChatGptError); expect(String(error)).not.toContain('sk-private'); expect(f.requests).toHaveLength(1);
});

it('turns transport failures into safe errors without replay', async () => {
  const f = fixture(() => {throw new Error('network header Authorization: Bearer sk-test-secret');});
  await f.provider.configureApiKey({apiKey: 'sk-test'});
  await expect(complete(f.provider)).rejects.toMatchObject({code: 'network_error', safeForDisplay: true});
  expect(f.requests).toHaveLength(1);
});

it('cancels a stalled stream and clears credentials on disconnect', async () => {
  let cancelled = false;
  const f = fixture(() => new Response(new ReadableStream({cancel() {cancelled = true;}}), {headers: {'content-type': 'text/event-stream'}}));
  await f.provider.configureApiKey({apiKey: 'sk-test'});
  const pending = complete(f.provider).catch(error => error);
  await new Promise(resolve => setTimeout(resolve, 25)); await f.provider.disconnect(); expect(await pending).toMatchObject({code: 'cancelled'});
  expect(cancelled).toBe(true); expect(await f.provider.status()).toMatchObject({configured: false, source: null});
  expect(readdirSync(f.directory).filter(file => file.endsWith('.json')).map(file => readFileSync(join(f.directory, file), 'utf8')).join('')).not.toContain('sk-test');
});

it('does not send requests already cancelled or containing non-dialogue roles', async () => {
  const f = fixture(); await f.provider.configureApiKey({apiKey: 'sk-test'});
  const controller = new AbortController(); controller.abort();
  await expect(complete(f.provider, () => {}, controller.signal)).rejects.toMatchObject({code: 'cancelled'});
  await expect(f.provider.complete({input: [{role: 'system' as 'user', content: 'hidden'}], instructions: '', signal: new AbortController().signal, onDelta() {}})).rejects.toMatchObject({code: 'invalid_input'});
  expect(f.requests).toHaveLength(0);
});

it('refuses a symbolic credential file instead of following or overwriting it', async () => {
  const f = fixture(); await f.provider.configureApiKey({apiKey: 'sk-test'}); await f.provider.close();
  const file = readdirSync(f.directory).find(file => file.endsWith('.json'))!; expect(file).toBeTruthy();
  const outside = join(f.directory, 'outside.txt'); writeFileSync(outside, 'do not overwrite'); rmSync(join(f.directory, file)); symlinkSync(outside, join(f.directory, file));
  const restarted = new ChatGptProvider(f.options); cleanup.push(() => restarted.close());
  await expect(restarted.status()).rejects.toMatchObject({code: 'credential_storage'});
  expect(readFileSync(outside, 'utf8')).toBe('do not overwrite');
});

it('passes an explicitly disabled reasoning setting instead of silently restoring model defaults', async () => {
  const f = fixture(); await f.provider.configureApiKey({apiKey: 'sk-test', model: 'gpt-test'});
  await f.provider.updateSettings({model: 'gpt-test', reasoningEffort: 'none'}); await complete(f.provider);
  expect((await f.requests[0].json()).reasoning).toEqual({effort: 'none'});
});

it('retains rejected credentials only for explicit reauthorization or revocation and blocks new inference', async () => {
  const f = fixture(() => Response.json({error: {code: 'invalid_api_key'}}, {status: 401}));
  await f.provider.configureApiKey({apiKey: 'sk-rejected-test'});
  await expect(complete(f.provider)).rejects.toMatchObject({code: 'sign_in_required'});
  expect((await f.provider.status()).configured).toBe(false);
  await expect(complete(f.provider)).rejects.toMatchObject({code: 'sign_in_required'});
  expect(f.requests).toHaveLength(1);
  const saved = readdirSync(f.directory).filter(file => file.endsWith('.json')).map(file => readFileSync(join(f.directory, file), 'utf8')).join('');
  expect(saved).toContain('sk-rejected-test');
  await f.provider.disconnect();
  expect(readdirSync(f.directory).filter(file => file.endsWith('.json')).map(file => readFileSync(join(f.directory, file), 'utf8')).join('')).not.toContain('sk-rejected-test');
});

it('rejects a completed response containing an unsolicited tool call without dispatching it', async () => {
  const f = fixture(() => stream([{type: 'response.completed', response: {status: 'completed', output: [{type: 'function_call', name: 'shell', arguments: '{}'}]}}]));
  await f.provider.configureApiKey({apiKey: 'sk-test'});
  await expect(complete(f.provider)).rejects.toMatchObject({code: 'unsupported_response'}); expect(f.requests).toHaveLength(1);
});

it.each(['api-key', 'disconnect', 'abort'] as const)('does not complete an inference cancelled during its final credential write by %s', async action => {
  let streamController!: ReadableStreamDefaultController<Uint8Array>, requestStarted!: () => void;
  const started = new Promise<void>(resolve => {requestStarted = resolve;});
  const f = fixture(() => new Response(new ReadableStream<Uint8Array>({start(controller) {streamController = controller; requestStarted();}}), {headers: {'content-type': 'text/event-stream'}}));
  await f.provider.configureApiKey({apiKey: 'sk-original'});
  const controller = new AbortController(), result = complete(f.provider, () => {}, controller.signal).then(value => ({value}), error => ({error}));
  await started;
  const blocker = new CredentialStore(f.directory); cleanup.push(() => blocker.close());
  let release!: () => void, acquired!: () => void;
  const held = new Promise<void>(resolve => {acquired = resolve;}), unlock = new Promise<void>(resolve => {release = resolve;});
  const lock = blocker.transaction(async () => {acquired(); await unlock;}); await held;
  streamController.enqueue(new TextEncoder().encode(await completed('answer').text())); streamController.close();
  // Let the closed stream reach its final durable write, which the real SQLite lock holds.
  await new Promise<void>(resolve => setImmediate(resolve));
  const changed = action === 'api-key' ? f.provider.configureApiKey({apiKey: 'sk-replacement'}) : action === 'disconnect' ? f.provider.disconnect() : (controller.abort(), Promise.resolve());
  release(); await Promise.all([lock, changed]);
  expect(await result).toMatchObject({error: {code: 'cancelled'}});
  expect((await f.provider.status()).verifiedAt).toBeNull();
});

it('rejects a completed reply if another provider instance replaced its connection while it streamed', async () => {
  let streamController!: ReadableStreamDefaultController<Uint8Array>, requestStarted!: () => void;
  const started = new Promise<void>(resolve => {requestStarted = resolve;});
  const f = fixture(() => new Response(new ReadableStream<Uint8Array>({start(controller) {streamController = controller; requestStarted();}}), {headers: {'content-type': 'text/event-stream'}}));
  await f.provider.configureApiKey({apiKey: 'sk-original'});
  const result = complete(f.provider).then(value => ({value}), error => ({error})); await started;
  const second = new ChatGptProvider(f.options); cleanup.push(() => second.close());
  // Reusing the same key is still an explicit new connection; token equality is insufficient.
  await second.configureApiKey({apiKey: 'sk-original'});
  streamController.enqueue(new TextEncoder().encode(await completed('answer').text())); streamController.close();
  expect(await result).toMatchObject({error: {code: 'cancelled'}}); expect((await second.status()).verifiedAt).toBeNull();
});

it.each(['pending', 'declined'] as const)('keeps the active inference when a new OAuth attempt is %s', async outcome => {
  let streamController!: ReadableStreamDefaultController<Uint8Array>, requestStarted!: () => void;
  const started = new Promise<void>(resolve => {requestStarted = resolve;});
  const f = fixture(() => new Response(new ReadableStream<Uint8Array>({start(controller) {streamController = controller; requestStarted();}}), {headers: {'content-type': 'text/event-stream'}}));
  await f.provider.configureApiKey({apiKey: 'sk-current'});
  const result = complete(f.provider).then(value => ({value}), error => ({error})); await started;
  const attempt = new URL((await f.provider.beginSignIn()).url);
  if (outcome === 'declined') {
    const callback = new URL(attempt.searchParams.get('redirect_uri')!);
    callback.search = new URLSearchParams({state: attempt.searchParams.get('state')!, error: 'access_denied'}).toString();
    expect((await fetch(callback)).status).toBe(400);
  }
  streamController.enqueue(new TextEncoder().encode(await completed('still active').text())); streamController.close();
  expect(await result).toMatchObject({value: {text: 'still active'}});
  expect(await f.provider.status()).toMatchObject({configured: true, source: 'api-key', verifiedAt: expect.any(String)});
});

it('does not let a late 401 disable another instance’s new connection using the same key', async () => {
  let respond!: (response: Response) => void, requestStarted!: () => void;
  const started = new Promise<void>(resolve => {requestStarted = resolve;});
  const response = new Promise<Response>(resolve => {respond = resolve;});
  const f = fixture(() => {requestStarted(); return response;});
  await f.provider.configureApiKey({apiKey: 'sk-same-key'});
  const result = complete(f.provider).then(value => ({value}), error => ({error})); await started;
  const second = new ChatGptProvider(f.options); cleanup.push(() => second.close());
  await second.configureApiKey({apiKey: 'sk-same-key'});
  respond(Response.json({error: {code: 'invalid_api_key'}}, {status: 401}));
  expect(await result).toMatchObject({error: {code: 'cancelled'}});
  expect(await second.status()).toMatchObject({configured: true, source: 'api-key', verifiedAt: null});
});

it('does not persist a 401 from an operation cancelled while the rejection write is waiting', async () => {
  let respond!: (response: Response) => void, requestStarted!: () => void;
  const started = new Promise<void>(resolve => {requestStarted = resolve;});
  const response = new Promise<Response>(resolve => {respond = resolve;});
  const f = fixture(() => {requestStarted(); return response;});
  await f.provider.configureApiKey({apiKey: 'sk-current'});
  const controller = new AbortController(), result = complete(f.provider, () => {}, controller.signal).then(value => ({value}), error => ({error})); await started;
  const blocker = new CredentialStore(f.directory); cleanup.push(() => blocker.close());
  let unlock!: () => void, acquired!: () => void;
  const held = new Promise<void>(resolve => {acquired = resolve;}), released = new Promise<void>(resolve => {unlock = resolve;});
  const lock = blocker.transaction(async () => {acquired(); await released;}); await held;
  respond(Response.json({error: {code: 'invalid_api_key'}}, {status: 401})); await new Promise<void>(resolve => setImmediate(resolve));
  controller.abort(); unlock(); await lock;
  expect(await result).toMatchObject({error: {code: 'cancelled'}});
  expect(await f.provider.status()).toMatchObject({configured: true, source: 'api-key'});
});
