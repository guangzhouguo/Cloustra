import { spawn } from 'node:child_process';
import {existsSync} from 'node:fs';
import {win32} from 'node:path';

export interface MobileNetworkConfig { host: string; ownerLogin: string }
export type MobileNetworkRun = (args: readonly string[]) => Promise<{ stdout: string; stderr?: string; exitCode: number }>;
export type MobileNetworkState = 'ready' | 'not-installed' | 'not-running' | 'login-required' | 'https-required' | 'conflict' | 'error';
export interface MobileNetworkStatus { state: MobileNetworkState; message: string }
interface Access {
  remoteConfig(): MobileNetworkConfig | null;
  configure(value: MobileNetworkConfig | null): unknown;
}
type ObjectValue = Record<string, unknown>;
export function tailscaleExecutable(platform=process.platform,env=process.env,exists=existsSync) {
  if(platform==='win32'){
    const base=env.ProgramW6432||env.ProgramFiles||'C:\\Program Files';
    return /^[A-Za-z]:[\\/]/.test(base)?win32.join(base,'Tailscale','tailscale.exe'):undefined;
  }
  const choices=platform==='linux'?['/usr/bin/tailscale','/usr/sbin/tailscale','/usr/local/bin/tailscale']:
    platform==='darwin'?['/Applications/Tailscale.app/Contents/MacOS/Tailscale','/opt/homebrew/bin/tailscale','/usr/local/bin/tailscale']:[];
  return choices.find(path=>exists(path));
}
const remotePort = '8443';
const messages: Record<Exclude<MobileNetworkState, 'ready'>, string> = {
  'not-installed': '请先在当前主机安装 Tailscale。',
  'not-running': '请打开 Tailscale 并连接网络，再启用手机连接。',
  'login-required': '请在 Tailscale 中登录与手机相同的账户并连接。',
  'https-required': '请在 Tailscale 官方控制台允许此网络使用 HTTPS，然后重试。',
  conflict: '手机连接端口已用于其他服务或公网分享；现有设置未被覆盖。',
  error: '暂时无法确认手机连接，请检查 Tailscale 后重试。',
};
class NetworkError extends Error {
  constructor(readonly state: Exclude<MobileNetworkState, 'ready'>) { super(state); }
}
function record(value: unknown): ObjectValue | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as ObjectValue : null;
}
function result(state: Exclude<MobileNetworkState, 'ready'>): MobileNetworkStatus {
  return { state, message: messages[state] };
}
function safeFailure(error: unknown): MobileNetworkStatus {
  if (error instanceof NetworkError) return result(error.state);
  if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return result('not-installed');
  return result('error');
}
function requiresHttps(text: string): boolean {
  return /serve is not enabled|enable.{0,30}https|https.{0,30}(?:not enabled|enable|disabled)/i.test(text);
}

