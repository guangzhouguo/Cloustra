import {spawn} from 'node:child_process';
import {lstatSync} from 'node:fs';
import {join, win32} from 'node:path';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {z} from 'zod';
import {secureDirectory} from '../shared/private-files.mjs';

const localPath = z.string().regex(/^[a-z]:[\\/][^\0\r\n:]+$/i);
export const vpnNodeSettings = z.object({
  executable: localPath.refine(p => /^(?:verge-)?mihomo(?:-alpha)?\.exe$/i.test(win32.basename(p))),
  profile: localPath.refine(p => /\.ya?ml$/i.test(p)),
  node: z.string().min(1).max(160).regex(/^[^\r\n\0]+$/),
}).strict();
type Settings = z.infer<typeof vpnNodeSettings>;
type Target = {host: string; port: number};

/** The VPN client reads its existing file provider. Cloustra only supplies the
 * selected name and the SSH destination, never the provider's credentials. */
export function vpnTunnelConfig(settings: Settings, target: Target) {
  const literal = settings.node.replace(/[.*+?^{}$()|[\]\\]/g, '\\$&');
  return {
    mode: 'rule', 'allow-lan': false, 'log-level': 'info',
    profile: {'store-selected': false, 'store-fake-ip': false},
    'proxy-providers': {existing: {type: 'file', path: settings.profile, filter: '^' + literal + '$'}},
    'proxy-groups': [{name: 'cloustra-ssh', type: 'select', use: ['existing'], 'empty-fallback': 'REJECT'}],
    tunnels: [{network: ['tcp'], address: '127.0.0.1:0', target: target.host + ':' + target.port, proxy: 'cloustra-ssh'}],
    rules: ['MATCH,REJECT'],
  };
}

export function openVpnNode(settings: Settings, target: Target, dataDir: string, signal: AbortSignal,
                            ready: (port: number) => void, failed: () => void) {
  signal.throwIfAborted();
  if (!lstatSync(settings.executable).isFile() || !lstatSync(settings.profile).isFile()) throw Error('VPN 配置或程序不可用。');
  const cache = join(dataDir, 'computer-tunnel-vpn-cache');
  secureDirectory(cache);
  // The existing Windows job supervisor also closes the core if the host crashes.
  const helper = fileURLToPath(new URL(import.meta.url.endsWith('.ts')
    ? '../../dist/server/native/CloustraOwnedProcess.exe' : '../native/CloustraOwnedProcess.exe', import.meta.url));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(?:CLASH_|MIHOMO_|SAFE_PATHS$)/i.test(key)));
  env.SAFE_PATHS = settings.profile;
  const child = spawn(helper, [String(process.pid), cache, settings.executable, '-d', cache, '-f', '-'], {
    cwd: cache, env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
  });
  const deadline = setTimeout(failed, 12000);
  deadline.unref();
  signal.addEventListener('abort', () => {
    clearTimeout(deadline);
    if (child.exitCode === null && !child.killed) child.kill();
  }, {once:true});
  child.once('error', failed);
  child.once('close', () => { if (!signal.aborted) failed(); });
  child.stdin.on('error', () => { if (!signal.aborted) failed(); });
  child.stdin.end(JSON.stringify(vpnTunnelConfig(settings, target)));
  const marker = 'Tunnel(tcp/' + target.host + ':' + target.port + ') proxy cloustra-ssh listening at: 127.0.0.1:';
  const lines = createInterface({input:child.stdout});
  let announced = false;
  lines.on('line', line => {
    const index = line.indexOf(marker);
    if (announced || signal.aborted || index < 0) return;
    const portText = /^(\d{1,5})(?:"|\s|$)/.exec(line.slice(index + marker.length));
    const port = Number(portText?.[1]);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return;
    announced = true;
    clearTimeout(deadline);
    ready(port);
  });
}
