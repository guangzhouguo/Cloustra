import { performance } from 'node:perf_hooks';
import { afterEach, expect, it, vi } from 'vitest';
import { runPdfCommand } from '../src/server/uw/pdf-renderer.js';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });
function diagnosticRun(script: string, budget = 1000, executable = process.execPath) {
  vi.stubEnv('BUTLER_DEBUG_PDF', '1');
  const logs = vi.spyOn(console, 'error').mockImplementation(() => {});
  const controller = new AbortController();
  const result = runPdfCommand('pdfinfo', ['-e', script], {
    deadline: performance.now() + budget, timeoutMs: budget, executable, signal: controller.signal,
  });
  const events = () => logs.mock.calls.map(call => JSON.parse(String(call[1])));
  return { result, controller, events };
}

it('records the process, remaining budget and elapsed stage time without exposing arguments', async () => {
  const f = diagnosticRun('process.stdout.write("private-source.pdf")');
  expect(await f.result).toBe('private-source.pdf');
  expect(f.events().map(event => event.phase)).toEqual(['start', 'end']);
  expect(f.events()[1]).toMatchObject({ command: 'pdfinfo', code: null, killed: false, aborted: false });
  expect(f.events()[1].elapsedMs).toBeGreaterThanOrEqual(0);
  expect(f.events()[0].remainingMs).toBeGreaterThan(0);
  expect(JSON.stringify(f.events())).not.toContain('private-source');
});

it('kills a timed-out process and waits for its exit before rejecting', async () => {
  const f = diagnosticRun('setInterval(() => {}, 1000)', 100);
  await expect(f.result).rejects.toThrow(/超过/);
  const pid = f.events()[0].pid;
  expect(pid).toBeGreaterThan(0);
  expect(() => process.kill(pid, 0)).toThrow();
  expect(f.events()[1]).toMatchObject({ killed: true, signal: 'SIGKILL', aborted: false });
});

it('cancels a running process without waiting for the full render budget', async () => {
  const f = diagnosticRun('setInterval(() => {}, 1000)', 30_000);
  f.controller.abort();
  await expect(f.result).rejects.toThrow(/已停止/);
  expect(() => process.kill(f.events()[0].pid, 0)).toThrow();
  expect(f.events()[1]).toMatchObject({ killed: true, aborted: true });
});

it('distinguishes missing tools and refuses to start after cancellation or deadline expiry', async () => {
  const f = diagnosticRun('', 1000, '/missing-butler-tool/pdfinfo');
  await expect(f.result).rejects.toThrow(/未安装/);
  const controller = new AbortController(); controller.abort();
  await expect(runPdfCommand('pdfinfo', [], { deadline: performance.now() + 1000, timeoutMs: 1000, signal: controller.signal })).rejects.toThrow(/已停止/);
  await expect(runPdfCommand('pdfinfo', [], { deadline: 0, timeoutMs: 1000, signal: new AbortController().signal })).rejects.toThrow(/超过/);
});