// No shell, terminal input, arbitrary executable, or raw command output reaches the UI.
const runCli: MobileNetworkRun = (args) => new Promise((resolve, reject) => {
  // The macOS app executable otherwise selects GUI mode when no terminal variables exist.
  const cli=tailscaleExecutable();
  if(!cli)return reject(new NetworkError('not-installed'));
  const env: NodeJS.ProcessEnv = process.platform==='darwin'?{TAILSCALE_BE_CLI:'1'}:{};
  for (const key of ['HOME', 'PATH', 'TMPDIR', 'USER', 'LOGNAME', 'SHELL', 'LANG', '__CF_USER_TEXT_ENCODING','SystemRoot','WINDIR','USERPROFILE','LOCALAPPDATA','TEMP','TMP']) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  const child = spawn(cli, [...args], { shell: false, windowsHide:true, stdio: ['ignore', 'pipe', 'pipe'], env });
  const stdout: Buffer[] = [], stderr: Buffer[] = [];
  let size = 0;
  let done = false;
  const finish = (error?: unknown, code = 1) => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    if (error) reject(error);
    else resolve({ exitCode: code, stdout: Buffer.concat(stdout).toString('utf8'), stderr: Buffer.concat(stderr).toString('utf8') });
  };
  const timer = setTimeout(() => {
    child.kill('SIGKILL');
    finish(new NetworkError('not-running'));
  }, 15_000);
  const collect = (chunks: Buffer[], chunk: Buffer) => {
    if (done) return;
    size += chunk.length;
    if (size > 2 * 1024 * 1024) {
      child.kill('SIGKILL');
      finish(new NetworkError('error'));
    } else {
      chunks.push(chunk);
      if (args[0] === 'serve' && args[1] === '--bg'
        && requiresHttps(`${Buffer.concat(stdout).toString('utf8')}\n${Buffer.concat(stderr).toString('utf8')}`)) {
        child.kill('SIGKILL');
        finish(new NetworkError('https-required'));
      }
    }
  };
  child.stdout.on('data', (chunk: Buffer) => collect(stdout, chunk));
  child.stderr.on('data', (chunk: Buffer) => collect(stderr, chunk));
  child.once('error', (error) => finish(error));
  child.once('close', (code) => finish(undefined, code ?? 1));
});

function objectJson(text: string): ObjectValue {
  const value = record(JSON.parse(text));
  if (!value) throw new NetworkError('error');
  return value;
}
function identity(raw: ObjectValue): MobileNetworkConfig {
  if (raw.BackendState === 'NeedsLogin' || raw.BackendState === 'NeedsMachineAuth') throw new NetworkError('login-required');
  if (raw.BackendState !== 'Running') throw new NetworkError('not-running');
  const self = record(raw.Self);
  const users = record(raw.User);
  const id = self?.UserID;
  const owner = typeof id === 'number' || typeof id === 'string' ? record(users?.[String(id)]) : null;
  const ownerLogin = owner?.LoginName;
  const dnsName = typeof self?.DNSName === 'string' ? self.DNSName.replace(/\.$/, '').toLowerCase() : '';
  if (dnsName.length > 253 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){2,}ts\.net$/.test(dnsName)
    || typeof ownerLogin !== 'string' || !ownerLogin || ownerLogin.length > 254 || /[\s\x00-\x1f\x7f]/.test(ownerLogin)) {
    throw new NetworkError('error');
  }
  return { host: `${dnsName}:${remotePort}`, ownerLogin };
}
function sameConfig(a: MobileNetworkConfig, b: MobileNetworkConfig): boolean {
  return a.host === b.host && a.ownerLogin === b.ownerLogin;
}

/** Inspect only our listener; never reset or replace other Serve ports or services. */
function mapping(config: ObjectValue, host: string, proxy: string, foreground = false): 'absent' | 'ours' | 'conflict' {
  const optionalMap = (name: string): ObjectValue => {
    if (config[name] === undefined || config[name] === null) return {};
    const value = record(config[name]);
    if (!value) throw new NetworkError('error');
    return value;
  };
  const funnel = optionalMap('AllowFunnel');
  if (Object.entries(funnel).some(([key, enabled]) => key.endsWith(`:${remotePort}`) && enabled !== false)) return 'conflict';
  const tcp = optionalMap('TCP');
  const web = optionalMap('Web');
  const entries = Object.entries(web).filter(([key]) => key.endsWith(`:${remotePort}`));
  const hasTcp = Object.hasOwn(tcp, remotePort);
  if (foreground && (hasTcp || entries.length)) return 'conflict';
  const foregrounds = optionalMap('Foreground');
  if (foreground && Object.keys(foregrounds).length) throw new NetworkError('error');
  for (const nested of Object.values(foregrounds)) {
    const value = record(nested);
    if (!value) throw new NetworkError('error');
    if (mapping(value, host, proxy, true) === 'conflict') return 'conflict';
  }
  if (!hasTcp && !entries.length) return 'absent';
  const listener = record(tcp[remotePort]);
  if (!hasTcp || !listener || listener.HTTPS !== true || Object.keys(listener).some((key) => key !== 'HTTPS')) return 'conflict';
  if (entries.length !== 1 || entries[0][0] !== host) return 'conflict';
  const server = record(entries[0][1]);
  const handlers = record(server?.Handlers);
  const root = record(handlers?.['/']);
  if (!server || Object.keys(server).some((key) => key !== 'Handlers') || !handlers
    || Object.keys(handlers).length !== 1 || !root || root.Proxy !== proxy || Object.keys(root).length !== 1) return 'conflict';
  return 'ours';
}

