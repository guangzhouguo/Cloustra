import { fixturePython } from './helpers/python.js';
import { fixture, token } from './helpers/pdf-preview.js';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { expect, it } from 'vitest';
import { pdfCommand } from '../src/server/uw/pdf-renderer.js';

const missingPoppler = ['pdfinfo', 'pdftoppm'].filter(name => (spawnSync(pdfCommand(name as 'pdfinfo' | 'pdftoppm'), ['-v'], { timeout: 5000 }).error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT');
if (missingPoppler.length && process.env.CI) throw new Error(`Missing required Poppler tools: ${missingPoppler.join(', ')}`);
if (missingPoppler.length) console.warn(`Skipping real PDF rendering: missing ${missingPoppler.join(', ')}`);
const integration = it.skipIf(missingPoppler.length > 0);

integration('renders actual two-page PDFs into bounded distinct PNGs and preserves authenticated original bytes', async () => {
  const f = fixture(); const original = readFileSync(f.path); const detail = structuredClone(f.detail);
  const [preview] = await f.previews.project(f.detail);
  expect(preview).toMatchObject({ sourceItemId: 'answer', name: basename(f.path), sourceLabel: 'Codex 原文件：Report (draft).pdf（PDF）', pageCount: 2 });
  expect(preview.error).toBeUndefined(); expect(preview.pages.map(p => p.page)).toEqual([1, 2]);
  const id = token(preview.originalUrl);
  const first = await f.previews.read(id, 1); const second = await f.previews.read(id, 2);
  for (const [index, data] of [first, second].entries()) {
    expect(preview.pages[index].url).toBe(`/api/uw/pdf/${id}/page/${index + 1}`);
    expect(data?.mime).toBe('image/png');
    expect(data?.bytes.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    expect(data!.bytes.readUInt32BE(16)).toBeGreaterThan(0);
    expect(Math.max(data!.bytes.readUInt32BE(16), data!.bytes.readUInt32BE(20))).toBeLessThanOrEqual(1400);
  }
  expect(first?.bytes.equals(second!.bytes)).toBe(false);
  expect((await f.previews.read(id, 'original'))?.bytes).toEqual(original);
  expect(readFileSync(f.path)).toEqual(original); expect(f.detail).toEqual(detail);
  expect(JSON.stringify(preview)).not.toContain(f.root);
  expect(statSync(join(f.root, 'private-data', 'pdf-previews')).mode & 0o077).toBe(0);
}, 60_000);

integration.each(['docx', 'pptx', 'xlsx'] as const)('renders %s outputs as page previews while preserving the original and source identity', async kind => {
  const f = fixture(); const path = join(f.root, `说明书.${kind}`);
  const python = fixturePython;
  const script = kind === 'docx'
    ? 'from docx import Document\nimport sys\ndoc=Document()\ndoc.add_heading("Magic Space",0)\ndoc.add_paragraph("Readable document output")\ndoc.save(sys.argv[1])'
    : kind === 'pptx' ? 'from pptx import Presentation\nimport sys\nd=Presentation();s=d.slides.add_slide(d.slide_layouts[1]);s.shapes.title.text="Magic Space slide";s.placeholders[1].text="Office original remains intact.";d.save(sys.argv[1])'
      : 'from openpyxl import Workbook\nimport sys\nd=Workbook();d.active["A1"]="Magic Space spreadsheet";d.active["B2"]=42;d.save(sys.argv[1])';
  execFileSync(python, ['-c', script, path]);
  const original = readFileSync(path);
  f.detail.items[0].text = `:codex-file-citation{path="${path}" purpose="output"}`;
  const [preview] = await f.previews.project(f.detail);
  expect(preview.error).toBeUndefined();
  expect(preview).toMatchObject({ kind, name: `说明书.${kind}`, pageCount: 1 });
  expect(preview.sourceLabel).toContain(kind === 'docx' ? 'Word' : kind === 'pptx' ? 'PowerPoint' : 'Excel');
  const id = token(preview.originalUrl);
  expect((await f.previews.read(id, 1))?.mime).toBe('image/png');
  const mime = kind === 'docx' ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' : kind === 'pptx' ? 'application/vnd.openxmlformats-officedocument.presentationml.presentation' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  expect(await f.previews.read(id, 'original')).toMatchObject({ bytes: original, mime, name: `说明书.${kind}`, sourcePath: path });
  expect((await f.previews.project(f.detail))[0].originalUrl).toBe(preview.originalUrl);
  expect(JSON.stringify(preview)).not.toContain(f.root);
}, 100_000);
