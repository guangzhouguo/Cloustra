import {afterEach,expect,it,vi} from 'vitest';
import {renderLazyMarkup} from './helpers/render-lazy-markup';
vi.mock('../src/client/town/TownWorkspace',()=>({TownWorkspace:()=>null}));
import {App} from '../src/client/App';
import {offlineSession,rememberOfflineSession} from '../src/client/cloud-session';
import {CodexDrafts} from '../src/client/codex-sync';
vi.mock('react-dom',async original=>({...await original<typeof import('react-dom')>(),createPortal:(children:unknown)=>children}));
const state=vi.hoisted(()=>({threadId:'01a12024-5c7c-7f71-acc6-6c3019bc917c'}));
vi.mock('../src/client/MobileAccess',async original=>({...await original<typeof import('../src/client/MobileAccess')>(),MobileAccessGate:({children}:{children:unknown})=>children,useMobileAccess:()=>({mode:'public',paired:true,enabled:false,cloudInbox:true,macOnline:false})}));
vi.mock('../src/client/CloudSession',async original=>({...await original<typeof import('../src/client/CloudSession')>(),CloudSessionProvider:({children}:{children:unknown})=>children,useCloudSession:()=>({enabled:true,offline:true,error:'',post:vi.fn(),refresh:vi.fn(),state:{macOnline:false,canExecute:false,csrfToken:'test',threads:[{id:state.threadId,title:'原来的会话'}],messages:[{requestId:'test',threadId:state.threadId,text:'开机后继续工作',status:'waiting',createdAt:100000,updatedAt:100000,detail:null}]}})}));
vi.mock('../src/client/hooks',async original=>({...await original<typeof import('../src/client/hooks')>(),useService:()=>({data:null,error:'offline',loading:false,connected:false,online:true,refresh:vi.fn()})}));
function stubPhone(value:{location:object;[key:string]:unknown}){
 const phone={addEventListener:vi.fn(),removeEventListener:vi.fn(),...value,matchMedia:()=>({matches:false}),get parent():object{return this;}};
 vi.stubGlobal('history',value.history??{state:null});
 vi.stubGlobal('document',{createElement:()=>({}),addEventListener:vi.fn(),removeEventListener:vi.fn()});
 vi.stubGlobal('window',phone);vi.stubGlobal('location',phone.location);
}
afterEach(()=>{vi.unstubAllGlobals();vi.restoreAllMocks();});
it('keeps an explicitly empty App catalog authoritative over older cloud and native selections while offline',async ()=>{
 const directory={projects:[],sessions:[],observedAt:'2026-10-26',sync:{available:false,note:'App 目录'},capabilities:{projectRemoval:true,selectiveImport:true},importState:{completed:true}};
 stubPhone({location:{search:'?app=codex',hash:'',pathname:'/'},history:{state:null,replaceState:vi.fn()},sessionStorage:{getItem:(key:string)=>key==='butler:last-session:codex'?state.threadId:null},localStorage:{getItem:(key:string)=>key==='butler:workspace-directory'?JSON.stringify(directory):null}});
 const html=(await renderLazyMarkup(<App/>)).replace(/<!--[^>]*-->/g,'');
 expect(html).not.toContain('给 Codex 会话 原来的会话 发送消息');expect(html).not.toContain('开机后继续工作');expect(html).toContain('导入 Agent 项目／会话');
});
it('defers source settings to the owning UW window while the main composer stays compact',async ()=>{
 stubPhone({location:{search:'?app=codex',hash:'',pathname:'/'},history:{state:null,replaceState:vi.fn()},sessionStorage:{getItem:(key:string)=>key==='butler:last-session:codex'?state.threadId:null},localStorage:{getItem:()=>null}});
 const html=(await renderLazyMarkup(<App/>)).replace(/<!--[^>]*-->/g,'');
 const composer=html.match(/<section class="codex-composer-wrap"[\s\S]*?<\/section>/)?.[0];
 expect(composer).toBeTruthy();expect(composer).not.toContain('aria-label="思考强度"');
 expect(html).not.toContain('class="uw-settings-pane"');
 expect(html).not.toContain('aria-label="Agent"');expect(html).not.toContain('aria-label="协作处理方式"');
 const sidebarHead=html.slice(html.indexOf('class="source-sidebar-head"'),html.indexOf('class="sidebar-divider"',html.indexOf('class="source-sidebar-head"')));
 expect(sidebarHead).toContain('Codex 账户与额度设置');
});
it('keeps existing cloud receipts visible but blocks new App messages while the host is offline',async ()=>{
 stubPhone({location:{search:'?app=codex',hash:'',pathname:'/'},history:{state:null,replaceState:vi.fn()},sessionStorage:{getItem:(key:string)=>key==='butler:last-session:codex'?state.threadId:null},localStorage:{getItem:()=>null}});
 const get=CodexDrafts.prototype.get;
 vi.spyOn(CodexDrafts.prototype,'get').mockImplementation(function(this:CodexDrafts,id:string){return {...get.call(this,id),text:'新的工作'};});
 const html=(await renderLazyMarkup(<App/>)).replace(/<!--[^>]*-->/g,'');
 const sendButton=html.match(/<button[^>]*class="[^"]*codex-send-button[^>]*>/)?.[0];
 expect(sendButton).toBeTruthy();expect(sendButton).toContain('disabled');
 expect(html).toContain('原来的会话');expect(html).toContain('给 Codex 会话 原来的会话 发送消息');
 expect(html).toContain('离线 · Offline');expect(html).toContain('开机后继续工作');expect(html).toContain('等待主机上线接收');
 expect(html).not.toMatch(/class="message user(?:\s[^"]*)?"/);
 expect(html.indexOf('开机后继续工作')).toBeGreaterThan(html.indexOf('codex-inline-queue-host'));
 expect(html.indexOf('开机后继续工作')).toBeLessThan(html.indexOf('codex-composer-wrap'));
 expect(html).not.toContain('云端留言');expect(html).not.toContain('cloud-inbox-entry');expect(html).not.toContain('正在检查 Codex 原会话连接');
});

