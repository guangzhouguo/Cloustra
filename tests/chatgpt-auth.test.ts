import {createHash, generateKeyPairSync, sign} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtempSync, readdirSync, readFileSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {afterEach, expect, it, vi} from 'vitest';
import {CredentialStore} from '../src/server/chatgpt/credentials.js';
import {ChatGptProvider} from '../src/server/chatgpt/provider';

const keys = generateKeyPairSync('rsa', {modulusLength: 2048});
const otherKeys = generateKeyPairSync('rsa', {modulusLength: 2048});
const issuer = 'https://auth.openai.com';
const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => {for (const close of cleanup.splice(0).reverse()) await close();});
function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'butler-chatgpt-auth-'));
  const state = {nonce: '', claims: {} as Record<string, unknown>, badSignature: false, scope: 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct', expiresIn: 3600, refreshError: '', codeError: '', refreshCalls: 0, responseCalls: 0, codeBodies: [] as URLSearchParams[], exchangeWait: undefined as Promise<void> | undefined, onExchange: undefined as (() => void) | undefined, revocations: [] as URLSearchParams[], refreshBodies: [] as URLSearchParams[], revokeFails: false};
  function jwt() {
    const now = Math.floor(Date.now() / 1000);
    const header = Buffer.from(JSON.stringify({alg: 'RS256', kid: 'test-key'})).toString('base64url');
    const body = Buffer.from(JSON.stringify({iss: issuer, aud: 'oaiapp_test', sub: 'subject-a', email: 'person@example.invalid', iat: now, exp: now + 3600, nonce: state.nonce, ...state.claims})).toString('base64url');
    return `${header}.${body}.${sign('RSA-SHA256', Buffer.from(`${header}.${body}`), state.badSignature ? otherKeys.privateKey : keys.privateKey).toString('base64url')}`;
  }
  const fetcher = (async (url, init) => {
    const request = new Request(url, init);
    if (request.url === `${issuer}/.well-known/openid-configuration`) return Response.json({issuer, jwks_uri: `${issuer}/.well-known/jwks.json`, revocation_endpoint: `${issuer}/api/accounts/oauth/revoke`});
    if (request.url === `${issuer}/.well-known/jwks.json`) return Response.json({keys: [{...keys.publicKey.export({format: 'jwk'}), kid: 'test-key', alg: 'RS256', use: 'sig'}]});
    if (request.url === `${issuer}/api/accounts/oauth/token`) {
      const body = new URLSearchParams(await request.text()); const refresh = body.get('grant_type') === 'refresh_token';
      if (refresh) {
        state.refreshCalls++; state.refreshBodies.push(body); await new Promise(resolve => setTimeout(resolve, 15));
        if (state.refreshError) return Response.json({error: state.refreshError, error_description: 'sk-secret-error'}, {status: 400});
      } else {
        state.codeBodies.push(body); state.onExchange?.(); await state.exchangeWait;
        if (state.codeError) return Response.json({error: state.codeError, error_description: 'private-token-endpoint-detail'}, {status: 400});
      }
      return Response.json({access_token: refresh ? 'access-token-replaced' : 'access-token-original', refresh_token: refresh ? 'refresh-token-replaced' : 'refresh-token-original', id_token: jwt(), token_type: 'Bearer', expires_in: refresh ? 3600 : state.expiresIn, scope: state.scope});
    }
    if (request.url === `${issuer}/api/accounts/oauth/revoke`) {state.revocations.push(new URLSearchParams(await request.text())); return new Response(null, {status: state.revokeFails ? 503 : 200});}
    if (request.url === 'https://api.openai.com/v1/responses') {
      state.responseCalls++;
      return new Response(`data: ${JSON.stringify({type: 'response.completed', response: {status: 'completed', output: [{type: 'message', role: 'assistant', content: [{type: 'output_text', text: 'answer'}]}]}})}\n\n`, {headers: {'content-type': 'text/event-stream'}});
    }
    throw new Error('Unexpected test request');
  }) as typeof fetch;
  const provider = new ChatGptProvider({directory, fetch: fetcher});
  cleanup.push(() => rmSync(directory, {recursive: true, force: true})); cleanup.push(() => provider.close());
  async function start(p = provider) {
    const pending = await p.beginSignIn(); const url = new URL(pending.url); state.nonce = url.searchParams.get('nonce')!;
    return {url, pending, callback: new URL(url.searchParams.get('redirect_uri')!)};
  }
  async function finish(attempt: Awaited<ReturnType<typeof start>>, changes: Record<string, string> = {}) {
    attempt.callback.search = new URLSearchParams({state: attempt.url.searchParams.get('state')!, code: 'test-code', client_id: 'oaiapp_test', ...changes}).toString();
    return fetch(attempt.callback);
  }
  return {provider, state, directory, fetcher, start, finish};
}
function complete(provider: ChatGptProvider) {return provider.complete({input: [{role: 'user', content: 'hello'}], instructions: '', signal: new AbortController().signal, onDelta() {}});}

