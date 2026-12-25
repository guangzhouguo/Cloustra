import type {DocumentTool, RuntimeObserver} from './document-runtime.js';
import type {CodexSharing} from './codex-sharing.js';
import type {CodexConnectionInfo,CodexConnectionAction} from '../shared/host-capabilities.js';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import type {ApplicationInfo} from '../shared/types.js';
import type {CodexBridgeStatus} from '../shared/codex-sync.js';
import {readinessState,type SetupStep,type HostCapabilitiesReport,type HostCapability} from '../shared/host-capabilities.js';
const execute=promisify(execFile);
export interface HostSetup {macTransport?:'daemon';observedAt:string;archived:number;installation:{executable:string|null;desktop:string|null;bundle:string|null;desktopHelper?:string|null};automatic:{state:string;message:string};dependencies?:{documents:boolean;layeredImages:boolean;deferred?:boolean}}
function connectionScript(projectRoot:string,name:string){
 const bundled=fileURLToPath(new URL('../codex-connection/scripts/'+name,import.meta.url));
 return existsSync(bundled)?bundled:join(projectRoot,'scripts',name);
}
export async function prepareHostSetup(projectRoot:string,dataDir:string,checkDocuments=false):Promise<HostSetup> {
 const env:NodeJS.ProcessEnv={...process.env,MAC_BUTLER_DATA_DIR:dataDir};
 const {stdout}=await execute(process.execPath,[connectionScript(projectRoot,'host-setup.mjs'),...(checkDocuments?['--check-documents']:[])],{windowsHide:true,cwd:projectRoot,env,timeout:20000,maxBuffer:65536});
 return JSON.parse(stdout) as HostSetup;
}
export function capabilityReport(input:{setup:HostSetup;observed?:Partial<Record<DocumentTool,boolean>>;bridge:CodexBridgeStatus;applications:ApplicationInfo[];credentialConfigured:boolean;cloud:'online'|'offline'|'unconfigured';paint:boolean;checking?:boolean;connection?:CodexConnectionInfo}):HostCapabilitiesReport {
 const {setup,bridge}=input,codex=input.applications.find(a=>a.id==='codex'),zcode=input.applications.find(a=>a.id==='zcode');
 const tool=(id:DocumentTool)=>input.observed?.[id]??(setup.dependencies?.deferred?undefined:!!setup.dependencies?.[id]);
 const documents=tool('documents'),images=tool('layeredImages');
 const pendingDetail='首次使用时自动检测，也可在本机点「重新检测」。';
 const features:HostCapability[]=[
  {id:'office-collaboration-v3',name:'Word / Excel 实时 AI',state:documents===undefined?'needs-action':!documents?'unavailable':bridge.canSend?'available':'needs-action',detail:documents===undefined?pendingDetail:bridge.canSend?'支持当前草稿修改、只读分析及生成独立副本；Excel 每次最多 500 个单元格。':'接口已安装；连接可用的 Codex 会话后可使用实时修改、分析与副本。'},
  {id:'codex-history',name:'Codex 本机会话',state:codex?.localHistory?'available':'unavailable',detail:codex?.localHistory?'已发现当前用户的会话索引，可查看本机历史。':'当前用户尚无可读取的 Codex 会话索引。'},
  {id:'codex-send',name:'Codex 消息与任务同步',state:bridge.canSend?'available':setup.automatic.state==='prepared'?'needs-action':setup.installation.executable?'partial':'unavailable',detail:bridge.canSend?bridge.reason:setup.automatic.state==='prepared'?setup.automatic.message:setup.automatic.message+' '+bridge.reason},
  {id:'cloud',name:'腾讯云远程连接',state:input.cloud==='online'?'available':input.cloud==='offline'?'needs-action':'unavailable',detail:input.cloud==='online'?'公网入口已连回这台电脑。新设备需在「公网连接」中授权。':input.cloud==='offline'?'已保存接入配置，正在等待公网连接恢复。':'尚未绑定云端，请在「电脑接入」中填写地址和接入码。'},
  {id:'butler',name:'云舱 Cloustra',state:input.credentialConfigured?'partial':'needs-action',detail:input.credentialConfigured?'凭据已配置；模型服务能否响应会在实际使用时确认。':'尚未配置模型服务凭据。'},
  {id:'browser',name:'网页助手',state:input.credentialConfigured?'partial':'needs-action',detail:input.credentialConfigured?'模型凭据已配置；网页访问、浏览器和模型连接会在使用时验证。':'需要先配置 DeepSeek 模型服务。'},
  {id:'paint',name:'绘画与图片编辑',state:input.paint?'available':'unavailable',detail:input.paint?'编辑界面已安装，可在云舱中打开 PS。':'未找到已构建的编辑界面。'},
  {id:'documents',name:'文档预览与批注',state:documents===undefined?'needs-action':documents?'available':'unavailable',detail:documents===undefined?pendingDetail:documents?'本机 PDF 解析与生成验证通过；Office 格式需相应转换依赖。':'本机文档处理环境缺失或不可运行，暂不能预览和批注文档。'},
  {id:'layered-images',name:'图片图层处理',state:images===undefined?'needs-action':images?'partial':'unavailable',detail:images===undefined?pendingDetail:images?'图片运行环境验证通过；具体格式在打开时验证。':'本机图片处理环境缺失或不可运行。'},
  {id:'zcode',name:'ZCode 远程会话',state:zcode?.installed?'needs-action':'unavailable',detail:zcode?.installed?'已安装 ZCode；需从原应用取得官方远程链接并在云舱中配对。':'未发现本机 ZCode 安装。'},
 ];
 const reopen=setup.automatic.state==='prepared'&&bridge.reasonCode!=='connection-validation-failed'&&bridge.reasonCode!=='shared-connection-not-installed';
 const steps:SetupStep[]=[
  {id:'codex',label:'连接 Codex',state:bridge.canSend?'done':setup.installation.executable?'pending':'blocked',detail:bridge.reason,reasonCode:bridge.reasonCode,action:bridge.canSend||(setup.automatic.state==='manual'&&!setup.installation.desktop)?undefined:reopen?'open-codex':'repair-codex-connection'},
  {id:'model',label:'配置模型',state:input.credentialConfigured?'done':'pending',detail:input.credentialConfigured?'模型凭据已配置，响应会在实际使用时验证。':'请在本机配置 DeepSeek 模型凭据。',action:input.credentialConfigured?undefined:'configure-model'},
  {id:'browser',label:'网页研究',state:input.credentialConfigured?'optional':'blocked',detail:input.credentialConfigured?'模型已配置，浏览器与网页访问会在使用时验证。':'网页助手需要先配置模型。',action:input.credentialConfigured?undefined:'configure-model'},
  {id:'mobile',label:'手机 / iPad',state:'optional',detail:'可随时在本机配对，不影响本机使用。',action:'pair-mobile'},
  {id:'documents',label:'文档处理',state:documents===undefined?'pending':documents?'done':'blocked',detail:documents===undefined?pendingDetail:documents?'PDF 运行环境已验证，Office 格式需对应转换工具。':'文档运行环境缺失或不可运行。',action:documents===undefined||documents?undefined:'repair-documents'},
 ];
 const mac=input.connection?.mac;
 if(mac&&bridge.canSend&&(setup.installation.desktop||mac.manual)){
  const step=steps.find(s=>s.id==='codex')!,feature=features.find(f=>f.id==='codex-send')!;
  step.detail=feature.detail=mac.detail;
  if(mac.state!=='shared'||mac.manual){
   feature.state='partial';
   step.state='pending';
   step.action='open-codex';
  }
 }
 return {codexConnection:input.connection,platform:process.platform,observedAt:new Date().toISOString(),checking:!!input.checking,archivedConnections:setup.archived,features,readiness:{state:readinessState(steps),steps}};
}
export class HostCapabilities {
 private pending:Promise<HostSetup>|null=null;
 private checkingDocuments=false;
 // Per-host, in-memory evidence only. A worker may repair a previous failure
 // or reveal a missing runtime without waiting for a manual recheck.
 private observed:Partial<Record<DocumentTool,boolean>>={};
 readonly recordRuntime:RuntimeObserver=(id,available)=>{this.observed[id]=available;};
 constructor(private options:{projectRoot:string;dataDir:string;initial:HostSetup;checkDocuments?:()=>Promise<{documents:boolean;layeredImages:boolean}>;sharing?:CodexSharing;bridge:()=>Promise<CodexBridgeStatus>;applications:()=>ApplicationInfo[];credentialConfigured:boolean|(()=>boolean);cloudUrl:()=>string|undefined}){}
 installation(){return this.options.initial.installation;}
 async prepare(checkDocuments=false):Promise<HostSetup>{
  if(this.pending){
   if(!checkDocuments||this.checkingDocuments)return this.pending;
   await this.pending;
   return this.prepare(true);
  }
  this.checkingDocuments=checkDocuments;
  const verify=checkDocuments?this.options.checkDocuments:undefined;
  this.pending=prepareHostSetup(this.options.projectRoot,this.options.dataDir,checkDocuments&&!verify).then(async setup=>{
   if(verify)setup.dependencies=await verify();
   if(checkDocuments)this.observed={};
   // Keep a manual result until this host process restarts.
   const previous=this.options.initial.dependencies;
   if(setup.dependencies?.deferred&&previous&&!previous.deferred)setup.dependencies=previous;
   return setup;
  });
  try{this.options.initial=await this.pending;return this.options.initial;}catch(error){this.options.initial={...this.options.initial,automatic:{state:'needs-attention',message:'本次自动检测未完成，请检查本机连接配置和目录权限后重新检测。'}};throw error;}finally{this.pending=null;}
 }
 async manageCodex(action:CodexConnectionAction){
  if(!this.options.sharing)throw Object.assign(Error('本机暂不支持管理共享连接。'),{status:409});
  await this.options.sharing.run(action);
 }
 async repairCodexConnection(){
  if(process.platform!=='darwin')throw Object.assign(Error('此修复入口仅用于 macOS。'),{status:409});
  if(!this.options.sharing)throw Object.assign(Error('本机共享服务暂不可用。'),{status:409});
  const status=await this.options.sharing.connect(true);
  if(!status.canSend)throw Object.assign(Error(status.reason),{status:409});
 }
 async report():Promise<HostCapabilitiesReport>{
  const url=this.options.cloudUrl();let cloud:'online'|'offline'|'unconfigured'=url?'offline':'unconfigured';
  if(url){try{const r=await fetch(url.replace(/\/$/,'')+'/api/mobile/access',{redirect:'error',signal:AbortSignal.timeout(4000)});const v=await r.json();if(r.ok&&v.macOnline===true)cloud='online';}catch{}}
  const bridge=await this.options.bridge();
  const report=capabilityReport({setup:this.options.initial,observed:this.observed,bridge,connection:await this.options.sharing?.info(bridge.canSend),applications:this.options.applications(),credentialConfigured:typeof this.options.credentialConfigured==='function'?this.options.credentialConfigured():this.options.credentialConfigured,cloud,paint:existsSync(join(this.options.projectRoot,'dist/client/tools/photocraft/0.7.0-butler.4/index.html')),checking:!!this.pending});
  return report;
 }
}
