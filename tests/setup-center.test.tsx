import {expect,it,vi} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import {SetupCenter,SetupInstructions,shouldShowSetup,setupComplete,completeSetup} from '../src/client/SetupCenter';
import {changeInterfaceLanguage,uiText} from '../src/client/language';
import type {HostCapabilitiesReport} from '../src/shared/host-capabilities';
const access=vi.hoisted(()=>({mode:'local'}));
vi.mock('../src/client/MobileAccess',()=>({useMobileAccess:()=>access,MobileAccessSettings:()=>null}));
const report:HostCapabilitiesReport={observedAt:'',checking:false,archivedConnections:0,features:[],readiness:{state:'needs-setup',steps:[
 {id:'codex',label:'连接 Codex',state:'pending',detail:'未经过入口',reasonCode:'relay-not-started',action:'open-codex'},
 {id:'model',label:'配置模型',state:'pending',detail:'请在本机配置 DeepSeek 模型凭据。',action:'configure-model'},
 {id:'documents',label:'文档环境',state:'blocked',detail:'缺少文档依赖',action:'repair-documents'},
 {id:'mobile',label:'手机 / iPad',state:'optional',detail:'可跳过',action:'pair-mobile'},
]}};
it('shows specific actions and explains a desktop not launched through the installed relay',()=>{
 access.mode='local';const html=renderToStaticMarkup(<SetupCenter report={report} onFinish={()=>{}}/>);
 expect(html).not.toMatch(/手机|iPad|data-setup-step="mobile"|按需要准备文档环境/);
 expect(html).toContain('设置 → 云舱模型');expect(html).not.toContain('请在本机配置');
 expect(html).toContain('打开 Codex');expect(html).toContain('本次 Codex 可能没有通过共享入口启动');expect(html).toContain('稍后设置');expect(html).toContain('配置模型');expect(html).toContain('检查文档环境');expect(html).toContain('缺少文档依赖');
});
it('offers no local mutations on a paired remote device',()=>{
 access.mode='public';const html=renderToStaticMarkup(<SetupCenter report={report} onFinish={()=>{}}/>);
 expect(html).toContain('设置 → 云舱模型');expect(html).not.toContain('请在本机配置');
 expect(html).toContain('请在主机上完成');expect(html).not.toContain('>打开 Codex</button>');expect(html).not.toContain('>配置模型</button>');
});
it('skips setup for deep links and remembers explicit dismissal even with restricted storage',()=>{
 expect(shouldShowSetup('',true,false)).toBe(true);
 for(const query of ['?app=codex','?app=paint','?inbox=1'])expect(shouldShowSetup(query,true,false)).toBe(false);
 expect(shouldShowSetup('',false,false)).toBe(false);
 const values=new Map<string,string>(),storage={getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>{values.set(key,value);}};
 completeSetup(storage);expect(setupComplete(storage)).toBe(true);expect(shouldShowSetup('',true,setupComplete(storage))).toBe(false);
 expect(()=>completeSetup({setItem:()=>{throw Error('denied');}})).not.toThrow();
});

it.each(['linux','darwin','win32',undefined])('explains automatic document setup and optional Office conversion on %s',async platform=>{
 const model=renderToStaticMarkup(<SetupInstructions action="configure-model" platform={platform}/>);
 expect(model).toContain('设置 → 云舱模型');expect(model).toContain('同一账号只需填写一次');
 expect(model).not.toMatch(/DEEPSEEK_API_KEY|deepseek-api-key|环境变量|密钥文件|钥匙串访问|SYSTEM|600|重启/);
 vi.stubGlobal('document',{documentElement:{}});
 try{
  for(const language of ['zh-CN','en']){
   await changeInterfaceLanguage(language);
   const documents=renderToStaticMarkup(<SetupInstructions action="repair-documents" platform={platform}/>);
   expect(documents).not.toMatch(/<code>|setup-documents|\.sh|npm run|Contents\/Resources|安装脚本/);
   expect(documents).toContain('PDF');
   expect(documents).toMatch(language==='en'?/automatically/i:/自动/);
   expect(documents).toContain(language==='en'?'Check again':'重新检测');
   if(platform==='darwin'){
    expect(documents).not.toMatch(/内置|built.in/i);
    expect(documents).toMatch(language==='en'?/Mac.*download.*online/i:/Mac 开发版.*下载.*联网/);
   }else expect(documents).not.toMatch(/Mac|下载|download/i);
   expect(documents).toContain(language==='en'?'App Center → Manage apps → Office components':'应用中心 → 管理应用 → 办公组件');
   expect(documents).toContain('LibreOffice');
   expect(documents.includes('LibreOfficeKit')).toBe(platform==='darwin');
   if(language==='en')expect(documents).not.toMatch(/[\u4e00-\u9fff]/);
  }
 }finally{
  await changeInterfaceLanguage('zh-CN');
  vi.unstubAllGlobals();
 }
});