it('uses fresh OAuth state, nonce, S256 verifier and exact loopback URI with a stable host identity', async () => {
  const f = fixture(), first = await f.start();
  expect(first.url.origin + first.url.pathname).toBe('https://auth.openai.com/api/accounts/authorize');
  expect(first.callback.hostname).toBe('127.0.0.1'); expect(first.callback.pathname).toBe('/auth/callback');
  expect(first.url.searchParams.get('client_id')).toBe('dynamic_agent_client'); expect(first.url.searchParams.get('agent_name_hint')).toBeTruthy();
  expect(first.url.searchParams.get('resource')).toBe('https://api.openai.com/v1'); expect(first.url.searchParams.get('code_challenge_method')).toBe('S256');
  expect((await f.finish(first)).status).toBe(200);
  const body = f.state.codeBodies[0]; expect(body.get('client_id')).toBe('oaiapp_test'); expect(body.get('redirect_uri')).toBe(first.callback.origin + first.callback.pathname);
  expect(createHash('sha256').update(body.get('code_verifier')!).digest('base64url')).toBe(first.url.searchParams.get('code_challenge'));
  expect(await f.provider.status()).toMatchObject({configured: true, source: 'chatgpt-plan', account: 'person@example.invalid', verifiedAt: null});
  const second = await f.start();
  expect(second.url.searchParams.get('client_id')).toBe('oaiapp_test'); expect(second.url.searchParams.has('agent_name_hint')).toBe(false);
  expect(second.url.searchParams.get('ext_agent_host_id')).toBe(first.url.searchParams.get('ext_agent_host_id'));
  for (const field of ['state', 'nonce', 'code_challenge']) expect(second.url.searchParams.get(field)).not.toBe(first.url.searchParams.get(field));
  expect(second.url.searchParams.has('id_token_hint')).toBe(false);
  expect(JSON.stringify(await f.provider.status())).not.toMatch(/access-token|refresh-token|id_token|code_verifier/);
});

const invalidCallbacks: Array<Record<string, string>> = [{state: 'wrong'}, {error: 'access_denied'}, {client_id: ''}];
it.each(invalidCallbacks)('rejects invalid callback %j before exchanging any code', async changes => {
  const f = fixture(), first = await f.start(); const response = await f.finish(first, changes);
  expect(response.status).toBe(400); expect(f.state.codeBodies).toHaveLength(0); expect((await f.provider.status()).configured).toBe(false);
});

it.each([
  {nonce: 'wrong'}, {iss: 'https://evil.invalid'}, {aud: 'oaiapp_other'}, {sub: ''}, {exp: 1}, {iat: 4102444800}, {aud: ['oaiapp_test', 'other'], azp: 'other'},
])('rejects untrusted identity claims %j without saving tokens', async claims => {
  const f = fixture(); f.state.claims = claims; const attempt = await f.start();
  expect((await f.finish(attempt)).status).toBe(400); expect((await f.provider.status()).configured).toBe(false);
  expect(readdirSync(f.directory).filter(file => file.endsWith('.json')).map(file => readFileSync(join(f.directory, file), 'utf8')).join('')).not.toContain('access-token-original');
});

it('verifies JWT signatures against issuer JWKS', async () => {
  const f = fixture(); f.state.badSignature = true; expect((await f.finish(await f.start())).status).toBe(400); expect((await f.provider.status()).configured).toBe(false);
});

