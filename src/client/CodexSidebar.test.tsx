import { expect,it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { SessionSummary } from '../shared/types';
import type { CodexSidebar } from '../shared/codex-sidebar';
import { CodexProjectTree,CodexRecentSessions,visibleProjectThreads } from './CodexSidebar';

const threads=Array.from({length:9},(_,i)=>({id:`thread-${i}`,title:`会话 ${i}`,cwd:'/project',provider:'codex',archived:false} as SessionSummary));
it('offers an independent new-conversation action beside every project including empty projects',()=>{
 const data:CodexSidebar={sections:[{id:'projects',name:'项目',kind:'projects',threads:[],projects:[{id:'a',name:'Alpha',rootPaths:['/a'],threads:[],count:0,source:'codex-project'},{id:'b',name:'Beta',rootPaths:['/b'],threads:[],count:0,source:'workspace-fallback'}]}],preferences:{grouping:'project',chatSort:'updated_at',projectSort:'updated_at',pinnedSort:'manual'},total:0,loaded:0,partial:false,observedAt:'now',source:'codex-local-state',note:''};
 const html=renderToStaticMarkup(<CodexProjectTree data={data} search="" selectedId={null} onSelect={()=>{}} creation={{online:true,cwd:'/unrelated',onCreated:()=>{},onChanged:()=>{}}}/>);
 expect(html).toContain('aria-label="在 Alpha 中新建会话"');expect(html).toContain('aria-label="在 Beta 中新建会话"');
 expect(html).not.toMatch(/<button[^>]*codex-project-heading[^>]*>(?:(?!<\/button>)[\s\S])*<button/);
});
it('shows task-running and completed-unread indicators in both project and recent session rows',()=>{
  const data:CodexSidebar={sections:[{id:'projects',name:'项目',kind:'projects',threads:[],projects:[{id:'p1',name:'Project',rootPaths:['/project'],threads:threads.slice(0,3),count:3,source:'codex-project'}]}],preferences:{grouping:'project',chatSort:'updated_at',projectSort:'updated_at',pinnedSort:'manual'},total:3,loaded:3,partial:false,observedAt:'now',source:'codex-local-state',note:''};
  const indicators={'thread-0':'running','thread-1':'unread'} as const;
  for(const html of [
    renderToStaticMarkup(<CodexProjectTree data={data} search="" selectedId="thread-2" onSelect={()=>{}} indicators={indicators}/>),
    renderToStaticMarkup(<CodexRecentSessions threads={threads.slice(0,3)} selectedId="thread-2" onSelect={()=>{}} indicators={indicators}/>),
  ]){
    expect(html).toContain('aria-label="运行中"');
    expect(html).toContain('aria-label="任务已完成，未查看"');
    expect(html.match(/class="session-running-badge"/g)).toHaveLength(1);
    expect(html.match(/class="session-unread-dot"/g)).toHaveLength(1);
    expect(html).toContain('>运行中</span>');
  }
});
it('keeps the selected older conversation visible without losing the original order',()=>{
  expect(visibleProjectThreads(threads,false,'thread-8','').map(t=>t.id)).toEqual(['thread-0','thread-1','thread-2','thread-3','thread-4','thread-8']);
  expect(visibleProjectThreads(threads,false,'thread-8','查询')).toHaveLength(9);
  expect(visibleProjectThreads(threads,true,null,'')).toHaveLength(9);
});
it('preserves distinct original project identities even when display names match',()=>{
  const data:CodexSidebar={sections:[{id:'projects',name:'项目',kind:'projects',threads:[],projects:[{id:'p1',name:'same',rootPaths:['/first/same'],threads:[threads[0]],count:1,source:'codex-project'},{id:'p2',name:'same',rootPaths:['/second/same'],threads:[threads[1]],count:1,source:'codex-project'}]}],preferences:{grouping:'project',chatSort:'updated_at',projectSort:'updated_at',pinnedSort:'manual'},total:2,loaded:2,partial:false,observedAt:'now',source:'codex-local-state',note:'fixture'};
  const html=renderToStaticMarkup(<CodexProjectTree data={data} search="" selectedId="thread-1" onSelect={()=>{}}/>);
  expect(html).toContain('/first/same');expect(html).toContain('/second/same');
  expect(html.match(/aria-label="项目 same"/g)).toHaveLength(2);
  expect(html).toContain('aria-current="page"');
  expect(html).toContain('会话 0');expect(html).toContain('会话 1');
});
it('shows pending counts before task indicators in recent and project rows, including idle sessions',()=>{
 const pending=threads.slice(0,3).map((thread,i)=>({...thread,pendingInteractionCount:[3,0,101][i]}));
 const data:CodexSidebar={sections:[{id:'projects',name:'项目',kind:'projects',threads:[],projects:[{id:'p',name:'Project',rootPaths:['/project'],threads:pending,count:3,source:'codex-project'}]}],preferences:{grouping:'project',chatSort:'updated_at',projectSort:'updated_at',pinnedSort:'manual'},total:3,loaded:3,partial:false,observedAt:'now',source:'codex-local-state',note:''};
 for(const html of [renderToStaticMarkup(<CodexProjectTree data={data} search="" selectedId={null} onSelect={()=>{}} indicators={{'thread-0':'running'}}/>),renderToStaticMarkup(<CodexRecentSessions threads={pending} selectedId={null} onSelect={()=>{}} indicators={{'thread-0':'running'}}/>)]){
  expect(html).toContain('aria-label="3 项待你处理"');expect(html).toContain('aria-label="101 项待你处理"');expect(html).toContain('99+');
  expect(html).not.toContain('aria-label="0 项待你处理"');expect(html.indexOf('3 项待你处理')).toBeLessThan(html.indexOf('aria-label="运行中"'));
 }
});
