import { fixturePython } from './python.js';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, vi } from 'vitest';
import { UwPdfPreviews } from '../../src/server/uw/pdf-previews.js';
import type { PdfRenderer } from '../../src/server/uw/pdf-renderer.js';
import type { SessionDetail } from '../../src/shared/types.js';

const roots: string[] = [];
const instances: UwPdfPreviews[] = [];
afterEach(async () => { await Promise.all(instances.splice(0).map(instance => instance.close())); vi.restoreAllMocks(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

export function fixture(pages = 2, renderer?: PdfRenderer) {
  const root = mkdtempSync(join(tmpdir(), 'butler-pdf-')); roots.push(root);
  const path = join(root, 'Report (draft).pdf');
  if (renderer) writeFileSync(path, '%PDF-1.7\nunit-test snapshot\n');
  else execFileSync(fixturePython, ['-c', `from reportlab.pdfgen import canvas
import sys
c = canvas.Canvas(sys.argv[1], pagesize=(600, 800))
for i in range(int(sys.argv[2])):
 c.setFont('Helvetica', 28)
 c.drawString(50, 730, 'PDF preview - page ' + str(i + 1))
 c.setFillColorRGB(0.15 * i, 0.5, 0.7)
 c.rect(50, 100, 500, 500, fill=1)
 c.showPage()
c.save()
`, path, String(pages)]);
  const detail: SessionDetail = {
    session: { id: 'thread', provider: 'codex', title: 'PDF fixture', cwd: root, model: null, updatedAt: '', archived: false,
      state: 'completed', stateSource: 'persisted', capabilities: { read: true, send: false, interrupt: false, reason: 'fixture' } },
    items: [{ id: 'answer', turnId: 'turn', kind: 'agentMessage', role: 'assistant', text: `[报告](<${path}>)`, timestamp: null }],
    totalItems: 1, coverage: 'complete', coverageNote: 'fixture', observedAt: '',
    usage: { contextWindow: null, contextUsed: null, lastInputTokens: null, lastOutputTokens: null, cumulativeTokens: null, observedAt: null, source: 'fixture', note: 'fixture' },
  };
  const previews = new UwPdfPreviews({ dataDir: join(root, 'private-data'), renderer }); instances.push(previews);
  return { root, path, detail, previews };
}
export function token(url: string | undefined) {
  expect(url).toMatch(/^\/api\/uw\/pdf\/[A-Za-z0-9_-]{43}\/original$/);
  return url!.split('/')[4];
}
