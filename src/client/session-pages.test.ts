import { afterEach, expect, it, vi } from 'vitest';
import { readSessionPrefix } from './session-pages';

afterEach(() => vi.unstubAllGlobals());

it('refreshes the entire previously loaded session range even when the API caps each page', async () => {
  const items = Array.from({ length: 95 }, (_, index) => ({ id: `session-${index}`, title: `Session ${index}` }));
  vi.stubGlobal('fetch', async (path: string) => {
    const url = new URL(path, 'http://localhost');
    const offset = Number(url.searchParams.get('offset'));
    const limit = Math.min(30, Number(url.searchParams.get('limit')));
    return Response.json({ items: items.slice(offset, offset + limit), total: items.length, offset, limit, scope: 'test', observedAt: '2026-10-09T00:00:00Z' });
  });
  const refreshed = await readSessionPrefix('project', 75);
  expect(refreshed.items.map(item => item.id)).toEqual(items.slice(0, 75).map(item => item.id));
  expect(refreshed.total).toBe(95);
});

it('stops at the new total when sessions have disappeared since the previous refresh', async () => {
  vi.stubGlobal('fetch', async () => Response.json({ items: [{ id: 'remaining' }], total: 1, offset: 0, limit: 30, scope: 'test', observedAt: '2026-10-09T00:00:00Z' }));
  const refreshed = await readSessionPrefix('', 60);
  expect(refreshed.items.map(item => item.id)).toEqual(['remaining']);
  expect(refreshed.total).toBe(1);
});
