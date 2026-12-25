import {desktopModeHandler,launchCodexLink} from './codex-desktop-links.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { accessSync, constants, existsSync, statSync } from 'node:fs';
import { delimiter, dirname, extname, isAbsolute, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { z } from 'zod';
import type { ApplicationId, ApplicationInfo, SessionDetail, SessionPage } from '../shared/types.js';

const run = promisify(execFile);
export const applicationId = z.enum(['butler','chatgpt','codex','zcode','paint']);
export interface SessionSource {
  available(): boolean;
  list(options?: {search?:string;offset?:number;limit?:number;archived?:boolean}): Promise<SessionPage>;
  read(id:string,limit?:number): Promise<SessionDetail>;
  readRecent?(id:string,limit:number,signal?:AbortSignal):Promise<SessionDetail>;
  readNotificationState?(id:string):Promise<Pick<SessionDetail,'session'|'latestTurn'> & {hasResult:boolean}>;
}
interface Options {
  projectRoot:string;
  dataDir?:string;
  platform?:NodeJS.Platform;
  desktopLink?:{available:()=>boolean;open:(url:string)=>Promise<unknown>};
  environment?:NodeJS.ProcessEnv;
  sources: Partial<Record<ApplicationId,SessionSource>>;
  launch?: (command:string,args:string[])=>Promise<unknown>;
  codexDesktopBundle?:()=>string|null;
  codexDesktopArguments?:()=>Promise<string[]>;
  macDesktop?: import('./mac-codex-desktop.js').MacCodexDesktop;
  exists?: (path:string)=>boolean;
}
const appPaths = {chatgpt:'/Applications/ChatGPT Classic.app',codex:'/Applications/ChatGPT.app',zcode:'/Applications/ZCode.app'};
// Detect the desktop independently of startup and the CLI installation.
export function localDesktopLink(platform=process.platform) {
 let available=false;
 if(platform==='linux'||platform==='win32')void desktopModeHandler(platform).then(value=>{available=value;});
 return {available:()=>available,open:async(url:string)=>{
  if(!await desktopModeHandler(platform))throw Object.assign(Error('未找到原应用，请在云舱内继续。'),{status:409});
  await launchCodexLink(url,platform);
 }};
}
export class Applications {
  constructor(private options:Options) {}
  private get platform(){return this.options.platform??process.platform;}
  private get development(){return (this.options.environment??process.env).MAC_BUTLER_RELEASE_CHANNEL==='development';}
  private appPath(id:'chatgpt'|'codex'|'zcode'):string {
    if(id==='codex'&&this.options.codexDesktopBundle)return this.options.codexDesktopBundle()??'';
    const exists=this.options.exists??existsSync;
    const candidates=id==='codex'?['/Applications/ChatGPT.app','/Applications/Codex.app',join(homedir(),'Applications/ChatGPT.app'),join(homedir(),'Applications/Codex.app')]:[appPaths[id],join(homedir(),'Applications',id==='zcode'?'ZCode.app':'ChatGPT Classic.app')];
    return candidates.find(exists)??appPaths[id];
  }
  private cliCodexInstalled():boolean {
    const environment=this.options.environment??process.env;
    const candidates=environment.MAC_BUTLER_CODEX_BIN?[environment.MAC_BUTLER_CODEX_BIN]
      :(environment.PATH??'').split(delimiter).filter(isAbsolute).map(path=>join(path,this.platform==='win32'?'codex.exe':'codex'));
    for(const path of candidates){
      if(!isAbsolute(path))continue;
      try{accessSync(path,constants.X_OK);if(statSync(path).isFile())return true;}catch{/* Inspect metadata only; never run Codex to populate the app list. */}
    }
    const home=resolve(environment.CODEX_HOME??join(homedir(),'.codex'));
    try{accessSync(home,constants.R_OK|constants.X_OK);return statSync(home).isDirectory();}catch{return false;}
  }
  private desktopPath():string {
    const root=resolve(this.options.projectRoot),bundle=dirname(dirname(dirname(root)));
    if(extname(bundle)==='.app'&&join(bundle,'Contents/Resources/app')===root){
      const exists=this.options.exists??existsSync;
      if(![join(root,'runtime/bin/node'),join(bundle,'Contents/MacOS/MacButler'),join(bundle,'Contents/Info.plist')].every(exists)){
        throw Object.assign(new Error('便携应用不完整，请重新解压完整的云舱应用。'),{status:409});
      }
      return bundle;
    }
    if(!this.development)return join(this.options.projectRoot,'.local/Mac Butler.app');
    const branded=join(this.options.projectRoot,'.local/云舱 Cloustra·开发版.app');
    const legacy=join(this.options.projectRoot,'.local/Mac Butler Dev.app');
    const exists=this.options.exists??existsSync;
    return exists(branded)||!exists(legacy)?branded:legacy;
  }
  list(): ApplicationInfo[] {
    const exists=this.options.exists??existsSync;
    return [
      {id:'butler',name:'云舱 Cloustra',description:'电脑资料与工作协调',mode:'butler',installed:true,localHistory:false,connectionNote:'云舱自己的对话与任务。'},
      {id:'paint',name:'PS',description:'PhotoCraft 绘画与图片编辑',mode:'drawing',installed:true,localHistory:false,connectionNote:'在当前设备编辑，保存作品并加入 M 空间。'},
      {id:'codex',name:'Codex',description:'原会话消息与任务同步',mode:'local-sessions',canLaunchOriginal:this.platform==='darwin'?exists(this.appPath('codex')):!!this.options.desktopLink?.available(),installed:(this.platform==='win32'||this.platform==='linux')?this.cliCodexInstalled():this.platform==='darwin'&&exists(this.appPath('codex')),localHistory:this.options.sources.codex?.available()??false,connectionNote:this.platform!=='darwin'?'使用本机 Codex CLI 的共享守护进程继续原会话；请在本机安装并登录 Codex，以同一用户启动 codex。独立的 --no-daemon 会话不支持共享收发。':'这里对应 Codex App 中的同一个会话。共享会话服务连接后，可直接发送并同步原 agent 回复；连接前仅显示原历史。'},
      {id:'zcode',name:'ZCode',description:'原应用会话与任务',mode:'official-web',canLaunchOriginal:this.platform==='darwin'&&exists(this.appPath('zcode')),installed:this.platform==='darwin'&&exists(this.appPath('zcode')),localHistory:this.options.sources.zcode?.available()??false,officialUrl:'https://zcode.z.ai/remote/v4',connectionNote:this.platform!=='darwin'?'通过 ZCode 官方远程控制页面连接原会话；本机已有记录仍可查看。':'在桌面窗口粘贴 ZCode 官方远程控制链接后，通过原会话交流；连接只覆盖该链接对应的 ZCode 窗口。'},
    ];
  }
  private source(id:ApplicationId): SessionSource {
    applicationId.parse(id);
    const source=this.options.sources[id];
    if (!source) throw Object.assign(new Error(id==='chatgpt'?'ChatGPT 会话请在官方页面登录后查看。':'此应用没有本地会话数据源。'),{status:409});
    return source;
  }
  async sessions(id:ApplicationId,options:Parameters<SessionSource['list']>[0]) {return this.source(id).list(options);}
  async session(id:ApplicationId,sessionId:string,limit?:number,display?:{signal?:AbortSignal}) {
    const source=this.source(id);
    if(display&&id==='codex'&&limit!==undefined&&source.readRecent)return source.readRecent(sessionId,limit,display.signal);
    return source.read(sessionId,limit);
  }
  private async launch(path:string,url?:string,codex=false,background=false) {
    if(this.platform!=='darwin')throw Object.assign(new Error('当前系统使用网页入口，请在浏览器中切换应用。'),{status:409});
    if (!(this.options.exists??existsSync)(path)) throw Object.assign(new Error('未找到此应用，请先完成安装或构建。'),{status:409});
    const launch=async(includeURL=true)=>{
      const environment:string[]=[];
      if(codex){
        if(!this.options.codexDesktopArguments||this.options.codexDesktopBundle?.()!==path||extname(path)!=='.app')throw Object.assign(Error('无法确认 Codex 共享守护进程，请先恢复直连。'),{status:409});
        environment.push(...await this.options.codexDesktopArguments());
      }
      await (this.options.launch??((command,args)=>run(command,args,{timeout:10000,maxBuffer:4096})))('/usr/bin/open',[...(background?['-g']:[]),'-a',path,...environment,...(includeURL&&url?[url]:[])]);
    };
    if(codex){
      if(!this.options.macDesktop)throw Object.assign(Error('无法验证桌面共享连接，请重新检测。'),{status:409});
      return this.options.macDesktop.open(launch,background,!!url);
    }
    await launch();
  }

  async openSharedDesktopIfClosed() {
    if(!this.options.codexDesktopArguments||this.platform!=='darwin')return;
    await this.launch(this.appPath('codex'),undefined,true,true);
  }
  async openOriginal(id:ApplicationId,sessionId?:string) {
    applicationId.parse(id);
    if(id==='butler'||id==='paint') return this.openDesktop(id);
    if(this.platform!=='darwin'){
      if(id==='codex'){
        if(sessionId){z.string().uuid().parse(sessionId);await this.session(id,sessionId,1);}
        if(this.options.desktopLink?.available()){
          await this.options.desktopLink.open(sessionId?'codex://threads/'+sessionId:'codex://new');
          return {opened:true,exactSession:!!sessionId,message:sessionId?'已请求在主机应用中打开原会话。':'已请求打开 Codex。'};
        }
        throw Object.assign(new Error(`请在本机终端运行 ${sessionId?`codex resume ${sessionId}`:'codex'}，通过共享守护进程继续原会话；不要添加 --no-daemon。`),{status:409});
      }
      throw Object.assign(new Error('请使用该应用的官方网页或主机上的启动器。'),{status:409});
    }
    if(id==='codex'&&sessionId) {
      z.string().uuid().parse(sessionId);
      await this.session(id,sessionId,1);
      await this.launch(this.appPath('codex'),`codex://threads/${sessionId}`,true);
      return {opened:true,exactSession:true,message:'已打开 Codex 中对应的原会话。'};
    }
    await this.launch(this.appPath(id),undefined,id==='codex');
    return {opened:true,exactSession:false,message:`已打开 ${id==='zcode'?'ZCode':'原应用'}。`};
  }
  async openDesktop(id:ApplicationId) {
    applicationId.parse(id);
    if(this.platform!=='darwin')throw Object.assign(new Error('当前系统使用当前网页界面，请在浏览器侧栏切换应用入口。'),{status:409});
    await this.launch(this.desktopPath(),`${this.development?'macbutler-dev':'macbutler'}://app/${id}`);
    return {opened:true,exactSession:false,message:'已在云舱桌面窗口打开该应用入口。'};
  }
  async revealCodexLauncher() {
    if(this.platform!=='darwin')throw Object.assign(new Error('请在主机上安装并登录 Codex CLI，然后运行 codex 使用共享守护进程。启动时请省略 --no-daemon。'),{status:409});
    throw Object.assign(new Error('当前使用共享守护进程。请从云舱打开 Codex。'),{status:409});
  }
}
