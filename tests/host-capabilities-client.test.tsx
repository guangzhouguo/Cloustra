import {describe,it,expect,vi} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import {SetupCenter} from '../src/client/SetupCenter.js';
vi.mock('../src/client/MobileAccess',()=>({useMobileAccess:()=>({mode:'local'})}));
describe('host capability UI',()=>{
 it('keeps the manual controls on a ready Codex card and separates desktop evidence from server status',()=>{
  const html=renderToStaticMarkup(<SetupCenter onFinish={()=>{}} report={{platform:'linux',observedAt:'',archivedConnections:0,checking:false,features:[],
   codexConnection:{desktop:'unconfirmed',menu:'available',canOpen:true},
   readiness:{state:'ready',steps:[{id:'codex',label:'连接 Codex',state:'done',detail:'已连接'}]}}}/>);
  expect(html).toContain('重新连接');expect(html).toContain('打开 ChatGPT');expect(html).toContain('未确认共享');
  expect(html).toContain('自动共享');expect(html).not.toContain('已与 ChatGPT 共享');
 });
 it('shows a detecting state before any capability evidence arrives',()=>{
  const html=renderToStaticMarkup(<SetupCenter/>);
  expect(html).toContain('就绪中心');expect(html).toContain('正在检查本机…');expect(html).toContain('重新检测');
  expect(html).not.toMatch(/Codex 已连接|稍后设置|进入工作台/);
 });
});
