import type {DaemonOptions} from './codex-daemon-bridge.js';
import {UnixCodexDaemonBridge} from './unix-codex-daemon-bridge.js';

export type LinuxCodexBridgeOptions = DaemonOptions;

export class LinuxCodexRpcBridge extends UnixCodexDaemonBridge {
  constructor(options: LinuxCodexBridgeOptions = {}) { super('linux', options); }
}