it('translates the host notice when automatic setup delays a preview',async()=>{
 vi.stubGlobal('document',{documentElement:{}});
 try{
  const notice='文档组件正在自动准备，请稍后重新打开预览。';
  expect(uiText(notice)).toBe(notice);
  await changeInterfaceLanguage('en');
  expect(uiText(notice)).toMatch(/document tools.*reopen the preview/i);
 }finally{
  await changeInterfaceLanguage('zh-CN');
  vi.unstubAllGlobals();
 }
});

type MacConnection=NonNullable<NonNullable<HostCapabilitiesReport['codexConnection']>['mac']>;
function macSetup(mac:MacConnection,mode='local'){
 access.mode=mode;
 const ready=mac.hostConnected&&mac.state==='shared'&&!mac.manual;
 const info:HostCapabilitiesReport={...report,platform:'darwin',
  codexConnection:{desktop:ready?'shared':'unconfirmed',canOpen:false,menu:'unsupported',mac},
  readiness:{state:ready?'ready':'partial',steps:[{id:'codex',label:'连接 Codex',state:ready?'done':'pending',
   detail:mac.hostConnected?mac.detail:'未找到本机 Codex 服务。',action:'open-codex'}]},
 };
 return renderToStaticMarkup(<SetupCenter report={info} onFinish={()=>{}}/>);
}

const sharingHint='如需与 ChatGPT 共用会话，请在任务结束后退出 ChatGPT，再从云舱打开 Codex。';
it.each(['closed','separate','sidecar','unknown'] as const)('shows a ready Mac host and optional sharing instructions for a %s desktop',state=>{
 const detail='ChatGPT 和云舱尚未连到同一个 Codex 服务。';
 const html=macSetup({hostConnected:true,state,detail,manual:false});
 expect(html).toContain('>已就绪</span>');
 expect(html).toContain('Codex 已连接');
 expect(html.split(sharingHint)).toHaveLength(2);
 expect(html).not.toContain(detail);
 expect(html).not.toContain('Codex 与 ChatGPT 已共用会话');
 expect(html).toContain('>打开 Codex</button>');
});

it('shows confirmed Mac sharing once and retains a manual migration warning on a paired device',()=>{
 const detail='已与 ChatGPT 直连同一服务';
 const html=macSetup({hostConnected:true,state:'shared',detail,manual:false});
 expect(html).toContain('>已就绪</span>');
 expect(html.split('Codex 与 ChatGPT 已共用会话')).toHaveLength(2);
 expect(html).not.toContain(sharingHint);
 const remote=macSetup({hostConnected:true,state:'shared',detail:detail+'。请在本机检查登录项。',manual:true},'public');
 expect(remote).toContain('Codex 与 ChatGPT 已共用会话');
 expect(remote).toContain('请在本机检查登录项。');
 expect(remote).not.toContain('>打开 Codex</button>');
 expect(remote).not.toContain('>重新连接</button>');
});

it('keeps the Mac host failure visible and makes no sharing claim when disconnected',()=>{
 const html=macSetup({hostConnected:false,state:'unknown',detail:'暂时无法核实 ChatGPT 的连接。',manual:false});
 expect(html).toContain('未找到本机 Codex 服务。');
 expect(html).toContain('Codex 未连接');
 expect(html).not.toContain('>已就绪</span>');
 expect(html).not.toContain(sharingHint);
});

it('localizes all three Mac connection states on a paired device without relying on server wording',async()=>{
 vi.stubGlobal('document',{documentElement:{}});
 try{
  await changeInterfaceLanguage('en');
  for(const [hostConnected,state,label] of [
   [false,'unknown','Codex disconnected'],
   [true,'separate','Codex connected'],
   [true,'shared','Codex and ChatGPT are sharing sessions'],
  ] as const){
   const html=macSetup({hostConnected,state,detail:'主机返回的中文说明',manual:false},'public');
   expect(html).toContain(label);
   expect(html.includes('>Ready</span>')).toBe(hostConnected);
   expect(html.includes('To share sessions with ChatGPT, quit ChatGPT after your tasks finish, then open Codex from Cloustra.')).toBe(state==='separate');
   expect(html).not.toMatch(/主机返回的中文说明|未找到本机 Codex 服务|>Open Codex<|>Reconnect</);
  }
 }finally{
  await changeInterfaceLanguage('zh-CN');
  vi.unstubAllGlobals();
 }
});
