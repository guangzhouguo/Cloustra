import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { MobileNetwork, tailscaleExecutable, type MobileNetworkConfig, type MobileNetworkRun } from '../src/server/mobile-network.js';

vi.mock('node:fs',async original=>({...await original<typeof import('node:fs')>(),existsSync:()=>true}));
vi.mock('node:child_process', () => ({ spawn: vi.fn() }));

const host = 'butler.example-tail.ts.net:8443';
const identity = {
  BackendState: 'Running',
  Self: { DNSName: 'butler.example-tail.ts.net.', UserID: 123 },
  User: { '123': { LoginName: 'owner@example.com' } },
  Peer: { private: { HostName: 'must-not-leak' } },
};
const serving = {
  TCP: { '8443': { HTTPS: true } },
  Web: { [host]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:4317' } } } },
};
function fixture(replies: Array<unknown | Error>, initial: MobileNetworkConfig | null = null) {
  let config = initial;
  const configured: Array<MobileNetworkConfig | null> = [];
  const commands: string[][] = [];
  const run: MobileNetworkRun = async (args) => {
    commands.push([...args]);
    if (!replies.length) throw new Error('Unexpected command');
    const reply = replies.shift();
    if (reply instanceof Error) throw reply;
    if (reply && typeof reply === 'object' && 'exitCode' in reply) return reply as Awaited<ReturnType<MobileNetworkRun>>;
    return { exitCode: 0, stdout: JSON.stringify(reply) };
  };
  const access = {
    remoteConfig: () => config,
    configure(value: MobileNetworkConfig | null) { config = value; configured.push(value); },
  };
  return { network: new MobileNetwork({ access, port: 4317, run }), commands, configured, config: () => config };
}

describe('mobile Tailscale connection', () => {
  it('reports sign-in requirement without trying Serve or exposing a login URL', async () => {
    const f = fixture([{ BackendState: 'NeedsLogin', AuthURL: 'https://login.tailscale.com/a/private-token' }]);
    const result = await f.network.enable();
    expect(result.state).toBe('login-required');
    expect(JSON.stringify(result)).not.toContain('private-token');
    expect(f.commands).toEqual([['status', '--json']]);
    expect(f.config()).toBeNull();
  });

  it('can enable a running network while keeping unrelated Serve ports unchanged', async () => {
    const other = { TCP: { '443': { HTTPS: true } }, Web: { 'other.example-tail.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:8080' } } } } };
    const f = fixture([identity, other, { exitCode: 0, stdout: '' }, serving, identity]);
    expect((await f.network.enable()).state).toBe('ready');
    expect(f.config()).toEqual({ host, ownerLogin: 'owner@example.com' });
    expect(f.commands).toEqual([
      ['status', '--json'], ['serve', 'status', '--json'],
      ['serve', '--bg', '--https=8443', 'http://127.0.0.1:4317'],
      ['serve', 'status', '--json'], ['status', '--json'],
    ]);
  });

  it('reports readiness before setup without creating a remote configuration', async () => {
    const f = fixture([identity]);
    expect((await f.network.status()).state).toBe('ready');
    expect(f.config()).toBeNull();
    expect(f.configured).toEqual([]);
  });

  it.each([
    { TCP: { '8443': { TCPForward: '127.0.0.1:8080' } } },
    { ...serving, Web: { [host]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:9999' } } } } },
    { ...serving, Web: { [host]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:4317' }, '/existing': { Text: 'keep me' } } } } },
    { ...serving, AllowFunnel: { [host]: true } },
    { Foreground: { existing: { ...serving, AllowFunnel: { [host]: true } } } },
    { Foreground: { existing: serving } },
  ])('refuses an occupied or publicly exposed 8443 mapping', async (config) => {
    const f = fixture([identity, config]);
    expect((await f.network.enable()).state).toBe('conflict');
    expect(f.commands).toHaveLength(2);
    expect(f.configured).toEqual([]);
  });

  it('does not reconfigure an already correct private background mapping', async () => {
    const f = fixture([identity, { ...serving, AllowFunnel: { [host]: false } }, identity]);
    expect((await f.network.enable()).state).toBe('ready');
    expect(f.commands).toEqual([['status', '--json'], ['serve', 'status', '--json'], ['status', '--json']]);
    expect(f.config()).toEqual({ host, ownerLogin: 'owner@example.com' });
  });

  it('revokes the previous remote setup after a network identity change', async () => {
    const f = fixture([identity], { host, ownerLogin: 'old-owner@example.com' });
    expect((await f.network.status()).state).toBe('ready');
    expect(f.config()).toBeNull();
    expect(f.configured).toEqual([null]);
  });

  it('revokes a saved connection if the confirmed Serve mapping disappears', async () => {
    const f = fixture([identity, {}], { host, ownerLogin: 'owner@example.com' });
    expect((await f.network.status()).state).toBe('ready');
    expect(f.config()).toBeNull();
  });

  it('reports a confirmed existing mobile connection without rewriting its access configuration', async () => {
    const f = fixture([identity, serving], { host, ownerLogin: 'owner@example.com' });
    expect((await f.network.status()).state).toBe('ready');
    expect(f.config()).toEqual({ host, ownerLogin: 'owner@example.com' });
    expect(f.configured).toEqual([]);
  });

  it('does not authorize a different identity that appears while enabling Serve', async () => {
    const changed = { ...identity, User: { '123': { LoginName: 'other@example.com' } } };
    const f = fixture([identity, {}, { exitCode: 0, stdout: '' }, serving, changed]);
    expect((await f.network.enable()).state).toBe('error');
    expect(f.configured).toEqual([]);
  });

  it.each([
    { exitCode: 1, stdout: '', stderr: 'https://login.tailscale.com/a/private-token Enable HTTPS certificates to use Serve' },
    { exitCode: 1, stdout: '', stderr: 'generic error private-token' },
    new Error('secret error private-token'),
  ])('does not configure access when starting Serve fails or times out', async (failure) => {
    const f = fixture([identity, {}, failure]);
    const result = await f.network.enable();
    expect(['https-required', 'error']).toContain(result.state);
    expect(JSON.stringify(result)).not.toContain('private-token');
    expect(f.configured).toEqual([]);
  });

  it('requires a verified private read-back before authorizing the mobile app', async () => {
    const f = fixture([identity, {}, { exitCode: 0, stdout: '' }, { ...serving, AllowFunnel: { [host]: true } }]);
    expect((await f.network.enable()).state).toBe('conflict');
    expect(f.configured).toEqual([]);
  });

  it.each([
    { ...identity, Self: { ...identity.Self, DNSName: 'evil.test/path' } },
    { ...identity, User: {} },
    { ...identity, User: { '123': { LoginName: 'owner@example.com\nspoofed' } } },
  ])('rejects unusable host or owner data without creating a connection', async (status) => {
    const f = fixture([status]);
    expect((await f.network.enable()).state).toBe('error');
    expect(f.configured).toEqual([]);
  });

  it.each([undefined, '0'])('reads status in CLI mode without terminal environment (inherited mode: %s)', async (inheritedMode) => {
    vi.stubEnv('TERM', undefined);
    vi.stubEnv('SHLVL', undefined);
    vi.stubEnv('TAILSCALE_BE_CLI', inheritedMode);
    vi.mocked(spawn).mockImplementation((_file, _args, options) => {
      const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
      queueMicrotask(() => {
        // The macOS executable otherwise chooses its GUI despite receiving CLI arguments.
        child.stdout.end(options?.env?.TAILSCALE_BE_CLI === (process.platform==='darwin'?'1':undefined)
          ? JSON.stringify(identity)
          : 'The Tailscale GUI failed to start: Tailscale.CLIError error 3.');
        child.emit('close', 0);
      });
      return child as unknown as ChildProcess;
    });
    try {
      const network = new MobileNetwork({ port: 4317, access: { remoteConfig: () => null, configure: () => {} } });
      expect((await network.status()).state).toBe('ready');
    } finally { vi.unstubAllEnvs(); }
  });

  it('stops a waiting CLI as soon as HTTPS consent is required, without disclosing its URL', async () => {
    let stopped = false;
    const commands: string[][] = [];
    vi.mocked(spawn).mockImplementation((_file, args, options) => {
      const command = [...args as string[]];
      commands.push(command);
      expect(_file).toBe(tailscaleExecutable());
      expect(options).toMatchObject({ shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
      const child = Object.assign(new EventEmitter(), {
        stdout: new PassThrough(), stderr: new PassThrough(),
        kill: () => { stopped = true; queueMicrotask(() => child.emit('close', null)); return true; },
      });
      queueMicrotask(() => {
        if (command[0] === 'status') { child.stdout.end(JSON.stringify(identity)); child.emit('close', 0); }
        else if (command[1] === 'status') { child.stdout.end('{}'); child.emit('close', 0); }
        else {
          child.stderr.write('Serve is not ena');
          child.stderr.write('bled on your tailnet.\nTo enable, visit:\nhttps://login.tailscale.com/a/private-token\n');
        }
      });
      return child as unknown as ChildProcess;
    });
    const configured: unknown[] = [];
    const network = new MobileNetwork({ port: 4317, access: { remoteConfig: () => null, configure: (value) => { configured.push(value); } } });
    const result = await network.enable();
    expect(result.state).toBe('https-required');
    expect(stopped).toBe(true);
    expect(JSON.stringify(result)).not.toContain('private-token');
    expect(commands).toHaveLength(3);
    expect(configured).toEqual([]);
  }, 1000);
});
