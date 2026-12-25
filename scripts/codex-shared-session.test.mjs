import { describe, expect, it } from 'vitest';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import * as activation from './codex-shared-session.mjs';
import { activationBlockers, observedOverrides, safeChildEnvironment, validatePlan } from './codex-shared-session.mjs';

describe('shared Codex activation guards', () => {
  it('cleans up only the exact freshly spawned listener after pre-desktop setup failure', async () => {
    const execute = promisify(execFile);
    const child = spawn(process.execPath, ['-e', "process.stdout.write('ready'); setInterval(() => {}, 1000)"], { env: safeChildEnvironment(), stdio: ['ignore', 'pipe', 'pipe'] });
    try {
      await once(child.stdout, 'data');
      const record = {
        pid: child.pid,
        startTime: (await execute('/bin/ps', ['-p', String(child.pid), '-o', 'lstart='])).stdout.trim().replace(/\s+/g, ' '),
        executable: (await execute('/bin/ps', ['-p', String(child.pid), '-o', 'comm='])).stdout.trim(),
      };
      expect(await activation.cleanupUnattachedServer({ ...record, startTime: 'a different process' })).toBe(false);
      expect(child.exitCode).toBeNull();
      const exited = once(child, 'exit');
      expect(await activation.cleanupUnattachedServer(record)).toBe(true);
      await exited;
      expect(child.signalCode).toBe('SIGTERM');
    } finally {
      if (child.exitCode === null && child.signalCode === null) { const exited = once(child, 'exit'); child.kill('SIGKILL'); await exited; }
    }
  });
  it('excludes simultaneous lifecycle operations and releases the lock after a process crash', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'butler-codex-lock-'));
    const moduleUrl = new URL('./codex-shared-session.mjs', import.meta.url).href;
    const program = `import { acquireActivationLock } from ${JSON.stringify(moduleUrl)}; acquireActivationLock(${JSON.stringify(directory)}); process.stdout.write('locked'); setInterval(() => {}, 1000);`;
    let child;
    let release;
    try {
      expect(typeof activation.acquireActivationLock).toBe('function');
      child = spawn(process.execPath, ['--input-type=module', '-e', program], { env: safeChildEnvironment(), stdio: ['ignore', 'pipe', 'pipe'] });
      const output = await once(child.stdout, 'data');
      expect(output[0].toString()).toBe('locked');
      expect(() => activation.acquireActivationLock(directory)).toThrow();
      const exited = once(child, 'exit');
      child.kill('SIGKILL'); await exited;
      release = activation.acquireActivationLock(directory);
      expect(typeof release).toBe('function');
    } finally {
      release?.();
      if (child?.exitCode === null && child.signalCode === null) { const exited = once(child, 'exit'); child.kill('SIGKILL'); await exited; }
      await rm(directory, { recursive: true, force: true });
    }
  });
  it('recognizes the desktop and private app-server before any process can start', () => {
    expect(activationBlockers([
      { pid: 10, executable: '/Applications/ChatGPT.app/Contents/MacOS/ChatGPT', command: 'desktop' },
      { pid: 11, executable: '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex', command: 'codex -c features.code_mode_host=true app-server --analytics-default-enabled' },
      { pid: 12, executable: '/usr/bin/node', command: 'node Mac Butler' },
    ])).toEqual([10, 11]);
    expect(activationBlockers([{ pid: 12, executable: '/usr/bin/node', command: 'node Mac Butler' }])).toEqual([]);
  });

  it('copies only observed boolean startup options, never auth values or invented defaults', () => {
    const command = 'codex -c features.code_mode_host=true app-server --analytics-default-enabled -c plugins.codex-app-tools@openai-bundled.mcp_servers.codex_app.enabled=true -c plugins.code-review@openai-bundled.mcp_servers.code-review.enabled=false -c secret_key=must-not-copy';
    expect(observedOverrides(command)).toEqual([
      'features.code_mode_host=true',
      'plugins.codex-app-tools@openai-bundled.mcp_servers.codex_app.enabled=true',
      'plugins.code-review@openai-bundled.mcp_servers.code-review.enabled=false',
    ]);
    expect(() => observedOverrides('codex app-server -c secret_key=must-not-copy')).toThrow();
  });

  it('does not propagate tool-runner credentials or preexisting runtime overrides to child processes', () => {
    expect(safeChildEnvironment({ HOME: '/Users/example', PATH: '/usr/bin', LANG: 'en_US.UTF-8', CODEX_APP_SERVER_WS_URL: 'ws://bad', OPENAI_API_KEY: 'private', CODEX_TASK_WORKSPACE_SIGNING_KEY: 'private' })).toEqual({ HOME: '/Users/example', PATH: '/usr/bin', LANG: 'en_US.UTF-8' });
  });

  it('rejects remote and modified launch plans before activation', () => {
    const plan = {
      version: 1, endpoint: 'ws://127.0.0.1:4320', codexHome: '/Users/example/.codex',
      codexVersion: 'codex-cli 0.162.0-alpha.2',
      overrides: ['features.code_mode_host=true', 'plugins.codex-app-tools@openai-bundled.mcp_servers.codex_app.enabled=true', 'plugins.code-review@openai-bundled.mcp_servers.code-review.enabled=true'],
    };
    expect(validatePlan(plan, '/Users/example/.codex')).toEqual(plan);
    expect(() => validatePlan({ ...plan, endpoint: 'ws://0.0.0.0:4320' }, '/Users/example/.codex')).toThrow();
    expect(() => validatePlan({ ...plan, overrides: [...plan.overrides, 'approval_policy=never'] }, '/Users/example/.codex')).toThrow();
  });
});
