import type {DaemonOptions} from './codex-daemon-bridge.js';
import {NativeDesktopTools} from './native-desktop-tools.js';
import {UnixCodexDaemonBridge} from './unix-codex-daemon-bridge.js';

/** Desktop and host are independent clients of the same verified Mac socket.
 * No Sidecar-only inference RPCs may be sent on this connection. */
export class MacCodexDaemonBridge extends UnixCodexDaemonBridge {
  constructor(options: DaemonOptions = {}) { super('darwin', options); }

  private readonly desktop = new NativeDesktopTools(this, (method,params)=>this.rpc(method,params), ()=>this.assertInferenceAllowed());
  nativeAppCapabilities = this.desktop.nativeAppCapabilities.bind(this.desktop);
  nativeAppTool = this.desktop.nativeAppTool.bind(this.desktop);

  get controlSocket(){return this.socketPath;}

  async desktopLaunchArguments(): Promise<string[]> {
    const endpoint = await this.inspectEndpoint();
    const status = await this.status();
    if (!status.canSend || (await this.inspectEndpoint()).fingerprint !== endpoint.fingerprint)
      throw Object.assign(Error(status.canSend ? '共享连接已变化，请重新打开桌面。' : status.reason), {status:409});
    // LaunchServices overrides apply only to this launch, never to the global login environment.
    return [
      '--env', 'CODEX_HOME=' + this.expectedHome,
      '--env', 'CODEX_APP_SERVER_USE_LOCAL_DAEMON=1',
      '--env', 'CODEX_CLI_PATH=',
      '--env', 'CODEX_APP_SERVER_FORCE_CLI=',
      '--env', 'CODEX_APP_SERVER_WS_URL=' + this.socketUrl(endpoint.target),
    ];
  }
}
