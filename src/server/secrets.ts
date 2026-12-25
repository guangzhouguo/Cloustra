import {privatePath} from '../shared/private-files.mjs';
import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);
function validatedKey(value: string): string | null {
  const key = value.trim();
  return key.length > 0 && key.length <= 8192 && !/[\s\u0000-\u001f\u007f]/.test(key) ? key : null;
}

/** Portable explicit sources take precedence; Mac keeps its existing Keychain. */
export async function readDeepSeekKey(): Promise<string | null> {
  const environmentKey = process.env.DEEPSEEK_API_KEY;
  if (environmentKey?.trim()) return validatedKey(environmentKey);
  const explicitPath = process.env.MAC_BUTLER_DEEPSEEK_KEY_FILE;
  const dataDir = process.env.MAC_BUTLER_DATA_DIR;
  const path = explicitPath || (dataDir ? join(dataDir, 'deepseek-api-key') : undefined);
  if (path) {
    // A broken explicit source must not silently select a different account.
    if (!isAbsolute(path)) return null;
    let file;
    try {
      file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > 8192 || !privatePath(path,stat)) return null;
      return validatedKey(await file.readFile('utf8'));
    } catch (error) {
      // Only an absent implicit file can fall through to the existing Keychain.
      // An unreadable or invalid credential must never select another account.
      if (explicitPath || (error as NodeJS.ErrnoException).code !== 'ENOENT') return null;
    }
    finally { await file?.close(); }
  }
  if (process.platform !== 'darwin') return null;
  try {
    const { stdout } = await execute('/usr/bin/security', ['find-generic-password', '-s', 'com.macbutler.deepseek', '-a', 'api-key', '-w'], { timeout: 10000, maxBuffer: 8192 });
    return validatedKey(stdout);
  } catch { return null; }
}
