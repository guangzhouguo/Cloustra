import { lstat, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { expect, it, vi } from 'vitest';
import { assistantImageSources } from '../src/server/adapters/codex-images.js';
import { SessionImages } from '../src/server/session-images.js';

vi.mock('node:fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return { ...fs, lstat: vi.fn(fs.lstat) };
});

it('keeps macOS Downloads image references without probing files on session load or refresh', async () => {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'session-image-home-')));
  const images = new SessionImages();
  try {
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'blue' } }).png().toBuffer();
    const path = join(home, 'Downloads', 'chart.png'), regular = join(home, 'Downloads-other', 'chart.png');
    for (const folder of ['Downloads', 'Downloads-other']) await mkdir(join(home, folder));
    for (const file of [path, regular]) await writeFile(file, png);
    vi.stubEnv('HOME', home);
    vi.stubEnv('USERPROFILE', home);
    const text = `![下载](<${path}>)\n![工作区](<${regular}>)`;
    const item = { id: 'message', turnId: 'turn', kind: 'agentMessage', role: 'assistant' as const, text, timestamp: null };
    const detail = { session: { id: 'thread', provider: 'codex' as const }, items: [{ ...item, imageSources: assistantImageSources(text, item) }] };
    vi.stubGlobal('process', Object.create(process, { platform: { value: 'darwin' } }));
    const stats = vi.mocked(lstat).mockClear();
    for (const defer of [false, true]) {
      const [projected] = (await images.project(detail, 'codex', defer)).items;
      expect(stats).not.toHaveBeenCalledWith(path);
      expect(projected.text).toBe(text);
      expect(projected.images?.[0]).toEqual({ id: expect.any(String), name: 'chart.png', sourceUrl: path, unavailable: true });
      const token = projected.images?.[1]?.url?.split('/').at(-1);
      expect((await images.read(token ?? '', 'thread'))?.bytes).toEqual(png);
    }
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await images.close();
    await rm(home, { recursive: true, force: true });
  }
});
