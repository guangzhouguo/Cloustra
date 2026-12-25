import {it,expect} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import {AgentChoice,CollaborationChoice,validateAgentSettings,submitAgentSettings,createAgentSettingsReader} from '../src/client/AgentSessionSettings';
import {CodexSessionSettingsFields} from '../src/client/CodexSessionSettings';
import type {AgentSessionSettings} from '../src/shared/agent-workspace';

const view:AgentSessionSettings={threadId:'thread-a',sessionId:'app-session',projectId:'app-project',title:'讨论',agent:'codex',collaboration:'execute_wait_reply',revision:1,collaborationConnected:false,agents:[{id:'codex',name:'Codex',available:true},{id:'zcode',name:'ZCode',available:false,reason:'尚未接入执行接口'}]};
it('groups GPT above its mode without changing the native adapter identity',()=>{
 const html=renderToStaticMarkup(<CodexSessionSettingsFields view={null} fresh={false} online archived={false} busy={false} onChange={()=>{}}
   showGptMode
   leadingFields={<AgentChoice view={view} disabled={false} onChange={()=>{}}/>}
   trailingFields={<CollaborationChoice view={view} disabled={false} onChange={()=>{}}/>}/>);
 expect([...html.matchAll(/aria-label="([^"]+)"/g)].map(match=>match[1])).toEqual(['Agent','GPT 模式','模型','思考强度','权限模式','协作处理方式']);
 expect(html).toMatch(/value="codex"[^>]*selected[^>]*>GPT<\/option>/);
 expect(html).toContain('尚未取得桌面的 Work / Codex 模式');
 expect(html).toMatch(/value="zcode"[^>]*disabled/);expect(html).toContain('执行且回复');expect(html).toContain('执行待回复');expect(html).toContain('不执行');
 expect(html).toMatch(/value="execute_wait_reply"[^>]*selected/);
});
it('rejects cross-session responses, invalid revisions, unavailable selection and false save success',async()=>{
 expect(()=>validateAgentSettings('other',view)).toThrow();
 expect(()=>validateAgentSettings('thread-a',{...view,revision:-1})).toThrow();
 expect(()=>validateAgentSettings('thread-a',{...view,agent:'zcode'})).toThrow();
 await expect(submitAgentSettings(view,{revision:1,collaboration:'execute_reply'},async()=>view)).rejects.toThrow();
 const requests:unknown[]=[];
 const result=await submitAgentSettings(view,{revision:1,collaboration:'execute_reply'},async(path,body)=>{requests.push({path,body});return {...view,revision:2,collaboration:'execute_reply'};});
 expect(result.revision).toBe(2);expect(requests).toEqual([{path:'/api/workspace/codex/sessions/thread-a/settings',body:{revision:1,collaboration:'execute_reply'}}]);
});
it('discards a pre-save polling response and never retries an uncertain settings write',async()=>{
 let release!:(value:unknown)=>void;
 const reader=createAgentSettingsReader('thread-a',async()=>new Promise(resolve=>{release=resolve;}));
 const pending=reader.read(new AbortController().signal);reader.invalidate();release(view);
 await expect(pending).rejects.toMatchObject({name:'AbortError'});
 let attempts=0;await expect(submitAgentSettings(view,{revision:1,collaboration:'execute_reply'},async()=>{attempts++;throw Error('timeout');})).rejects.toThrow('timeout');
 expect(attempts).toBe(1);
});

it('offers the portable glossary without inserting it into a message',async()=>{
 const {ProductGuideDetails}=await import('../src/client/SessionInfo');
 const panel=renderToStaticMarkup(<ProductGuideDetails/>);
 expect(panel).toContain('云舱产品词表');
 expect(panel).toContain('账号与密钥');
 expect(panel).toContain('主机解锁');
 expect(panel).toContain('Magic Space (M 空间)');
 expect(panel).toContain('Mspace 是当前会话的文件工作区');
 expect(panel).toContain('readOnly');
 expect(panel).not.toContain('butler_credentials_list');
});

it('accepts registered desktop providers and hides old host setup directions in the agent picker',()=>{
 const current=validateAgentSettings(view.threadId,{...view,agents:[
  view.agents[0],
  {id:'zcode',name:'ZCode',available:false,reason:'请在 ZCode 桌面版中允许云舱读写会话。'},
  {id:'antigravity',name:'Antigravity',available:false,reason:'可查看已有会话。'}
 ]});
 const html=renderToStaticMarkup(<AgentChoice view={current} disabled={false} onChange={()=>{}}/>);
 expect(html).toContain('Antigravity');
 expect(html).toContain('请在功能状态中重新连接 ZCode。');
 expect(html).not.toContain('允许云舱');
 expect(()=>validateAgentSettings(view.threadId,{...current,agents:[...current.agents,{id:'missing',name:'Unknown',available:true}]})).toThrow();
});
