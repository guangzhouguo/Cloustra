import {afterEach,expect,it,vi} from 'vitest';
const read=vi.hoisted(()=>vi.fn());
vi.mock('../src/client/api',async original=>({...await original<typeof import('../src/client/api')>(),apiGet:read}));
import {createToolWindowSources} from '../src/client/tool-window-sources';
const a='11111111-1111-4111-8111-111111111111',b='22222222-2222-4222-8222-222222222222',p='33333333-3333-4333-8333-333333333333';
const owner=(id=a)=>({computerBase:'',threadId:id,sessionTitle:'回退标题'});
const project={id:p,name:'fixture',roots:[],nativeProjectId:null};
const session=(id:string,title:string)=>({id,projectId:p,title,cwd:'',nativeThreadId:id,agent:'codex',collaboration:'no_execute',archived:false,updatedAt:'',summary:null});
afterEach(()=>{vi.unstubAllGlobals();read.mockReset();});
it('releases visited source histories after registration and open-window consumers finish',()=>{
 vi.stubGlobal('window',new EventTarget());const sources=createToolWindowSources() as any;
 for(let n=0;n<40;n++){const current=owner('session-'+n),release=sources.register(current,{detail:{items:[{text:'large-history-'+n}]}});expect(sources.getSeed(current)).not.toBeNull();release();expect(sources.getSeed(current)).toBeNull();}
 const current=owner(),release=sources.register(current,{detail:{items:[]}}),releaseWindow=sources.retain(current);release();expect(sources.getSeed(current)).not.toBeNull();releaseWindow();expect(sources.getSeed(current)).toBeNull();
 for(let n=0;n<300;n++)sources.remember({...owner('title-'+n),sessionTitle:'缓存标题 '+n});expect(sources.get(owner('title-0')).title).toBe('回退标题');sources.dispose();
});
it('reads all directory pages and marks transport failure unavailable without treating unsupported hosts as disconnected',async()=>{
 const win=new EventTarget();vi.stubGlobal('window',win);const sources=createToolWindowSources();
 read.mockImplementation(async(path:string)=>{if(path==='/api/codex-server')throw Object.assign(new Error('unsupported'),{status:404});return {projects:path.includes('cursor=')?[]:[project],sessions:[session(path.includes('cursor=')?b:a,path.includes('cursor=')?'第二页会话':'第一页会话')],sync:{available:true,note:''},observedAt:'',page:{totalProjects:1,totalSessions:2,nextCursor:path.includes('cursor=')?null:'next'}};});
 const stop=sources.watch(owner(b));await vi.waitFor(()=>expect(sources.get(owner(b)).title).toBe('第二页会话'));expect(read.mock.calls.some(([path])=>path.includes('cursor=next'))).toBe(true);
 read.mockRejectedValue(Object.assign(new Error('unsupported'),{status:404}));win.dispatchEvent(new Event('focus'));await vi.waitFor(()=>expect(read.mock.calls.filter(([path])=>path!=='/api/codex-server').length).toBe(3));expect(sources.get(owner(b)).unavailable).toBe(false);await new Promise(resolve=>setTimeout(resolve,0));
 read.mockRejectedValue(new Error('network unavailable'));win.dispatchEvent(new Event('focus'));await vi.waitFor(()=>expect(sources.get(owner(b)).unavailable).toBe(true));stop();sources.dispose();
});
it('keeps Server Magic Space editable when its session is absent from the desktop directory',async()=>{
 vi.stubGlobal('window',new EventTarget());
 read.mockImplementation(async(path:string)=>{if(path==='/api/codex-server')return {sessions:[{id:a,title:'Server files',state:'idle'}]};throw new Error('Desktop unavailable');});
 const sources=createToolWindowSources(),stop=sources.watch(owner());
 try{await vi.waitFor(()=>expect(sources.get(owner())).toMatchObject({title:'Server files',unavailable:false}));expect(read.mock.calls.every(([path])=>path==='/api/codex-server')).toBe(true);}finally{stop();sources.dispose();}
});
