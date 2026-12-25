import { afterEach, describe, expect, it, vi } from 'vitest';
import { chmod, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readDeepSeekKey } from '../src/server/secrets.js';

// Never touch the developer's live Keychain, including during a failing RED run.
vi.mock('node:child_process', () => ({ execFile: Object.assign(() => undefined, {
  [Symbol.for('nodejs.util.promisify.custom')]: async () => ({ stdout: 'keychain-fixture', stderr: '' }),
}) }));

const dirs: string[] = [];
afterEach(async () => { vi.unstubAllEnvs(); for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }); });
async function keyFile(mode = 0o600) {
  const dir = await mkdtemp(join(tmpdir(), 'butler-secrets-')); dirs.push(dir);
  const path = join(dir, 'deepseek.key'); await writeFile(path, 'local-fixture-key\n', { mode });
  vi.stubEnv('DEEPSEEK_API_KEY', ''); vi.stubEnv('MAC_BUTLER_DEEPSEEK_KEY_FILE', path);
  return path;
}
describe('portable owner credentials', () => {
  it('loads the current runtime private credential after a restart without a key-file override', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'butler-runtime-secret-')); dirs.push(dir);
    await writeFile(join(dir, 'deepseek-api-key'), 'runtime-fixture-key', { mode: 0o600 });
    vi.stubEnv('DEEPSEEK_API_KEY', ''); vi.stubEnv('MAC_BUTLER_DEEPSEEK_KEY_FILE', '');
    vi.stubEnv('MAC_BUTLER_DATA_DIR', dir);
    expect(await readDeepSeekKey()).toBe('runtime-fixture-key');
  });
  it('does not replace an invalid saved runtime credential with a different Keychain account', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'butler-runtime-secret-')); dirs.push(dir);
    await writeFile(join(dir, 'deepseek-api-key'), 'private-fixture-key', { mode: 0o644 });
    vi.stubEnv('DEEPSEEK_API_KEY', ''); vi.stubEnv('MAC_BUTLER_DEEPSEEK_KEY_FILE', '');
    vi.stubEnv('MAC_BUTLER_DATA_DIR', dir);
    expect(await readDeepSeekKey()).toBeNull();
  });
  it('keeps an explicit missing key file authoritative over the saved runtime credential', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'butler-runtime-secret-')); dirs.push(dir);
    await writeFile(join(dir, 'deepseek-api-key'), 'runtime-fixture-key', { mode: 0o600 });
    vi.stubEnv('DEEPSEEK_API_KEY', ''); vi.stubEnv('MAC_BUTLER_DEEPSEEK_KEY_FILE', join(dir, 'missing'));
    vi.stubEnv('MAC_BUTLER_DATA_DIR', dir);
    expect(await readDeepSeekKey()).toBeNull();
  });
  it('uses an explicitly configured environment key before a file', async () => {
    await keyFile(); vi.stubEnv('DEEPSEEK_API_KEY', '  env-fixture-key  ');
    expect(await readDeepSeekKey()).toBe('env-fixture-key');
  });
  it('reads an owner-only key file without depending on Mac Keychain', async () => {
    await keyFile(); expect(await readDeepSeekKey()).toBe('local-fixture-key');
  });
  it.each(['readable', 'symlink', 'oversize', 'relative', 'missing', 'multiline'])('rejects %s explicitly configured secrets without falling back to another account', async kind => {
    const path = await keyFile();
    if (kind === 'readable') await chmod(path, 0o644);
    if (kind === 'symlink') { const real = path + '.real'; await writeFile(real, 'other-key', { mode: 0o600 }); await rm(path); await symlink(real, path); }
    if (kind === 'oversize') await writeFile(path, 'x'.repeat(8193));
    if (kind === 'relative') vi.stubEnv('MAC_BUTLER_DEEPSEEK_KEY_FILE', 'relative.key');
    if (kind === 'missing') await rm(path);
    if (kind === 'multiline') await writeFile(path, 'key\nsecond-line');
    expect(await readDeepSeekKey()).toBeNull();
  });
});
