import WebSocket from 'ws';
import {lstat, realpath} from 'node:fs/promises';
import {dirname} from 'node:path';
import {CodexDaemonBridge, type DaemonOptions, type DaemonEndpoint} from './codex-daemon-bridge.js';

export abstract class UnixCodexDaemonBridge extends CodexDaemonBridge {
  protected constructor(platform: 'darwin' | 'linux', options: DaemonOptions) { super(platform, options); }

  protected async inspectEndpoint(): Promise<DaemonEndpoint> {
    const uid = process.getuid?.();
    const invalid = () => new Error('Codex 控制套接字及其目录必须归当前用户所有且仅本人可访问，请检查本机权限。');
    let target: string;
    let entry; let parent; let socket; let targetParent;
    try {
      target = await realpath(this.socketPath);
      [entry, parent, socket, targetParent] = await Promise.all([
        lstat(this.socketPath), lstat(dirname(this.socketPath)), lstat(target), lstat(dirname(target)),
      ]);
    } catch { throw new Error('未找到运行中的 Codex 共享守护进程。请在本机启动 codex app-server daemon start，然后重新连接。'); }
    // Symlink permissions are not access controls on Unix. Check its owner,
    // both containing directories and the actual socket instead.
    if (uid === undefined || entry.uid !== uid || (!entry.isSocket() && !entry.isSymbolicLink())
      || !socket.isSocket() || socket.uid !== uid || (socket.mode & 0o077) !== 0
      || [parent, targetParent].some(dir => !dir.isDirectory() || dir.uid !== uid || (dir.mode & 0o077) !== 0)) throw invalid();
    const fingerprint = JSON.stringify([target, ...[entry, parent, socket, targetParent].map(info => [info.dev, info.ino, info.ctimeMs])]);
    return {target, fingerprint};
  }

  protected openTransport(target: string) {
    // ws splits on the first colon and does not decode an escaped pathname.
    const path = this.socketUrl(target);
    return new WebSocket(path, this.websocketOptions);
  }

  protected socketUrl(target: string) {
    if (target.includes(':') || new URL('ws+unix://localhost' + target).pathname !== target)
      throw Error('Codex 共享连接路径不可用。');
    return 'ws+unix://localhost' + target + (this.platform === 'darwin' ? ':/rpc' : ':/');
  }
}