it('keeps an existing active API key when a new sign-in fails validation', async () => {
  const f = fixture(); await f.provider.configureApiKey({apiKey: 'sk-active'}); f.state.badSignature = true;
  expect((await f.finish(await f.start())).status).toBe(400); expect(await f.provider.status()).toMatchObject({configured: true, source: 'api-key'});
});

it('does not authorize plan inference without the granted plan scope', async () => {
  const f = fixture(); f.state.scope = 'openid email resource.invoke'; expect((await f.finish(await f.start())).status).toBe(200);
  expect(await f.provider.status()).toMatchObject({configured: false, source: 'chatgpt-plan', account: 'person@example.invalid'});
  await expect(complete(f.provider)).rejects.toMatchObject({code: 'plan_permission'}); expect(f.state.responseCalls).toBe(0);
  const again = await f.start(); expect(again.url.searchParams.get('client_id')).toBe('oaiapp_test'); expect(again.url.searchParams.get('prompt')).toBe('consent');
});

it('refuses a returning client or account identity change and preserves the original registration', async () => {
  const f = fixture(); await f.finish(await f.start());
  const changedClient = await f.start(); expect((await f.finish(changedClient, {client_id: 'oaiapp_other'})).status).toBe(400);
  f.state.claims = {sub: 'subject-b'}; const changedSubject = await f.start(); expect((await f.finish(changedSubject)).status).toBe(400);
  expect(await f.provider.status()).toMatchObject({configured: true, account: 'person@example.invalid'});
});

it('serializes refresh across provider instances and atomically retains the replacement tokens', async () => {
  const f = fixture(); f.state.expiresIn = 1; await f.finish(await f.start());
  const second = new ChatGptProvider({directory: f.directory, fetch: f.fetcher}); cleanup.push(() => second.close());
  await Promise.all([complete(f.provider), complete(second)]);
  expect(f.state.refreshCalls).toBe(1); expect(f.state.responseCalls).toBe(2);
  expect(Object.fromEntries(f.state.refreshBodies[0])).toEqual({grant_type: 'refresh_token', client_id: 'oaiapp_test', refresh_token: 'refresh-token-original', resource: 'https://api.openai.com/v1'});
  const saved = readdirSync(f.directory).filter(file => file.endsWith('.json')).map(file => readFileSync(join(f.directory, file), 'utf8')).join('');
  expect(saved).toContain('refresh-token-replaced'); expect(saved).not.toContain('refresh-token-original');
});

it('clears revoked tokens but retains the issued registration and host ID for reauthorization', async () => {
  const f = fixture(); f.state.expiresIn = 1; const first = await f.start(); await f.finish(first); f.state.refreshError = 'invalid_grant';
  await expect(complete(f.provider)).rejects.toMatchObject({code: 'sign_in_required'}); expect((await f.provider.status()).configured).toBe(false); expect(f.state.responseCalls).toBe(0);
  const again = await f.start(); expect(again.url.searchParams.get('client_id')).toBe('oaiapp_test'); expect(again.url.searchParams.get('ext_agent_host_id')).toBe(first.url.searchParams.get('ext_agent_host_id'));
});

it('signs out locally after unconfirmed revocation and retains only the identity mapping', async () => {
  const f = fixture(); await f.finish(await f.start()); f.state.revokeFails = true; await f.provider.disconnect();
  const status = await f.provider.status(); expect(status.configured).toBe(false); expect(status.reason).toMatch(/撤销.*未.*确认|未.*确认.*撤销/);
  expect(f.state.revocations.length).toBeGreaterThan(0); expect(Object.fromEntries(f.state.revocations[0])).toEqual({token: 'refresh-token-original', token_type_hint: 'refresh_token', client_id: 'oaiapp_test'});
  const again = await f.start(); expect(again.url.searchParams.get('client_id')).toBe('oaiapp_test');
});

it('expires authorization transactions before any token exchange', async () => {
  const f = fixture(), attempt = await f.start(); const future = Date.now() + 11 * 60_000;
  const clock = vi.spyOn(Date, 'now').mockReturnValue(future);
  try {expect((await f.finish(attempt)).status).toBe(400); expect(f.state.codeBodies).toHaveLength(0);}
  finally {clock.mockRestore();}
});

