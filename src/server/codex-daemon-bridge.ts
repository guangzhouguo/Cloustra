import {readDesktopMode} from './native-desktop-tools.js';
import WebSocket from 'ws';
import {execFile} from 'node:child_process';
import {constants} from 'node:fs';
import {access, realpath} from 'node:fs/promises';
import {homedir} from 'node:os';
import {delimiter, isAbsolute, join, resolve} from 'node:path';
import {promisify} from 'node:util';
import {CodexBridgeCore, object, type BridgeOptions, type CodexBridgeStatus} from './codex-bridge-core.js';

const execute = promisify(execFile);

export interface DaemonOptions extends BridgeOptions {
  expectedCodexHome?: string;
  executable?: string;
  socketPath?: string;
  installation?: () => {executable:string|null; desktop:string|null};
}

export interface DaemonEndpoint { target: string; fingerprint: string }

/** Status checks only attach to an existing service. Explicit recovery uses the CLI startup lock. */
export abstract class CodexDaemonBridge extends CodexBridgeCore {
  async nativeDesktopMode(){return readDesktopMode(this,(method,params)=>this.rpc(method,params));}
  protected readonly expectedHome: string;
  protected readonly socketPath: string;
  private executable?: string;
  private fingerprint?: string;
  private refused?:string;

  protected constructor(platform: 'linux' | 'win32' | 'darwin', private readonly options: DaemonOptions) {
    super(platform, options);
    this.expectedHome = resolve(options.expectedCodexHome ?? process.env.CODEX_HOME ?? join(homedir(), '.codex'));
    this.socketPath = resolve(options.socketPath ?? process.env.MAC_BUTLER_CODEX_SOCKET ?? join(this.expectedHome, 'app-server-control', 'app-server-control.sock'));
  }

  protected abstract inspectEndpoint(): Promise<DaemonEndpoint>;
  protected abstract openTransport(target: string, executable: string): WebSocket;
  protected resetTransport() { this.fingerprint = undefined; }

  async startMissingDaemon(): Promise<void> {
    if(this.stopped||this.socket||this.socketPath!==join(this.expectedHome,'app-server-control','app-server-control.sock'))return;
    try{
      await access(this.socketPath);
      // Never restart for permission, login, protocol or identity failures.
      if(!this.refused||(await this.inspectEndpoint()).fingerprint!==this.refused)return;
    }catch(error){
      if((error as NodeJS.ErrnoException).code!=='ENOENT')return;
    }
    const cli=await this.detectExecutable();
    if(this.stopped||this.socket)return;
    await execute(cli,['app-server','daemon','start'],{env:{...process.env,CODEX_HOME:this.expectedHome},windowsHide:true,timeout:15000,maxBuffer:65536});
  }

  protected async verifyConnection(): Promise<CodexBridgeStatus> {
    try {
      const executable = await this.detectExecutable();
      const {target, fingerprint} = await this.inspectEndpoint();
      if (this.stopped) throw new Error('会话连接已关闭。');
      if (!this.socket || this.fingerprint !== fingerprint) {
        this.disconnect();
        const socket = this.openTransport(target, executable);
        this.refused=undefined;
        socket.once('error',(error:NodeJS.ErrnoException)=>{
          if(this.socket===socket&&error.code==='ECONNREFUSED')this.refused=fingerprint;
        });
        await this.initializeTransport(socket, async info => {
          if (typeof info.codexHome !== 'string' || !isAbsolute(info.codexHome)
            || await realpath(info.codexHome) !== await realpath(this.expectedHome)
            || info.platformOs !== ({win32: 'windows', darwin: 'macos', linux: 'linux'} as const)[this.platform]) {
            throw new Error('共享守护进程的 Codex 数据目录或平台与本机不一致。');
          }
          if ((await this.inspectEndpoint()).fingerprint !== fingerprint) throw new Error('Codex 控制套接字已改变，请重新连接。');
        });
        this.fingerprint = fingerprint;
      }
      // Readiness describes the local RPC transport. Codex authenticates model
      // requests and an explicit account query must not gate history or approvals.
      if (this.socket?.readyState !== WebSocket.OPEN) throw new Error('共享会话连接已断开。');
      return { state: 'ready', canSend: true, reason: this.platform==='darwin'
        ? '已直连本机 Codex 守护进程。请从云舱打开 ChatGPT 共享会话。主机和群池额度请使用 Server 会话。'
        : '已连接本机 Codex 共享守护进程；仅支持使用该进程的会话。' };
    } catch (error) {
      this.disconnect();
      return { state: 'unavailable', canSend: false, reason: error instanceof Error ? error.message.slice(0, 300) : '本机 Codex 共享会话暂不可用。' };
    }
  }

  private async detectExecutable(): Promise<string> {
    if (this.executable) return this.executable;
    const override = this.options.executable ?? process.env.MAC_BUTLER_CODEX_BIN;
    const installed = this.platform !== 'linux' ? this.options.installation?.().executable : null;
    const binary = this.platform === 'win32' ? 'codex.exe' : 'codex';
    const candidates = override ? [override] : [
      ...(installed ? [installed] : []),
      ...(process.env.PATH ?? '').split(delimiter).filter(isAbsolute).map(dir => join(dir, binary)),
    ];
    let executable: string | undefined;
    for (const candidate of candidates) {
      if (!isAbsolute(candidate)) continue;
      try { await access(candidate, constants.X_OK); executable = await realpath(candidate); break; } catch { /* Try the next installed CLI. */ }
    }
    if (!executable) throw new Error('未找到本机 Codex CLI。请安装并登录，或用 MAC_BUTLER_CODEX_BIN 指定可执行文件的绝对路径。');
    let help: string;
    try { help = (await execute(executable, ['app-server', 'proxy', '--help'], { timeout: 5000, maxBuffer: 65536, windowsHide: true })).stdout; }
    catch { throw new Error('本机 Codex CLI 不支持共享守护进程代理，请更新后重试。'); }
    if (!help.includes('--sock') || !/proxy/i.test(help)) throw new Error('本机 Codex CLI 不支持共享守护进程代理，请更新后重试。');
    this.executable = executable;
    return executable;
  }
}