export class MobileNetwork {
  private readonly access: Access;
  private readonly run: MobileNetworkRun;
  private readonly proxy: string;
  private enabling: Promise<MobileNetworkStatus> | null = null;

  constructor(options: { access: Access; port: number; run?: MobileNetworkRun }) {
    if (!Number.isInteger(options.port) || options.port < 1 || options.port > 65535) throw new Error('Invalid port');
    this.access = options.access;
    this.run = options.run ?? runCli;
    this.proxy = `http://127.0.0.1:${options.port}`;
  }
  private async readIdentity(): Promise<MobileNetworkConfig> {
    const response = await this.run(['status', '--json']);
    if (response.exitCode !== 0) throw new NetworkError('not-running');
    return identity(objectJson(response.stdout));
  }
  private async readMapping(config: MobileNetworkConfig): Promise<'absent' | 'ours' | 'conflict'> {
    const response = await this.run(['serve', 'status', '--json']);
    if (response.exitCode !== 0) throw new NetworkError('error');
    return mapping(objectJson(response.stdout), config.host, this.proxy);
  }
  private async revokeChangedIdentity(current: MobileNetworkConfig): Promise<boolean> {
    const previous = this.access.remoteConfig();
    if (!previous || sameConfig(previous, current)) return false;
    await this.access.configure(null);
    return true;
  }
  async status(): Promise<MobileNetworkStatus> {
    if (this.enabling) return this.enabling;
    try {
      const current = await this.readIdentity();
      if (await this.revokeChangedIdentity(current)) return { state: 'ready', message: '网络账户或地址已改变，请重新启用手机连接。' };
      if (!this.access.remoteConfig()) return { state: 'ready', message: '可启用手机连接' };
      const active = await this.readMapping(current);
      if (active !== 'ours') {
        await this.access.configure(null);
        return active === 'conflict' ? result('conflict') : { state: 'ready', message: '连接设置已改变，请重新启用手机连接。' };
      }
      return { state: 'ready', message: '手机连接已启用。' };
    } catch (error) { return safeFailure(error); }
  }
  enable(): Promise<MobileNetworkStatus> {
    if (!this.enabling) this.enabling = this.enableOnce().finally(() => { this.enabling = null; });
    return this.enabling;
  }
  private async enableOnce(): Promise<MobileNetworkStatus> {
    try {
      const current = await this.readIdentity();
      await this.revokeChangedIdentity(current);
      const active = await this.readMapping(current);
      if (active === 'conflict') return result('conflict');
      if (active === 'absent') {
        const response = await this.run(['serve', '--bg', '--https=8443', this.proxy]);
        if (response.exitCode !== 0) {
          return result(requiresHttps(`${response.stdout}\n${response.stderr ?? ''}`) ? 'https-required' : 'error');
        }
        const confirmed = await this.readMapping(current);
        if (confirmed !== 'ours') return result(confirmed === 'conflict' ? 'conflict' : 'error');
      }
      // A login switch while Serve was starting must never authorize the new account implicitly.
      const after = await this.readIdentity();
      if (!sameConfig(current, after)) {
        await this.revokeChangedIdentity(after);
        return result('error');
      }
      await this.access.configure(current);
      return { state: 'ready', message: '手机连接已启用。请在手机上打开连接地址并输入配对码。' };
    } catch (error) { return safeFailure(error); }
  }
}
