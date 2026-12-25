import { mkdirSync, readFileSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { lstat, open, readdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import sharp from 'sharp';
import { fixture as makeFixture, token } from './helpers/pdf-preview.js';
import type { PdfRenderer } from '../src/server/uw/pdf-renderer.js';

vi.mock('node:fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return { ...fs, lstat: vi.fn(fs.lstat), open: vi.fn(fs.open) };
});

function fixture(pages = 2, renderer?: PdfRenderer) {
  const render = vi.fn<PdfRenderer>(renderer ?? (async ({ directory }) => {
    for (let page = 1; page <= Math.min(3, pages); page++) {
      const png = await sharp({ create: { width: 16, height: 24, channels: 3, background: { r: page * 50, g: 80, b: 90 } } }).png().toBuffer();
      await writeFile(join(directory, `page-${page}.png`), png);
    }
    return pages;
  }));
  return { ...makeFixture(pages, render), render };
}

it('recovers the next preview after the private cache directory becomes available', async()=>{
  const f=fixture(),cache=join(f.root,'private-data','pdf-previews');
  mkdirSync(join(f.root,'private-data'));
  writeFileSync(cache,'temporarily obstructed');
  expect((await f.previews.project(f.detail))[0].error).toBeTruthy();
  await unlink(cache);
  expect((await f.previews.project(f.detail))[0].pageCount).toBe(2);
});

it('leaves text-file links for explicit download instead of producing failed PDF previews', async () => {
  const f=fixture(),path=join(f.root,'说明.txt');
  writeFileSync(path,'文本文件通过下载入口读取。');
  f.detail.items[0].text=`[说明](<${path}>)\n:codex-file-citation{path="${path}" purpose="output"}`;
  expect(await f.previews.project(f.detail)).toEqual([]);
});

it('skips macOS Downloads before probing files or counting the automatic preview limit on each refresh', async () => {
  const f = fixture();
  const names = Array.from({ length: 12 }, (_, index) => `file-${index}.${['pdf', 'docx', 'pptx', 'xlsx'][index % 4]}`);
  const links = names.map(name => `[file](Downloads/${name})`).join('\n');
  f.detail.items.push({ ...f.detail.items[0], id: 'newer-answer', text: links });
  vi.stubEnv('HOME', f.root);
  vi.stubEnv('USERPROFILE', f.root);
  vi.stubGlobal('process', Object.create(process, { platform: { value: 'darwin' } }));
  try {
    const stats = vi.mocked(lstat).mockClear(), opens = vi.mocked(open).mockClear();
    for (let i = 0; i < 2; i++) {
      const result = await f.previews.project(f.detail);
      const probes = [...stats.mock.calls, ...opens.mock.calls].map(([path]) => String(path));
      expect(probes.filter(path => path.startsWith(join(f.root, 'Downloads')))).toEqual([]);
      expect(result).toMatchObject([{ sourceItemId: 'answer', pageCount: 2 }]);
      expect(f.detail.items[1].text).toBe(links);
    }
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});

it('recognizes local relative and balanced markdown paths, deduplicates references, and binds previews to their message', async () => {
  const f = fixture();
  f.detail.items[0].text = `[报告](${f.path})\n[相对](<Report (draft).pdf>)\n\`${f.path}\``;
  const result = await f.previews.project(f.detail);
  expect(result).toHaveLength(1); expect(result[0].pageCount).toBe(2);
  f.detail.items.push({ ...f.detail.items[0], id: 'second-answer' });
  expect((await f.previews.project(f.detail)).map(p => p.sourceItemId)).toEqual(['answer', 'second-answer']);
});

it('never follows remote URLs or files named only in non-assistant messages', async () => {
  const f = fixture();
  f.detail.items[0].text = '[远程](https://example.invalid/report.pdf)\nhttps://example.invalid/tmp/report.pdf\n[file](file://remote/report.pdf)';
  f.detail.items.push({ ...f.detail.items[0], id: 'user', role: 'user', text: `[私密](<${f.path}>)` });
  f.detail.items.push({ ...f.detail.items[0], id: 'tool', role: 'tool', text: f.path });
  expect(await f.previews.project(f.detail)).toEqual([]);
  f.detail.items[0].text = f.path; f.detail.session.provider = 'zcode';
  expect(await f.previews.project(f.detail)).toEqual([]);
});

it('rejects fake PDFs, symlinks, directories, missing files and oversized files with one clear error each', async () => {
  const f = fixture();
  const fake = join(f.root, 'fake.pdf'); writeFileSync(fake, 'not a pdf, private plain text');
  const symlink = join(f.root, 'link.pdf'); symlinkSync(f.path, symlink);
  const directory = join(f.root, 'dir.pdf'); mkdirSync(directory);
  const large = join(f.root, 'large.pdf'); writeFileSync(large, '%PDF-1.7\n'); truncateSync(large, 50 * 1024 * 1024 + 1);
  for (const path of [fake, symlink, directory, large, join(f.root, 'missing.pdf')]) {
    f.detail.items[0].text = `[PDF](<${path}>)`;
    const result = await f.previews.project(f.detail);
    expect(result).toHaveLength(1); expect(result[0].error).toBeTruthy();
    expect(result[0].pages).toEqual([]); expect(result[0].originalUrl).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain(f.root);
  }
});

it('shows at most three pages while retaining total count and invalidates changed or expired sources', async () => {
  const f = fixture(4);
  const [preview] = await f.previews.project(f.detail); const id = token(preview.originalUrl);
  expect(preview.pageCount).toBe(4); expect(preview.pages.map(p => p.page)).toEqual([1, 2, 3]);
  expect(await f.previews.read(id, 4)).toBeUndefined();
  expect(await f.previews.read('../original', 1)).toBeUndefined();
  expect(await f.previews.read('a'.repeat(43), 1)).toBeUndefined();
  writeFileSync(f.path, Buffer.concat([readFileSync(f.path), Buffer.from('\n% changed\n')]));
  expect(await f.previews.read(id, 1)).toBeUndefined(); expect(await f.previews.read(id, 'original')).toBeUndefined();
  const [changed] = await f.previews.project(f.detail); const changedId = token(changed.originalUrl);
  expect(changedId).not.toBe(id);
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 31 * 60 * 1000);
  expect(await f.previews.read(changedId, 1)).toBeUndefined();
});

it('deduplicates concurrent rendering and retains stable URLs across history refreshes', async () => {
  const f = fixture();
  const [first, second] = await Promise.all([f.previews.project(f.detail), f.previews.project(f.detail)]);
  expect(f.render).toHaveBeenCalledTimes(1);
  expect(first[0].error).toBeUndefined(); expect(first[0].originalUrl).toBe(second[0].originalUrl);
  expect((await f.previews.project(f.detail))[0].originalUrl).toBe(first[0].originalUrl);
});

it('keeps the newest PDF replies when history exceeds the bounded preview window', async () => {
  const f = fixture();
  writeFileSync(f.path, 'invalid PDF fixture keeps this reference-selection test fast');
  f.detail.items = Array.from({ length: 13 }, (_, index) => ({ ...f.detail.items[0], id: `answer-${index}` }));
  const result = await f.previews.project(f.detail);
  expect(result.map(preview => preview.sourceItemId)).toEqual([
    'answer-1', 'answer-2', 'answer-3', 'answer-4', 'answer-5', 'answer-6',
    'answer-7', 'answer-8', 'answer-9', 'answer-10', 'answer-11', 'answer-12',
  ]);
});

it('recognizes output citation directives but never previews paths in fenced examples', async () => {
  const f = fixture();
  f.detail.items[0].text = `:codex-file-citation{path="${f.path}" purpose="output"}\n\`\`\`markdown\n[secret](/tmp/secret.pdf)\n\`\`\``;
  const result = await f.previews.project(f.detail);
  expect(result).toHaveLength(1); expect(result[0].pageCount).toBe(2);
  expect(result[0].kind).toBe('pdf');
  expect((await f.previews.read(token(result[0].originalUrl), 'original'))?.sourcePath).toBe(f.path);
});

it('still validates renderer output before issuing any download token', async () => {
  const f = fixture(1, async ({ directory }) => {
    await writeFile(join(directory, 'page-1.png'), 'invalid image');
    return 1;
  });
  const [preview] = await f.previews.project(f.detail);
  expect(preview.error).toMatch(/图片/);
  expect(preview.originalUrl).toBeUndefined();
  expect((await readdir(join(f.root, 'private-data/pdf-previews'))).filter(name => name.startsWith('preview-'))).toEqual([]);
});

it('close cancels active and queued renders, waits for cleanup and prevents new renders', async () => {
  let markStarted!: () => void;
  const started = new Promise<void>(resolve => { markStarted = resolve; });
  const signals: AbortSignal[] = [];
  const f = fixture(1, async ({ signal }) => {
    signals.push(signal);
    if (signals.length === 2) markStarted();
    await new Promise<void>((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
    return 1;
  });
  f.detail.items = Array.from({ length: 4 }, (_, i) => ({ ...f.detail.items[0], id: `answer-${i}` }));
  const pending = f.previews.project(f.detail);
  await started;
  await f.previews.close();
  expect(signals).toHaveLength(2);
  expect(signals.every(signal => signal.aborted)).toBe(true);
  expect((await pending).every(preview => preview.error && !preview.originalUrl)).toBe(true);
  expect((await readdir(join(f.root, 'private-data/pdf-previews'))).filter(name => name.startsWith('preview-'))).toEqual([]);
  await f.previews.project(f.detail);
  expect(f.render).toHaveBeenCalledTimes(2);
  await f.previews.close();
});
