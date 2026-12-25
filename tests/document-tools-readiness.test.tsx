import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import type {HostCapabilitiesReport} from '../src/shared/host-capabilities';
import {applicationAvailability} from '../src/client/application-center/application-status';
import {ApplicationEnvironment} from '../src/client/application-center/ApplicationEnvironment';
import {MarketSessionFiles} from '../src/client/application-center/MarketSessionFiles';
import {applicationRegistry} from '../src/client/application-center/catalog';
import {ToolWindowsProvider} from '../src/client/ToolWindows';
import {WorkflowHomeView} from '../src/client/WorkflowHome';
import {SetupCenter} from '../src/client/SetupCenter';
import {applyViewLanguage} from '../src/client/language';

vi.mock('../src/client/Computers',()=>({ComputerPicker:()=>null}));
vi.mock('../src/client/workspace-directory-client',()=>({useSharedWorkspaceDirectory:()=>({})}));
vi.mock('../src/client/MobileAccess',()=>({useMobileAccess:()=>({mode:'local'}),MobileAccessSettings:()=>null,safeMobileUrl:(value:string)=>value}));
vi.mock('../src/client/host-readiness',()=>({useHostReadiness:()=>({report}),useHostReadinessActivity:()=>{}}));
const noop=()=>{};
const detail='首次使用时自动检测，也可在本机点「重新检测」。';
let report:HostCapabilitiesReport;
function picker(){
 const pdf=applicationRegistry.get('pdf')!;
 return renderToStaticMarkup(<ToolWindowsProvider><MarketSessionFiles selected={pdf} applications={[pdf]} ready active onSelect={noop} onBack={noop} onSetup={noop}/></ToolWindowsProvider>);
}
beforeEach(()=>{vi.stubGlobal('document',{documentElement:{}});});
afterEach(async()=>{await applyViewLanguage('zh-CN');vi.unstubAllGlobals();});
it.each(['pending','optional'] as const)('offers files without a setup warning during a deferred check (%s)',async state=>{
 report={observedAt:'',checking:false,archivedConnections:0,
  features:['documents','office-collaboration-v3'].map(id=>({id,name:id,state:'needs-action',detail})),
  readiness:{state:'ready',steps:[{id:'documents',label:'文档处理',state,detail}]}};
 for(const id of ['word','excel','pdf','script'])expect(applicationAvailability(id,true,report).state).toBe('unknown');
 for(const language of ['zh-CN','en'] as const){
  await applyViewLanguage(language);
  const workflow=renderToStaticMarkup(<WorkflowHomeView report={report} recent={[]} mobileStatus="" onContinue={noop} onResearch={noop} onOrchestration={noop} onFiles={noop} onMobile={noop} onSetup={noop}/>);
  expect(workflow).toContain(language==='en'?'Checked on use':'使用时验证');
  expect(workflow).not.toMatch(/待准备文档环境|Document setup needed/);
  expect(picker()).not.toMatch(/准备文档环境|Set up document tools/);
  for(const panel of [<SetupCenter key="setup" report={report}/>,<ApplicationEnvironment key="apps" report={report} onRefresh={noop}/>]){
   const html=renderToStaticMarkup(panel);
   expect(html).not.toMatch(/可稍后|Can wait|Set up later|待设置/);
   expect(html).toContain(language==='en'?'Checked automatically on first use':detail);
   if(language==='en')expect(html).not.toContain(detail);
  }
 }
});
it('retains the setup action for failed checks and legacy hosts requesting action',()=>{
 for(const state of ['unavailable','needs-action'] as const){
  report={observedAt:'',checking:false,archivedConnections:0,features:[{id:'documents',name:'docs',state,detail:'缺少文档依赖'}]};
  expect(applicationAvailability('pdf',true,report).state).toBe('setup');
  expect(picker()).toContain('检查文档环境');
 }
});
