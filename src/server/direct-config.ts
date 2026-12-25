import {privatePath} from '../shared/private-files.mjs';
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { directConfigSchema, type DirectConfig } from '../shared/direct-protocol.js';
export type { DirectConfig } from '../shared/direct-protocol.js';
export type DirectConfigReason = 'not-configured' | 'invalid-config' | 'disabled';
export interface DirectConfigStatus { config: DirectConfig | null; reason?: DirectConfigReason }
/** Read once at startup; failures never include file paths, contents or parser diagnostics. */
export function readDirectConfigStatus(dataDir: string): DirectConfigStatus {
  let fd: number | undefined;
  try {
    const dir = resolve(dataDir), directory = lstatSync(dir);
    if (!directory.isDirectory() || directory.isSymbolicLink() || !privatePath(dir,directory) || process.platform!=='win32'&&(directory.mode&0o7777)!==0o700) throw new Error();
    fd = openSync(join(dir, 'direct-connection.json'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const file = fstatSync(fd);
    if (!file.isFile() || file.nlink !== 1 || !privatePath(join(dir,'direct-connection.json'),file) || process.platform!=='win32'&&(file.mode&0o7777)!==0o600 || file.size > 4096) throw new Error();
    const config = directConfigSchema.parse(JSON.parse(readFileSync(fd, 'utf8')));
    return { config, ...(!config.enabled ? { reason: 'disabled' as const } : {}) };
  } catch (error) { return { config: null, reason: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'not-configured' : 'invalid-config' }; }
  finally { if (fd !== undefined) closeSync(fd); }
}
export function readDirectConfig(dataDir: string): DirectConfig | null { return readDirectConfigStatus(dataDir).config; }
