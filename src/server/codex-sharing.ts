import type {CodexBridgeStatus} from '../shared/codex-sync.js';
import type {CodexConnectionAction,CodexConnectionInfo} from '../shared/host-capabilities.js';
import type {linuxSharing} from './linux-codex-sharing.js';

type Options={
 status:()=>Promise<CodexBridgeStatus>;
 ensure?:()=>Promise<void>;
 blocked:()=>boolean;
 recovered:()=>void;
 linux?:ReturnType<typeof linuxSharing>;
 mac?:Pick<import('./mac-codex-desktop.js').MacCodexDesktop,'info'>;
};
const unavailable=(message:string)=>Object.assign(Error(message),{status:409});

/** Reuse a healthy transport. Recovery never closes another client, responds
 * to an approval, or replays a request whose delivery is unknown. */
export class CodexSharing {
 private checking?:Promise<CodexBridgeStatus>;
 private retry?:ReturnType<typeof setTimeout>;
 private failures=0;
 private stopped=false;
 private changing=false;
 private offline=false;
 private lastEnsure=0;
 constructor(private readonly options:Options){}
 async info(connected:boolean):Promise<CodexConnectionInfo>{
  return this.options.mac?.info(connected)??this.options.linux?.info(connected)??{desktop:'unknown',menu:'unsupported',canOpen:false};
 }
 close(){this.stopped=true;clearTimeout(this.retry);}
 lost(){
  this.offline=true;
  if(this.stopped||this.retry)return;
  const delay=[1000,3000,8000,20000,60000][Math.min(this.failures++,4)];
  this.retry=setTimeout(()=>{this.retry=undefined;void this.connect().catch(()=>this.lost());},delay);
  this.retry.unref?.();
 }
 connect(manual=false){
  if(this.checking)return this.checking;
  this.checking=this.check(manual).finally(()=>{this.checking=undefined;});
  return this.checking;
 }
 private async check(manual:boolean){
  if(this.stopped||this.options.blocked())throw unavailable('正在更新云舱，请稍后重试。');
  let state=await this.options.status();
  if(!state.canSend&&this.options.ensure&&(manual||Date.now()-this.lastEnsure>=60000)&&!this.stopped&&!this.options.blocked()){
   this.lastEnsure=Date.now();
   try{await this.options.ensure();}catch{this.lost();if(manual)throw unavailable('未能启动本机 Codex 共享服务，请检查安装和登录状态。');return state;}
   if(!this.stopped)state=await this.options.status();
  }
  if(!state.canSend)this.lost();
  else if(!this.stopped){
   clearTimeout(this.retry);this.retry=undefined;this.failures=0;
   if(this.offline){this.offline=false;this.options.recovered();}
  }
  return state;
 }
 async run(action:CodexConnectionAction){
  if(this.changing||this.stopped||this.options.blocked())throw unavailable('连接操作正在进行，请稍后重试。');
  this.changing=true;
  try{
   if(action==='reconnect'){await this.connect(true);return;}
   const linux=this.options.linux;
   if(!linux)throw unavailable('本机不支持此启动方式。');
   if(action==='open-shared'){
    const state=await this.connect(true);
    if(!state.canSend)throw unavailable(state.reason);
    return await linux.open();
   }
   if(action==='enable-menu'||action==='disable-menu'){
    if(action==='enable-menu'&&!(await linux.info(false)).canOpen)throw unavailable('请先安装 ChatGPT 桌面端。');
    return await linux.menu.set(action==='enable-menu');
   }
   throw unavailable('不支持此连接操作。');
  }finally{this.changing=false;}
 }
}
