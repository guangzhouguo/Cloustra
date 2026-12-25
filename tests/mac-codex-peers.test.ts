import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {inspectMacCodexPeers} from '../src/server/mac-codex-peers.js';

const execute = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', () => ({
  execFile: Object.assign(() => {}, {[Symbol.for('nodejs.util.promisify.custom')]: execute}),
}));
const target = '/private/tmp/codex-daemon-501/control';
vi.mock('node:fs/promises', () => ({realpath: async () => target}));

const contents = '/Applications/ChatGPT.app/Contents';
const desktop = contents + '/MacOS/ChatGPT';
const helper = contents + '/Frameworks/Codex Framework.framework/Versions/159.0.1/Helpers/Codex (Aperitif).app/Contents/MacOS/Codex (Aperitif)';
const home = '/Users/example/.codex';
const daemon = home + '/packages/app-server-daemon/releases/local-test/bin/../CodexCLI.app/Contents/MacOS/codex';
const cli = contents + '/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex';
const processes = ` 10 1 /usr/bin/node
 20 1 ${desktop}
 21 20 ${helper}
 22 20 ${cli}
 30 1 ${daemon}
 40 1 /other/node
 41 40 ${cli}`;

// Darwin lsof -Fpfdn0 emits a process record followed by file records.
// Only the daemon ends have pathnames. Each client points to its own daemon end.
const owner = (pid: number) => 'p' + pid + '\0\n';
const socket = (device: string, name: string) => 'f9\0d' + device + '\0n' + name + '\0\n';
const listener = owner(30) + socket('0x1', target) + socket('0x2', target) + socket('0x3', target)
  + socket('0x4', '/another/path');
const host = owner(10) + socket('0x5', '->0x2');
const client = (pid = 21, endpoint = '0x3') => owner(pid) + socket('0x6', '->' + endpoint);

beforeEach(() => {
  vi.stubGlobal('process', Object.create(process, {platform: {value: 'darwin'}, getuid: {value: () => 501}}));
});
afterEach(() => { vi.unstubAllGlobals(); execute.mockReset(); });

function inspect(sockets: string, ps = processes, sidecars = '') {
  execute.mockImplementation(async (command: string) => {
    if (command === '/bin/ps') return {stdout: ps};
    if (command === '/usr/sbin/lsof') return {stdout: sockets};
    if (command === '/usr/bin/pgrep' && sidecars) return {stdout: sidecars};
    throw Object.assign(new Error('No matches'), {code: 1});
  });
  return inspectMacCodexPeers(desktop, home + '/app-server-control/app-server-control.sock', 10);
}

it('requires two distinct direct peers at the resolved socket, including ChatGPT or its own Aperitif helper', async () => {
  expect(await inspect(listener + host + client())).toBe('shared');
  expect(await inspect(client(20) + host + listener)).toBe('shared');
  expect(await inspect(listener + host + client(21, '0x2'))).toBe('separate');
  expect(await inspect(listener + host + client(21, '0x4'))).toBe('separate');
  expect(await inspect(listener + owner(40) + socket('0x5', '->0x2') + client())).toBe('separate');
});

it('does not count an unrelated CLI, Spot process, reparented helper or a similarly named app', async () => {
  expect(await inspect(listener + host + client(22) + client(41))).toBe('separate');
  expect(await inspect(listener + host + client(), processes.replace('21 20', '21 40'))).toBe('separate');
  expect(await inspect(listener + host + client(), processes.replace(helper, '/tmp/Codex (Aperitif)'))).toBe('separate');
  expect(await inspect(listener + host + client(), processes.replace(desktop, '/tmp/ChatGPT'))).toBe('closed');
});

it('does not certify a missing, ambiguous or unrelated daemon', async () => {
  expect(await inspect(host + client())).toBe('unknown');
  expect(await inspect(listener + host + client() + owner(41) + socket('0x7', target))).toBe('unknown');
  expect(await inspect(listener + host + client(), processes.replace(daemon, '/tmp/codex'))).toBe('unknown');
});

it('recognizes a serving legacy sidecar only under this desktop’s CLI', async () => {
  const ps = processes + '\n 23 22 /Library/Cloustra/runtime/node\n 42 41 /other/node';
  expect(await inspect('', ps, '23\n')).toBe('sidecar');
  expect(await inspect(listener + host + client(), ps.replace('22 20', '22 21'), '23\n')).toBe('sidecar');
  expect(await inspect(listener + host + client(), ps, '42\n')).toBe('shared');
  expect(await inspect(listener + host + client(), ps)).toBe('shared');
});

it('returns unknown instead of guessing if macOS inspection fails', async () => {
  execute.mockRejectedValueOnce(new Error('probe timed out'));
  expect(await inspect('')).toBe('unknown');
  expect(await inspect('', '')).toBe('unknown');
  expect(await inspect('', '10 1 /usr/bin/node\n20 1')).toBe('unknown');
});