it('keeps only the most recently requested concurrent sign-in attempt active', async () => {
  const f = fixture(); const results = await Promise.allSettled([f.start(), f.start()]);
  expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
  expect(results.filter(result => result.status === 'rejected')).toHaveLength(1);
  const active = results.find(result => result.status === 'fulfilled') as PromiseFulfilledResult<Awaited<ReturnType<typeof f.start>>>;
  expect((await f.finish(active.value)).status).toBe(200);
});

it('does not reuse a callback authorization code', async () => {
  const f = fixture(), attempt = await f.start(); expect((await f.finish(attempt)).status).toBe(200);
  const replay = await f.finish(attempt).catch(() => null); expect(replay === null || replay.status >= 400).toBe(true); expect(f.state.codeBodies).toHaveLength(1);
});

it('cannot overwrite an explicit API key connection with a late OAuth exchange', async () => {
  const f = fixture(), attempt = await f.start();
  let release!: () => void, exchangeStarted!: () => void;
  f.state.exchangeWait = new Promise<void>(resolve => {release = resolve;});
  const started = new Promise<void>(resolve => {exchangeStarted = resolve;}); f.state.onExchange = exchangeStarted;
  const callback = f.finish(attempt); await started;
  await f.provider.configureApiKey({apiKey: 'sk-explicit-connection'}); release();
  expect((await callback).status).toBe(400); expect(await f.provider.status()).toMatchObject({configured: true, source: 'api-key'});
});

it('serializes a rotating refresh across separate host processes', async () => {
  const f = fixture(); f.state.expiresIn = 1; await f.finish(await f.start()); await f.provider.close();
  const script = `
    import {appendFileSync} from 'node:fs';
    import {join} from 'node:path';
    import {ChatGptProvider} from './src/server/chatgpt/provider.ts';
    const directory = process.argv[1];
    const provider = new ChatGptProvider({directory, fetch: async (url, init) => {
      if (String(url).endsWith('/oauth/token')) {
        appendFileSync(join(directory, 'refresh-count.txt'), 'refresh\\n');
        await new Promise(resolve => setTimeout(resolve, 80));
        return Response.json({access_token: 'child-access', refresh_token: 'child-refresh', token_type: 'Bearer', expires_in: 3600, scope: 'openid resource.invoke chatgpt.tokens.use.direct'});
      }
      if (String(url).endsWith('/responses')) return new Response('data: ' + JSON.stringify({type: 'response.completed', response: {status: 'completed', output: [{type: 'message', role: 'assistant', content: [{type: 'output_text', text: 'ok'}]}]}}) + '\\n\\n', {headers: {'content-type': 'text/event-stream'}});
      throw new Error('Unexpected synthetic endpoint');
    }});
    try {await provider.complete({input: [{role: 'user', content: 'hello'}], instructions: '', signal: new AbortController().signal, onDelta() {}});}
    finally {await provider.close();}
  `;
  await Promise.all([1, 2].map(() => promisify(execFile)(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script, f.directory], {cwd: process.cwd(), timeout: 10_000})));
  expect(readFileSync(join(f.directory, 'refresh-count.txt'), 'utf8')).toBe('refresh\n');
});

it('aborts discovery during shutdown and does not leave a sign-in exchange running', async () => {
  const f = fixture(); await f.provider.close();
  let discoveryStarted!: () => void; const started = new Promise<void>(resolve => {discoveryStarted = resolve;});
  let aborted = false;
  const provider = new ChatGptProvider({directory: f.directory, fetch: (async (url, init) => {
    if (String(url).endsWith('/.well-known/openid-configuration')) {
      discoveryStarted();
      return new Promise<Response>((resolve, reject) => {
        const timer = setTimeout(() => resolve(Response.json({})), 150);
        const abort = () => {aborted = true; clearTimeout(timer); reject(new Error('aborted'));};
        if (init?.signal?.aborted) abort(); else init?.signal?.addEventListener('abort', abort, {once: true});
      });
    }
    return f.fetcher(url, init);
  }) as typeof fetch}); cleanup.push(() => provider.close());
  const attempt = await f.start(provider), callback = f.finish(attempt); await started; await provider.close();
  expect((await callback).status).toBe(400); expect(aborted).toBe(true);
});

