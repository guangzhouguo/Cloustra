import {MacCodexDaemonBridge} from './mac-codex-daemon-bridge.js';
import { WindowsCodexRpcBridge } from './windows-codex-bridge.js';
import type { CodexRpcBridge } from './codex-bridge.js';
import type {CodexBridgeCore} from './codex-bridge-core.js';
import type {DaemonOptions} from './codex-daemon-bridge.js';
import { LinuxCodexRpcBridge } from './linux-codex-bridge.js';

export type CodexBridge = Pick<CodexBridgeCore,
  'status' | 'request' | 'onEvent' | 'subscribeThread' | 'pendingServerRequests' | 'respondToServerRequest' | 'close'
> & Partial<Pick<CodexBridgeCore, 'subscribeActiveThread' | 'configureInferenceGuard' | 'withVerifiedQueueReads' | 'coordinatedRouting'>>
  & Partial<Pick<MacCodexDaemonBridge,'desktopLaunchArguments' | 'controlSocket'>>
  & Partial<Pick<LinuxCodexRpcBridge,'startMissingDaemon'>>
  & Partial<Pick<CodexRpcBridge,
    'nativeAppTool' | 'nativeAppCapabilities' | 'nativeDesktopMode' | 'configureInferenceRouter' |
    'runtimeIdentity' | 'registerNativeRoute' | 'nativeRouteProof' | 'restorePersonalRoute'
  >>;

/** Select the local transport. Session protocol and delivery rules are platform-independent. */
export function createCodexBridge(options: DaemonOptions & {
  dataDir: string; platform?: NodeJS.Platform;
}): CodexBridge {
  const platform = options.platform ?? process.platform;
  if (platform === 'darwin') return new MacCodexDaemonBridge(options);
  if (platform === 'win32') return new WindowsCodexRpcBridge(options);
  if (platform === 'linux') return new LinuxCodexRpcBridge(options);
  throw new Error('这台电脑的平台暂不支持 Codex 会话连接。');
}