it('shows saved history and session selection in a new tab while the computer is off',async()=>{
 const values=new Map<string,string>();const storage={getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>values.set(key,value)};
 stubPhone({location:{search:'',hash:'',pathname:'/'},history:{state:null,replaceState:vi.fn()},sessionStorage:{getItem:()=>null},localStorage:storage});
 const detail=offlineSession({id:state.threadId,title:'之前读过的讨论'});detail.session.stateSource='native';detail.items=[{id:'reply',role:'assistant',kind:'message',text:'这段内容在电脑离线后仍应保留。',timestamp:null}];
 await rememberOfflineSession(detail);
 const html=(await renderLazyMarkup(<App/>)).replace(/<!--[^>]*-->/g,'');
 expect(html).toContain('这段内容在电脑离线后仍应保留。');expect(html).toContain('离线 · Offline');expect(html).not.toContain('电脑离线，显示此浏览器已保存的会话内容');
 expect(html).toContain('codex-inline-queue-host');
 for(const header of html.matchAll(/<header class="topbar">([\s\S]*?)<\/header>/g))expect(header[1]).not.toContain('Magic Space');
});

it('allows drafting and selecting images during reconnect without stacking transport errors',async ()=>{
 stubPhone({location:{search:'?app=codex',hash:'',pathname:'/'},history:{state:null,replaceState:vi.fn()},sessionStorage:{getItem:()=>state.threadId},localStorage:{getItem:()=>null}});
 const html=(await renderLazyMarkup(<App/>)).replace(/<!--[^>]*-->/g,'');
 const input=html.match(/<textarea[^>]*aria-label="给 Codex[^>]*>/)?.[0];
 expect(input).toBeTruthy();expect(input).not.toMatch(/disabled|readonly/);
 for(const label of ['添加图片或文件','粘贴图片']){
   const button=html.match(new RegExp('<button[^>]*aria-label="'+label+'"[^>]*>'))?.[0];
   expect(button).toBeTruthy();expect(button).not.toContain('disabled');
 }
 expect(html).not.toContain('文件到 M');expect(html).not.toContain('选择加入 M 的文件');
 expect(html).not.toContain('发送记录暂不可用');expect(html).not.toContain('队列同步暂不可用');
});
