import { chmodSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/** OS-backed SQLite locks release on process death, without stale-file deletion races. */
export function acquireInstanceLock(directory: string): () => void {
  const filename = join(directory, 'instance.sqlite');
  const lock = new DatabaseSync(filename);
  try {
    chmodSync(filename, 0o600);
    lock.exec('PRAGMA busy_timeout = 0; BEGIN EXCLUSIVE');
  } catch (error) {
    lock.close();
    if (error instanceof Error && /locked|busy/i.test(error.message)) throw new Error('云舱已在运行，请打开现有窗口。');
    throw error;
  }
  let released = false;
  return () => {
    if (released) return; released = true;
    lock.close();
  };
}
