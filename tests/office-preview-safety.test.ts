import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { convertOfficeToPdf, detectOfficeKind } from '../src/server/uw/office-preview.js';

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
async function office(entries: Record<string, string>, kind = 'docx') {
  const root = await mkdtemp(join(tmpdir(), 'office-safety-')); roots.push(root);
  const path = join(root, `sample.${kind}`);
  execFileSync('python3', ['-c', 'import json,sys,zipfile\nwith zipfile.ZipFile(sys.argv[1],"w",compression=zipfile.ZIP_DEFLATED) as z:\n for name,body in json.load(sys.stdin).items():z.writestr(name,body)', path], { input: JSON.stringify({ '[Content_Types].xml': '<Types/>', [kind === 'docx' ? 'word/document.xml' : kind === 'pptx' ? 'ppt/presentation.xml' : 'xl/workbook.xml']: '<Document/>', ...entries }) });
  return { root, path, bytes: await readFile(path) };
}

it.each(['https://example.invalid/image.png', 'file:///private/secret.png'])('rejects a linked resource %s before launching a renderer', async target => {
  const f = await office({ 'word/_rels/document.xml.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="${target}" TargetMode="&#69;xternal"/></Relationships>` });
  expect(() => detectOfficeKind(f.bytes, f.path)).toThrow(/外部|链接/);
});

it('allows ordinary external hyperlinks, which remain clickable text rather than loaded resources', async () => {
  const f = await office({ 'word/_rels/document.xml.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.invalid/" TargetMode="External"/></Relationships>' });
  expect(detectOfficeKind(f.bytes, f.path)).toBe('docx');
});

it.each(['WEBSERVICE("https://example.invalid")', '_xlfn.IMAGE("https://example.invalid/x.png")', 'RTD("server",,"name")', "'[remote.xlsx]Sheet1'!A1"] )('rejects external spreadsheet formula %s', async formula => {
  const f = await office({ 'xl/worksheets/sheet1.xml': `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1"><f>${formula.replaceAll('&', '&amp;').replaceAll('<', '&lt;')}</f></c></row></sheetData></worksheet>` }, 'xlsx');
  expect(() => detectOfficeKind(f.bytes, f.path)).toThrow(/外部|链接/);
});

it('rejects Word dynamic fields that read external content without a relationship', async () => {
  const f = await office({ 'word/document.xml': '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:instrText>INCLUDETEXT "file:///private/secret.txt"</w:instrText></w:r></w:p></w:body></w:document>' });
  expect(() => detectOfficeKind(f.bytes, f.path)).toThrow(/外部|链接/);
});

it('rejects entity declarations and oversized relationship content before rendering', async () => {
  for (const xml of ['<!DOCTYPE Relationships [<!ENTITY external "External">]><Relationships/>', `<Relationships>${' '.repeat(8 * 1024 * 1024)}</Relationships>`]) {
    const f = await office({ 'word/_rels/document.xml.rels': xml });
    expect(() => detectOfficeKind(f.bytes, f.path)).toThrow();
  }
});

it('also rejects entity declarations in PowerPoint content parts', async () => {
  const f = await office({ 'ppt/presentation.xml': '<!DOCTYPE Presentation [<!ENTITY external SYSTEM "file:///private/secret.txt">]><Presentation/>' }, 'pptx');
  expect(() => detectOfficeKind(f.bytes, f.path)).toThrow(/实体/);
});

it('terminates a stalled renderer and removes its private conversion files while preserving the source', async () => {
  const f = await office({}), original = f.bytes;
  const runner = join(f.root, 'slow-renderer'); await writeFile(runner, '#!/bin/sh\nsleep 3\n', { mode: 0o700 });
  const output = join(f.root, 'output'), started = Date.now();
  await expect(convertOfficeToPdf(f.path, output, 'docx', { soffice: runner, timeoutMs: 50 })).rejects.toThrow(/超时/);
  expect(Date.now() - started).toBeLessThan(2000);
  expect(await readdir(output)).toEqual([]); expect(await readFile(f.path)).toEqual(original);
});

it('aborts an active Office conversion and waits for its process group before removing files', async () => {
  const f = await office({}), output = join(f.root, 'output'), pidFile = join(f.root, 'pid');
  const runner = join(f.root, 'abort-renderer');
  await writeFile(runner, `#!/bin/sh\necho $$ > '${pidFile}'\nsleep 30\n`, { mode: 0o700 });
  const controller = new AbortController();
  const pending = convertOfficeToPdf(f.path, output, 'docx', { soffice: runner, signal: controller.signal });
  // Attach a rejection handler before cancellation to avoid unhandled rejection races.
  const result = pending.then(() => undefined, error => error);
  try {
    // Full-suite process scheduling may exceed Vitest's 1 s polling default.
    // Wait for actual startup; cancellation and cleanup assertions stay strict.
    await vi.waitFor(async () => expect(Number(await readFile(pidFile, 'utf8'))).toBeGreaterThan(0), { timeout: 5000 });
    const pid = Number(await readFile(pidFile, 'utf8'));
    controller.abort();
    expect(await result).toMatchObject({ message: expect.stringMatching(/已停止/) });
    expect(() => process.kill(pid, 0)).toThrow();
    expect(await readdir(output)).toEqual([]);
    expect(await readFile(f.path)).toEqual(f.bytes);
  } finally { controller.abort(); await result; }
},15000);