it.each(['api-key', 'disconnect'] as const)('rejects a late OAuth callback after another instance performs %s', async action => {
  const f = fixture(), attempt = await f.start();
  const second = new ChatGptProvider({directory: f.directory, fetch: f.fetcher}); cleanup.push(() => second.close());
  let release!: () => void, exchangeStarted!: () => void;
  f.state.exchangeWait = new Promise<void>(resolve => {release = resolve;});
  const started = new Promise<void>(resolve => {exchangeStarted = resolve;}); f.state.onExchange = exchangeStarted;
  const callback = f.finish(attempt); await started;
  if (action === 'api-key') await second.configureApiKey({apiKey: 'sk-newer-explicit-connection'});
  else await second.disconnect();
  release();
  expect((await callback).status).toBe(400);
  const expected = action === 'api-key' ? {configured: true, source: 'api-key'} : {configured: false, source: null};
  expect(await second.status()).toMatchObject(expected); expect(await f.provider.status()).toMatchObject(expected);
});

it.each(['api-key', 'disconnect'] as const)('persists cancellation of OAuth across host processes after %s', async action => {
  const f = fixture(), attempt = await f.start();
  let release!: () => void, exchangeStarted!: () => void;
  f.state.exchangeWait = new Promise<void>(resolve => {release = resolve;});
  const started = new Promise<void>(resolve => {exchangeStarted = resolve;}); f.state.onExchange = exchangeStarted;
  const callback = f.finish(attempt); await started;
  const script = `
    import {ChatGptProvider} from './src/server/chatgpt/provider.ts';
    const provider = new ChatGptProvider({directory: process.argv[1], fetch: async () => {throw Error('No external request expected');}});
    try {
      if (process.argv[2] === 'api-key') await provider.configureApiKey({apiKey: 'sk-child-explicit-connection'});
      else await provider.disconnect();
    } finally {await provider.close();}
  `;
  try {await promisify(execFile)(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script, f.directory, action], {cwd: process.cwd(), timeout: 10_000});}
  finally {release();}
  expect((await callback).status).toBe(400);
  expect(await f.provider.status()).toMatchObject(action === 'api-key' ? {configured: true, source: 'api-key'} : {configured: false, source: null});
});

it.each([false, true])('retains an issued client after invalid_grant without activating it (existing API key: %s)', async withApiKey => {
  const f = fixture(); if (withApiKey) await f.provider.configureApiKey({apiKey: 'sk-existing-connection'});
  f.state.codeError = 'invalid_grant'; const first = await f.start();
  const failed = await f.finish(first); expect(failed.status).toBe(400); expect(await failed.text()).not.toContain('private-token-endpoint-detail');
  expect(f.state.codeBodies).toHaveLength(1);
  expect(await f.provider.status()).toMatchObject(withApiKey ? {configured: true, source: 'api-key', account: null} : {configured: false, source: null, account: null});
  await f.provider.close();
  const restarted = new ChatGptProvider({directory: f.directory, fetch: f.fetcher}); cleanup.push(() => restarted.close());
  const again = await f.start(restarted);
  expect(again.url.searchParams.get('client_id')).toBe('oaiapp_test'); expect(again.url.searchParams.has('agent_name_hint')).toBe(false);
  expect(again.url.searchParams.get('ext_agent_host_id')).toBe(first.url.searchParams.get('ext_agent_host_id'));
  for (const field of ['state', 'nonce', 'code_challenge']) expect(again.url.searchParams.get(field)).not.toBe(first.url.searchParams.get(field));
  f.state.codeError = '';
  // A returning authorization may omit client_id; use the retained issued ID.
  again.callback.search = new URLSearchParams({state: again.url.searchParams.get('state')!, code: 'fresh-code'}).toString();
  expect((await fetch(again.callback)).status).toBe(200);
  expect(f.state.codeBodies[1].get('client_id')).toBe('oaiapp_test'); expect(f.state.codeBodies[1].get('code')).toBe('fresh-code');
  expect(await restarted.status()).toMatchObject({configured: true, source: 'chatgpt-plan', account: 'person@example.invalid'});
});

