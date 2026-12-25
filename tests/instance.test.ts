import { mkdtempSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { acquireInstanceLock } from '../src/server/instance.js';

describe('single owner of durable task state', () => {
  it('refuses a second owner and permits restart only after the first releases', () => {
    const directory = mkdtempSync(join(tmpdir(), 'butler-lock-'));
    try {
      const release = acquireInstanceLock(directory);
      expect(() => acquireInstanceLock(directory)).toThrow(/已在运行/);
      release(); const nextRelease = acquireInstanceLock(directory);
      release(); // An old owner cannot release a new owner's lock.
      expect(() => acquireInstanceLock(directory)).toThrow(/已在运行/);
      nextRelease();
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });
  it('recovers ownership after a process crash without deleting stale lock files', () => {
    const directory = mkdtempSync(join(tmpdir(), 'butler-lock-'));
    try {
      const child = spawnSync(process.execPath, ['--input-type=module','-e', `import { DatabaseSync } from 'node:sqlite';
        const db = new DatabaseSync(process.env.LOCK_PATH); db.exec('BEGIN EXCLUSIVE'); process.kill(process.pid, 'SIGKILL');`],
        {env:{...process.env,LOCK_PATH:join(directory,'instance.sqlite')}});
      expect(child.signal).toBe('SIGKILL');
      const release = acquireInstanceLock(directory);
      expect(() => acquireInstanceLock(directory)).toThrow(/已在运行/);
      release();
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });
});
