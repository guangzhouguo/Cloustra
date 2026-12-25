import {expect, it} from 'vitest';
import {matchDesktopListeners} from '../src/server/codex-runtime-discovery.js';

const installation = {desktop: '/Applications/Example App.app/Contents/MacOS/Example',
  executable: '/Applications/Example App.app/Contents/Resources/codex',
  desktopHelper: '/Applications/Example App.app/Contents/Frameworks/Helper'};
const startTime = 'Sat Dec 5 23:18:05 2026';
const directory = '/private/tmp/cloustra-codex-501-00000000-0000-0000-0000-000000000001';
const bound = '/private/tmp/codex-daemon-501/' + 'a'.repeat(64);
const processes = new Map([
  [100, {pid: 100, parentPid: 1, startTime, executable: installation.desktop}],
  [101, {pid: 101, parentPid: 100, startTime, executable: installation.desktopHelper}],
  [102, {pid: 102, parentPid: 101, startTime, executable: installation.executable}],
  [103, {pid: 103, parentPid: 102, startTime, executable: '/Library/Cloustra/runtime/node'}],
]);
const sockets = new Map([[102, 'p102\nn' + bound + '\n'], [103, 'p103\nn' + directory + '/backend.sock\n']]);

it('finds the current desktop server through its helper and both existing socket owners', () => {
  const result = matchDesktopListeners(installation, processes, sockets, [{directory, native: bound}], '/Users/example/.codex');
  expect(result.desktopRunning).toBe(true);
  expect(result.configs).toHaveLength(1);
  expect(result.configs[0]).toMatchObject({version: 5, server: {pid: 102}, desktop: {pid: 100}, desktopHelper: {pid: 101}, relay: {pid: 103},
    endpoint: directory + '/backend.sock', nativeEndpoint: 'unix://' + directory + '/native.sock'});
});

it('does not mistake a standalone CLI or a different relay for the desktop connection', () => {
  const standalone = new Map(processes);
  standalone.set(102, {...processes.get(102)!, parentPid: 1});
  expect(matchDesktopListeners(installation, standalone, sockets, [{directory, native: bound}], '/home/user').configs).toEqual([]);
  const differentRelay = new Map(processes);
  differentRelay.set(103, {...processes.get(103)!, parentPid: 100});
  expect(matchDesktopListeners(installation, differentRelay, sockets, [{directory, native: bound}], '/home/user').configs).toEqual([]);
  const missingNative = new Map(sockets); missingNative.delete(102);
  expect(matchDesktopListeners(installation, processes, missingNative, [{directory, native: bound}], '/home/user').configs).toEqual([]);
});

it('reports a running desktop without pretending its private stdio is an attachable listener', () => {
  expect(matchDesktopListeners(installation, processes, new Map(), [], '/home/user')).toEqual({configs: [], desktopRunning: true});
  expect(matchDesktopListeners(installation, new Map(), new Map(), [], '/home/user')).toEqual({configs: [], desktopRunning: false});
});
