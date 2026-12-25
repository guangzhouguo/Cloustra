import {afterEach,expect,it,vi} from 'vitest';
import {renderLazyMarkup} from './helpers/render-lazy-markup';
import type {ReactNode} from 'react';
const state=vi.hoisted(()=>({snapshot:{preference:'direct',state:'ready',version:'direct-business-v2',capabilities:{json:true,files:true,events:true,access:true,verification:true},generation:1,reason:''} as any}));
vi.mock('../src/client/MobileAccess',()=>({MobileAccessGate:({children}:{children:ReactNode})=>children,useMobileAccess:()=>({mode:'public'})}));
// This shell contract runs after legacy access has been confirmed. The account
// gate's pre-authentication behavior is covered separately.
vi.mock('../src/client/AccountDevices',()=>({AccountWorkspaceGate:({children}:{children:ReactNode})=>children,AccountDevices:()=>null,useAccountDevices:()=>null}));
vi.mock('../src/client/CloudSession',()=>({CloudSessionProvider:({children}:{children:ReactNode})=>children,useCloudSession:()=>({enabled:false})}));
vi.mock('../src/client/hooks',()=>({useService:()=>({data:{applications:[]},online:true,connected:true})}));
vi.mock('../src/client/ButlerWorkspace',()=>({ButlerWorkspace:()=> <span>butler-host</span>}));
vi.mock('../src/client/ApplicationWorkspace',()=>({ApplicationWorkspace:({app}:{app:string})=><span>{app}-host</span>}));
vi.mock('../src/client/MultiAgentWorkbench',()=>({MultiAgentWorkbench:()=> <span>multi-agent-host</span>}));
vi.mock('../src/client/PaintWorkspace',()=>({PaintWorkspace:()=> <span>paint-host</span>}));
vi.mock('../src/client/Computers',()=>({ComputerPicker:()=>null}));
vi.mock('../src/client/DeveloperSettings',()=>({DeveloperPreviewNotice:()=>null}));
vi.mock('../src/client/api',async original=>({...await original<typeof import('../src/client/api')>(),directSelected:()=>false,getDirectController:()=>({snapshot:state.snapshot,subscribe:()=>()=>{}})}));
vi.mock('../src/client/remote-transport',()=>({getRemoteTransfers:()=>[],subscribeRemoteTransfers:()=>()=>{}}));
vi.mock('react-dom',async original=>({...await original<typeof import('react-dom')>(),createPortal:(children:ReactNode)=>children}));
vi.mock('../src/client/town/TownWorkspace',()=>({TownWorkspace:()=>null}));
import {App} from '../src/client/App';
afterEach(()=>vi.unstubAllGlobals());
it.each(['butler','codex','zcode','paint'])('actual App shell keeps the global selector visible for %s',async app=>{
 vi.stubGlobal('document',{createElement:()=>({})});
 vi.stubGlobal('window',{location:{search:`?app=${app}`,pathname:'/computers/11111111-1111-4111-8111-111111111111'}});
 vi.stubGlobal('location',window.location);vi.stubGlobal('history',{state:null});
 const html=(await renderLazyMarkup(<App/>)).replace(/<!--[^>]*-->/g,'');
 expect(html.match(/aria-label="全局连接方式"/g)).toHaveLength(1);
 if(app==='codex'){expect(html.match(/<span>codex-host<\/span>/g)).toHaveLength(1);}
 else expect(html).toContain(`<div class="workspace-host"><span>${app}-host</span></div>`);
 expect(html.match(/class="workspace-host" hidden=""/g)).toHaveLength(app==='codex'?5:4);
 expect(html.indexOf('aria-label="全局连接方式"')).toBeLessThan(html.indexOf('class="workspace-host"'));
 expect(html).toContain('消息、文件、M、绘画与网页助手使用直连');
});
it('the rendered shell wording refuses a partial host capability claim',async ()=>{
 vi.stubGlobal('document',{createElement:()=>({})});
 vi.stubGlobal('window',{location:{search:'?app=paint',pathname:'/'}});
 state.snapshot={...state.snapshot,capabilities:{...state.snapshot.capabilities,files:false}};
 vi.stubGlobal('location',window.location);vi.stubGlobal('history',{state:null});
 const html=(await renderLazyMarkup(<App/>)).replace(/<!--[^>]*-->/g,'');expect(html).toContain('缺少部分直连能力（文件）');expect(html).not.toContain('消息、文件、M、绘画与网页助手使用直连');
});