it.each(['api-key', 'disconnect'] as const)('does not retain a late invalid_grant registration after another instance performs %s', async action => {
  const f = fixture(); f.state.codeError = 'invalid_grant'; const attempt = await f.start();
  const second = new ChatGptProvider({directory: f.directory, fetch: f.fetcher}); cleanup.push(() => second.close());
  let release!: () => void, exchangeStarted!: () => void;
  f.state.exchangeWait = new Promise<void>(resolve => {release = resolve;});
  const started = new Promise<void>(resolve => {exchangeStarted = resolve;}); f.state.onExchange = exchangeStarted;
  const callback = f.finish(attempt); await started;
  if (action === 'api-key') await second.configureApiKey({apiKey: 'sk-newer-connection'}); else await second.disconnect();
  const latest = await second.status(); release(); expect((await callback).status).toBe(400);
  expect(await f.provider.status()).toMatchObject({configured: latest.configured, source: latest.source, reason: latest.reason});
  const again = await f.start(second); expect(again.url.searchParams.get('client_id')).toBe('dynamic_agent_client');
});

it('does not replace a validated account with unverified metadata after an expired reauthorization code', async () => {
  const f = fixture(); expect((await f.finish(await f.start())).status).toBe(200);
  f.state.codeError = 'invalid_grant'; expect((await f.finish(await f.start())).status).toBe(400);
  expect(await f.provider.status()).toMatchObject({configured: true, source: 'chatgpt-plan', account: 'person@example.invalid'});
  expect((await f.start()).url.searchParams.get('client_id')).toBe('oaiapp_test');
});

it('does not retain registration recovery when a same-instance replacement starts during its final write', async () => {
  const f = fixture(); f.state.codeError = 'invalid_grant'; const attempt = await f.start();
  let finishExchange!: () => void, exchangeStarted!: () => void;
  f.state.exchangeWait = new Promise<void>(resolve => {finishExchange = resolve;});
  const started = new Promise<void>(resolve => {exchangeStarted = resolve;}); f.state.onExchange = exchangeStarted;
  const callback = f.finish(attempt); await started;
  const blocker = new CredentialStore(f.directory); cleanup.push(() => blocker.close());
  let unlock!: () => void, acquired!: () => void;
  const held = new Promise<void>(resolve => {acquired = resolve;}), released = new Promise<void>(resolve => {unlock = resolve;});
  const lock = blocker.transaction(async () => {acquired(); await released;}); await held;
  finishExchange(); await new Promise<void>(resolve => setImmediate(resolve));
  const changed = f.provider.configureApiKey({apiKey: 'sk-newer-explicit-key'}); unlock();
  await Promise.all([lock, changed]); expect((await callback).status).toBe(400);
  expect((await f.start()).url.searchParams.get('client_id')).toBe('dynamic_agent_client');
});

it('allows only the newest OAuth attempt across instances without changing the active connection', async () => {
  const f = fixture(); await f.provider.configureApiKey({apiKey: 'sk-active'});
  const first = await f.start();
  const second = new ChatGptProvider({directory: f.directory, fetch: f.fetcher}); cleanup.push(() => second.close());
  const newest = await f.start(second);
  f.state.nonce = first.url.searchParams.get('nonce')!;
  expect((await f.finish(first)).status).toBe(400);
  expect(await second.status()).toMatchObject({configured: true, source: 'api-key'});
  f.state.nonce = newest.url.searchParams.get('nonce')!;
  expect((await f.finish(newest)).status).toBe(200);
  expect(await second.status()).toMatchObject({configured: true, source: 'chatgpt-plan'});
});

it('does not save expired-code recovery from an OAuth attempt superseded by another pending attempt', async () => {
  const f = fixture(); f.state.codeError = 'invalid_grant'; const first = await f.start();
  let release!: () => void, exchangeStarted!: () => void;
  f.state.exchangeWait = new Promise<void>(resolve => {release = resolve;});
  const started = new Promise<void>(resolve => {exchangeStarted = resolve;}); f.state.onExchange = exchangeStarted;
  const callback = f.finish(first); await started;
  const second = new ChatGptProvider({directory: f.directory, fetch: f.fetcher}); cleanup.push(() => second.close());
  const newest = await f.start(second); release(); expect((await callback).status).toBe(400);
  expect((await f.finish(newest, {error: 'access_denied'})).status).toBe(400);
  expect((await f.start(second)).url.searchParams.get('client_id')).toBe('dynamic_agent_client');
});
