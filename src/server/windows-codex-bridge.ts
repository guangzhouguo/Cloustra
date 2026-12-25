import WebSocket from 'ws';
import {spawn, type ChildProcess} from 'node:child_process';
import {Duplex, Readable, Writable} from 'node:stream';
import {realpath} from 'node:fs/promises';
import {basename, dirname, join} from 'node:path';
import {windowsScriptAsync} from '../shared/private-files.mjs';
import {CodexDaemonBridge, type DaemonOptions, type DaemonEndpoint} from './codex-daemon-bridge.js';

export type WindowsCodexBridgeOptions = DaemonOptions;

// Validate both DACLs in one asynchronous invocation. Windows AF_UNIX sockets
// are reparse points, so a POSIX mode or a check of the parent alone won't do.
const inspectSocket = `
$sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$allowed = @($sid, "S-1-5-18", "S-1-5-32-544")
function Read-PrivateAcl($path, $directory) {
  $acl = Get-Acl -LiteralPath $path
  if ($acl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value -notin $allowed) { throw "Owner" }
  $ownAccess = $false
  foreach ($rule in $acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier])) {
    if ($rule.AccessControlType -eq "Allow") {
      if ($rule.IdentityReference.Value -notin $allowed) { throw "Access" }
      if ($rule.IdentityReference.Value -eq $sid) { $ownAccess = $true }
    }
  }
  if ($directory -and !$ownAccess) { throw "Missing owner grant" }
  $file = Get-Item -LiteralPath $path -Force
  if ($file.PSIsContainer -ne $directory) { throw "Unexpected entry" }
  return [ordered]@{created=$file.CreationTimeUtc.ToString("o");acl=$acl.Sddl}
}
$parent = Read-PrivateAcl $env:BUTLER_ACL_PARENT $true
$socket = Read-PrivateAcl $env:BUTLER_ACL_TARGET $false
[ordered]@{parent=$parent;socket=$socket} | ConvertTo-Json -Compress
`;

export class WindowsCodexRpcBridge extends CodexDaemonBridge {
  private proxy?: ChildProcess;

  constructor(options: WindowsCodexBridgeOptions = {}) { super('win32', options); }

  protected async inspectEndpoint(): Promise<DaemonEndpoint> {
    let parent: string;
    try { parent = await realpath(dirname(this.socketPath)); }
    catch { throw new Error('尚未检测到本机 Codex 共享会话服务。可先使用独立的 Codex Server。'); }
    const target = join(parent, basename(this.socketPath));
    try {
      const metadata = await windowsScriptAsync(inspectSocket, {
        env: {BUTLER_ACL_PARENT:parent, BUTLER_ACL_TARGET:target}, timeout:this.timeout,
      });
      if (!metadata) throw new Error('No Windows socket identity');
      return {target, fingerprint:JSON.stringify([target, metadata])};
    } catch {
      throw new Error('Codex 共享守护进程未运行或其 Windows 访问权限无效。请先启动 codex app-server daemon start。');
    }
  }

  protected openTransport(target: string, executable: string) {
    const proxy = spawn(executable, ['app-server','proxy','--sock',target], {
      stdio:['pipe','pipe','ignore'], windowsHide:true, env:{...process.env,CODEX_HOME:this.expectedHome},
    });
    this.proxy = proxy;
    const proxyStream = Duplex.from({readable:Readable.toWeb(proxy.stdout!), writable:Writable.toWeb(proxy.stdin!)});
    proxy.on('error', () => proxyStream.destroy(Error('Codex proxy unavailable')));
    proxy.on('exit', () => proxyStream.destroy());
    return new WebSocket('ws://localhost/', {
      ...this.websocketOptions,
      createConnection:() => proxyStream as import('node:net').Socket,
    });
  }

  protected resetTransport() {
    super.resetTransport();
    const proxy = this.proxy;
    this.proxy = undefined;
    proxy?.kill();
  }
}
