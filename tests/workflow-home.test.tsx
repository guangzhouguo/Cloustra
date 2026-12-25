import {expect,it,vi} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import {WorkflowHomeView} from '../src/client/WorkflowHome';
import type {HostCapabilitiesReport} from '../src/shared/host-capabilities';
vi.mock('../src/client/Computers',()=>({ComputerPicker:()=>null}));
vi.mock('../src/client/MobileAccess',()=>({useMobileAccess:()=>({mode:'local'}),MobileAccessSettings:()=>null,safeMobileUrl:(value:string)=>value}));
const actions={onContinue:()=>{},onResearch:()=>{},onOrchestration:()=>{},onFiles:()=>{},onMobile:()=>{},onSetup:()=>{}};
it('offers all five paths while retaining history access before a live bridge exists',()=>{
 const report:HostCapabilitiesReport={observedAt:'',checking:false,archivedConnections:0,features:[],readiness:{state:'needs-setup',steps:[{id:'codex',label:'连接 Codex',state:'pending',detail:'尚未配置',action:'repair-codex-connection'}]}};
 const html=renderToStaticMarkup(<WorkflowHomeView {...actions} report={report} recent={[]} mobileStatus="尚未配对"/>);
 for(const text of ['继续 Codex 会话','研究一个网页主题','处理或批注文件','在手机 / iPad 继续','多 Agent 协作','打开多 Agent 协作','安装/修复 Codex 连接','查看会话历史','选择 Codex 会话'])expect(html).toContain(text);
 expect(html).toContain('disabled="">打开网页助手');expect(html).toContain('还没有最近会话');expect(html).not.toContain('核心功能已准备好');
});
it('uses the previous host feature projection instead of pretending readiness is known',()=>{
 const report:HostCapabilitiesReport={observedAt:'',checking:false,archivedConnections:0,features:[{id:'codex-send',name:'Codex',state:'available',detail:'verified'},{id:'butler',name:'model',state:'partial',detail:'configured'},{id:'documents',name:'docs',state:'available',detail:'verified'}]};
 const html=renderToStaticMarkup(<WorkflowHomeView {...actions} report={report} recent={[]} mobileStatus="已配对"/>);
 expect(html).toContain('核心功能已准备好');expect(html).not.toContain('>继续原会话</button>');expect(html).toContain('查看会话历史');
});
