import { afterEach, expect, it, vi } from 'vitest';
import { apiGet, apiPair, apiPost, PAIRING_REQUIRED_EVENT, requirePairing, setToken } from '../src/client/api';

import { setAccountScope } from '../src/client/computer-scope';

afterEach(() => { setAccountScope(null); setToken(''); vi.unstubAllGlobals(); });

it('pairs with the same-origin cookie and no existing workspace token', async () => {
  let sent: RequestInit | undefined;
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => { expect(path).toBe('/api/mobile/pair'); sent = init; return Response.json({ paired: true }); });
  setToken('old-workspace-token');
  expect(await apiPair('12345678', '我的 iPhone')).toEqual({ paired: true });
  expect(sent?.credentials).toBe('same-origin');
  expect(new Headers(sent?.headers).has('X-Butler-Token')).toBe(false);
  expect(JSON.parse(sent?.body as string)).toEqual({ code: '12345678', deviceName: '我的 iPhone' });
});

it('revokes client access on pairing-required and stops subsequent private sends', async () => {
  const surface = new EventTarget();
  let revoked = false;
  surface.addEventListener(PAIRING_REQUIRED_EVENT, () => { revoked = true; });
  vi.stubGlobal('window', surface);
  let calls = 0;
  vi.stubGlobal('fetch', async () => { calls++; return Response.json({ code: 'PAIRING_REQUIRED', error: '请重新配对' }, { status: 401 }); });
  setToken('workspace-token');
  await expect(apiGet('/api/bootstrap')).rejects.toThrow('请重新配对');
  expect(revoked).toBe(true);
  await expect(apiPost('/api/chat', { text: '不应该发送' })).rejects.toThrow('尚未建立安全连接');
  expect(calls).toBe(1);
});

it('discards a successful response that arrives after its device was revoked', async () => {
  vi.stubGlobal('window', new EventTarget());
  let resolvePrivate!: (response: Response) => void;
  vi.stubGlobal('fetch', (path: string) => path === '/api/bootstrap'
    ? new Promise<Response>(resolve => { resolvePrivate = resolve; })
    : Promise.resolve(Response.json({ code: 'PAIRING_REQUIRED' }, { status: 401 })));
  setToken('workspace-token');
  const stale = apiGet('/api/bootstrap');
  await expect(apiGet('/api/apps/codex/sidebar')).rejects.toThrow();
  resolvePrivate(Response.json({ csrfToken: 'stale-token', messages: ['private history'] }));
  await expect(stale).rejects.toThrow('连接已失效');
});

it('clears private access when the server rejects the connection address or account', async () => {
  const surface = new EventTarget();
  let reason: string | undefined;
  surface.addEventListener(PAIRING_REQUIRED_EVENT, event => { reason = (event as CustomEvent).detail?.reason; });
  vi.stubGlobal('window', surface);
  vi.stubGlobal('fetch', async () => Response.json({ code: 'CONNECTION_REJECTED', error: '连接地址已变化' }, { status: 403 }));
  setToken('workspace-token');
  await expect(apiGet('/api/mobile/access')).rejects.toThrow('连接地址已变化');
  expect(reason).toBe('connection-rejected');
  await expect(apiPost('/api/chat', {})).rejects.toThrow('尚未建立安全连接');
});

it('does not erase workspace access for an ordinary CSRF rejection', async () => {
  const surface = new EventTarget();
  let expired = false;
  surface.addEventListener(PAIRING_REQUIRED_EVENT, () => { expired = true; });
  vi.stubGlobal('window', surface);
  vi.stubGlobal('fetch', async (_path: string, init: RequestInit) => {
    if (init.method === 'GET') return Response.json({ error: '授权校验失败' }, { status: 403 });
    return Response.json({ tokenStillPresent: new Headers(init.headers).get('X-Butler-Token') === 'workspace-token' });
  });
  setToken('workspace-token');
  await expect(apiGet('/api/bootstrap')).rejects.toThrow('授权校验失败');
  expect(expired).toBe(false);
  expect(await apiPost('/api/example', {})).toEqual({ tokenStillPresent: true });
});

it('does not let an old 401 revoke the new pairing or its token', async () => {
  const surface = new EventTarget();
  let invalidations = 0;
  surface.addEventListener(PAIRING_REQUIRED_EVENT, () => { invalidations++; });
  vi.stubGlobal('window', surface);
  let finishOld!: (response: Response) => void;
  vi.stubGlobal('fetch', (path: string, init: RequestInit) => path === '/old-request'
    ? new Promise<Response>(resolve => { finishOld = resolve; })
    : Promise.resolve(Response.json(path === '/api/mobile/pair' ? { paired: true } : { token: new Headers(init.headers).get('X-Butler-Token') })));
  setToken('old-token');
  const oldRequest = apiGet('/old-request');
  requirePairing();
  await apiPair('12345678', 'iPhone');
  setToken('new-token');
  finishOld(Response.json({ code: 'PAIRING_REQUIRED' }, { status: 401 }));
  await expect(oldRequest).rejects.toThrow('连接已失效');
  expect(invalidations).toBe(1);
  expect(await apiPost('/api/example', {})).toEqual({ token: 'new-token' });
});

it('checks access generation again after a delayed error body finishes parsing', async () => {
  vi.stubGlobal('window', new EventTarget());
  let finishBody!: (body: unknown) => void;
  const body = new Promise<unknown>(resolve => { finishBody = resolve; });
  vi.stubGlobal('fetch', async () => ({ ok: false, status: 401, json: () => body }));
  setToken('old-token');
  const oldRequest = apiGet('/old-error-body');
  await Promise.resolve();
  requirePairing();
  setToken('new-token');
  finishBody({ code: 'PAIRING_REQUIRED' });
  await expect(oldRequest).rejects.toThrow('连接已失效');
  vi.stubGlobal('fetch', async (_path: string, init: RequestInit) => Response.json({ token: new Headers(init.headers).get('X-Butler-Token') }));
  expect(await apiPost('/api/example', {})).toEqual({ token: 'new-token' });
});

it.each([503,403,401])('only retries a recoverable account access read (HTTP %s)', async status => {
  setAccountScope('00000000-0000-4000-8000-000000000001');
  const read=vi.fn(async (path:string,init:RequestInit)=>{
    expect(path).toBe('/api/mobile/access');expect(init.method).toBe('GET');
    expect(new Headers(init.headers).get('X-Cloustra-Require-Host-Session')).toBe('1');
    if(read.mock.calls.length===1)return Response.json({code:status===503?'MAC_OFFLINE':'DENIED'},{status});
    return Response.json({mode:'public',paired:true,enabled:true});
  });
  vi.stubGlobal('fetch',read);
  if(status===503)await expect(apiGet('/api/mobile/access')).resolves.toMatchObject({paired:true});
  else await expect(apiGet('/api/mobile/access')).rejects.toMatchObject({status});
  expect(read).toHaveBeenCalledTimes(status===503?2:1);
});
