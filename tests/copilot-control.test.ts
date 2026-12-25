import { afterEach, expect, it, vi } from 'vitest';
import { runCopilotTurn } from '../src/client/copilot/control';
import { setAccessMode, setToken } from '../src/client/api';
import { setAccountScope } from '../src/client/computer-scope';
import { randomUUID } from 'node:crypto';
afterEach(() => {
  vi.unstubAllGlobals();
  setToken('');
  setAccessMode('local');
  setAccountScope(null);
});
const input = () => ({
  requestId: randomUUID(),
  text: '你好',
  history: [],
  signal: new AbortController().signal,
});
it('uses the authenticated current-host route and preserves the original turn identity', async () => {
  let sent: any;
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    sent = { path, body: JSON.parse(String(init.body)), headers: init.headers };
    return Response.json({ text: '你好，有什么需要帮忙的？' });
  });
  setToken('fixture');
  const request = input();
  expect(await runCopilotTurn(request)).toEqual({ text: '你好，有什么需要帮忙的？' });
  expect(sent.path).toBe('/api/copilot/turn');
  expect(sent.body).toEqual({ requestId: request.requestId, text: '你好', history: [] });
  expect(sent.headers['X-Butler-Token']).toBe('fixture');
});
it('never retries an uncertain send or sends a cancelled turn', async () => {
  let count = 0;
  vi.stubGlobal('fetch', async () => {
    count++;
    throw TypeError('offline');
  });
  setToken('fixture');
  await expect(runCopilotTurn(input())).rejects.toThrow();
  expect(count).toBe(1);
  const request = input();
  const abort = new AbortController();
  abort.abort();
  await expect(runCopilotTurn({ ...request, signal: abort.signal })).rejects.toThrow();
  expect(count).toBe(1);
});
it('discards replies after the selected account changes', async () => {
  let finish: ((v: Response) => void) | undefined;
  vi.stubGlobal('fetch', () => new Promise<Response>((resolve) => (finish = resolve)));
  setToken('fixture');
  setAccountScope('00000000-0000-4000-8000-000000000001');
  const pending = runCopilotTurn(input()).catch((cause) => cause);
  await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
  setAccountScope('00000000-0000-4000-8000-000000000002');
  finish!(Response.json({ text: 'private answer' }));
  expect(await pending).toBeInstanceOf(Error);
});
it('rejects a response containing a caller-controlled navigation URL', async () => {
  vi.stubGlobal('fetch', async () =>
    Response.json({
      text: '打开',
      links: [{ label: '外站', sessionId: randomUUID(), url: 'https://invalid.example' }],
    }),
  );
  setToken('fixture');
  await expect(runCopilotTurn(input())).rejects.toThrow(/格式/);
});
it('bounds encoded conversation history while preserving the newest messages', async () => {
  let body = '';
  vi.stubGlobal('fetch', async (_path: string, init: RequestInit) => {
    body = String(init.body);
    return Response.json({ text: '继续。' });
  });
  setToken('fixture');
  const history = Array.from({ length: 16 }, (_, i) => ({
    role: 'assistant' as const,
    text: i + ':' + '中文材料'.repeat(999),
  }));
  await runCopilotTurn({ ...input(), history });
  expect(new TextEncoder().encode(body).byteLength).toBeLessThanOrEqual(96 * 1024);
  expect(JSON.parse(body).history.at(-1)).toEqual(history.at(-1));
});
