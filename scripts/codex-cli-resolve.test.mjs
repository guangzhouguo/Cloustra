import {realpathSync} from 'node:fs';
import {afterEach, describe, expect, it} from 'vitest';
import {chmod, mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {codexCliEnv, defaultCodexExecutable, resolveCodexExecutable} from './codex-desktop-relay.mjs';

const cleanups = [];
afterEach(async () => { for (const fn of cleanups.splice(0).reverse()) await fn(); });

async function fakeExecutable(name = 'codex') {
  const dir = await mkdtemp(join(tmpdir(), 'butler-codex-resolve-'));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, name);
  await writeFile(path, '#!/bin/sh\nexit 0\n');
  await chmod(path, 0o755);
  return { dir, path };
}

describe('codex executable resolution', () => {
  it('honours the explicit override so an independent CLI can replace the bundled kernel', async () => {
    const cli = await fakeExecutable();
    const resolved = resolveCodexExecutable({ dataDir: cli.dir, env: { [codexCliEnv]: cli.path }, fallback: null });
    expect(resolved).toBe(realpathSync(cli.path));
  });

  it('ignores an override that does not exist instead of spawning a missing path', async () => {
    const { dir } = await fakeExecutable();
    const resolved = resolveCodexExecutable({ dataDir: dir, env: { [codexCliEnv]: join(dir, 'absent') }, fallback: null });
    expect(resolved).toBeNull();
  });

  it('never uses the launcher installed under the data directory as a kernel', async () => {
    const launcher = await fakeExecutable();
    const dataDir = join(launcher.dir, 'data');
    const nested = join(dataDir, 'codex-launch');
    await mkdir(nested, { recursive: true });
    await writeFile(join(nested, 'codex'), '#!/bin/sh\nexit 0\n');
    await chmod(join(nested, 'codex'), 0o755);
    expect(resolveCodexExecutable({ dataDir, env: {}, fallback: null })).toBeNull();
    expect(resolveCodexExecutable({ dataDir, env: {MAC_BUTLER_CODEX_CLI:join(nested,'codex')}, fallback: null })).toBeNull();
  });

  it('never returns the relay itself, so the launcher cannot re-enter its own process', () => {
    const self = fileURLToPath(new URL('./codex-desktop-relay.mjs', import.meta.url));
    // The installed launcher records its own path in CODEX_CLI_PATH; spawning that
    // back would recurse forever, so it must be rejected even though it exists.
    expect(resolveCodexExecutable({ env: { [codexCliEnv]: self }, fallback: null })).toBeNull();
    expect(resolveCodexExecutable({ env: { [codexCliEnv]: self }, fallback: self })).toBeNull();
  });

  it('rejects a copied sidecar launcher instead of recursively treating it as the native kernel', async () => {
    const {path}=await fakeExecutable('copied-launcher');
    await writeFile(path,"#!/bin/sh\nnode '/private/runtime/codex-desktop-sidecar.mjs' prepare /private/state \"$$\" \"$@\"\n");
    expect(resolveCodexExecutable({env:{[codexCliEnv]:path},fallback:null})).toBeNull();
  });

  it('accepts an injected executable without touching the filesystem', () => {
    expect(resolveCodexExecutable({ env: {}, fallback: null, executable: '/injected/codex' })).toBe('/injected/codex');
  });

  it('keeps the legacy bundled location as the documented default', () => {
    expect(defaultCodexExecutable).toBe('/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex');
  });
});
