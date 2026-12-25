import {setTimeout as delay} from 'node:timers/promises';
import type {CodexConnectionInfo} from '../shared/host-capabilities.js';
import type {MacPeerState} from './mac-codex-peers.js';

const guidance: Record<MacPeerState,string> = {
  shared:'已与 ChatGPT 直连同一服务。',
  closed:'ChatGPT 尚未运行。可从这里打开 Codex，共用本机服务。',
  sidecar:'ChatGPT 仍在使用旧版 Sidecar。请先保存内容，等任务完成后完全退出 ChatGPT，再从这里打开 Codex。',
  separate:'ChatGPT 和云舱尚未连到同一个 Codex 服务。请等任务完成后完全退出 ChatGPT，再从这里打开 Codex。',
  unknown:'暂时无法核实 ChatGPT 的连接。请重新检测，确认已共享后再打开原会话。',
};

/** Only inspect on host diagnostics and desktop launches. Never probe for a
 * session read, text delta, approval or send. No other client is terminated. */
export class MacCodexDesktop {
  private checking?:Promise<MacPeerState>;
  constructor(private options:{
    inspect:()=>Promise<MacPeerState>;
    pause?:(ms:number)=>Promise<void>;
    manual?:boolean;
  }){}
  private inspect(){
    return this.checking??=this.options.inspect().catch(()=>'unknown' as const).finally(()=>{this.checking=undefined;});
  }
  private detail(state:MacPeerState){
    return guidance[state]+(this.options.manual?' 旧启动项归属或配置未能安全确认，请在本机检查登录项。':'');
  }
  async info(hostConnected:boolean):Promise<CodexConnectionInfo>{
    const state=hostConnected?await this.inspect():'unknown';
    return {
      menu:'unsupported',canOpen:false,
      desktop:state==='shared'?'shared':state==='unknown'?'unknown':'unconfirmed',
      mac:{hostConnected,state,detail:this.detail(state),manual:!!this.options.manual},
    };
  }
  private conflict(state:MacPeerState){
    return Object.assign(Error(this.detail(state)),{status:409});
  }
  async open(launch:(includeURL:boolean)=>Promise<void>,onlyIfClosed:boolean,hasURL:boolean){
    const before=await this.inspect();
    if(before==='shared'&&onlyIfClosed)return;
    if(before!=='closed'&&before!=='shared')throw this.conflict(before);
    // Never give a cold-starting app a thread URL before checking its socket.
    await launch(before==='shared');
    // LaunchServices can return before Aperitif connects. Wait for evidence,
    // without ever repeating the URL or opening a second instance.
    let state=await this.inspect();
    for(const ms of [300,700,1500,2500]){
      if(state==='shared'||state==='sidecar')break;
      await (this.options.pause??delay)(ms);
      state=await this.inspect();
    }
    if(state!=='shared')throw this.conflict(state);
    if(before==='closed'&&hasURL)await launch(true);
  }
}
