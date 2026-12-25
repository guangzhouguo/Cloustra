import {afterEach,expect,it,vi} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import * as controls from '../src/client/CodexInteractions';
import * as uw from '../src/client/UwWorkspace';
import {setAccessMode} from '../src/client/api';
import {MAGIC_SPACE_OPEN} from '../src/client/magic-space-client';
import type {CodexInteraction, CodexInteractionView, CodexQueueView} from '../src/shared/codex-interactions';
const approval:CodexInteraction={id:'approve-a',threadId:'thread-a',turnId:'turn-a',kind:'approval',title:'允许执行此操作？',detail:'读取当前项目',decisions:[{id:'once',label:'允许这一次'},{id:'deny',label:'拒绝'}],blocking:true};
const question:CodexInteraction={id:'question-a',threadId:'thread-a',turnId:'turn-a',kind:'question',title:'请选择处理方式',questions:[{id:'choice',header:'处理方式',question:'是否保存？',isOther:true,isSecret:false,options:[{label:'保存',description:'保留结果'},{label:'取消',description:'返回'}]}],blocking:true};
const view:CodexInteractionView={threadId:'thread-a',observedAt:'2026-10-12T12:00:00Z',items:[approval,question,{...approval,id:'native-dialog',kind:'unsupported',decisions:undefined}],retainedQuestions:[{...question,id:'expired',blocking:false,expiresAt:'2026-10-12T11:59:00Z'}]};
const queue:CodexQueueView={threadId:'thread-a',activeTurnId:'turn-a',canSteer:true,items:[{id:'queued',clientUserMessageId:'message-a',text:'next',imageCount:0,revision:'v1',owned:true,canSteer:true,canDelete:true}]};
afterEach(()=>{setAccessMode('local');vi.unstubAllGlobals();});
it('counts current session requests including retained unanswered questions',()=>{
  const summarize=(controls as any).summarizeCodexControls;
  expect(summarize?.('thread-a',view,queue,new Set(),true,'')).toEqual({threadId:'thread-a',approvals:1,questions:2,unsupported:1,queued:1,total:4,fresh:true,error:''});
  expect(summarize('thread-a',view,queue,new Set(['approve-a']),false,'offline')).toMatchObject({approvals:0,total:3,fresh:false,error:'offline'});
  expect(()=>summarize('thread-b',view,queue,new Set(),true,'')).toThrow();
});
it('makes desktop Magic Space a named action bound to the selected computer and session',()=>{
  const Button=(uw as any).MagicSpaceButton;
  expect(Button,'Desktop needs a visible file-space entry').toBeTypeOf('function');
  const path='/computers/11111111-1111-4111-8111-111111111111',dispatchEvent=vi.fn();
  vi.stubGlobal('window',{location:{pathname:path+'/'},dispatchEvent});
  const selected=Button({threadId:'thread-a',onSelectSession:()=>{throw new Error('already selected');}});
  const html=renderToStaticMarkup(selected);
  expect(html).toContain('aria-label="打开 Mspace"');
  expect(html).toContain('>Mspace<');
  selected.props.onClick();
  expect(dispatchEvent.mock.calls[0][0].type).toBe(MAGIC_SPACE_OPEN);
  expect(dispatchEvent.mock.calls[0][0].detail).toEqual({threadId:'thread-a'});
  const select=vi.fn();Button({threadId:'',onSelectSession:select}).props.onClick();expect(select).toHaveBeenCalledOnce();
});
it('shows pending approval/question counts and the selected machine, with explicit offline and unsupported boundaries',()=>{
  const Panel=(uw as any).UwSupervision;
  expect(Panel,'Session interactions must show actual pending state').toBeTypeOf('function');
  const status={threadId:'thread-a',approvals:1,questions:1,unsupported:1,queued:1,total:3,fresh:true,error:''};
  const onAnswer=vi.fn(async()=>{});
  const html=renderToStaticMarkup(<Panel threadId="thread-a" sessionTitle="当前研究" computer="Linux 电脑" ready status={status}><controls.CodexInteractionCard item={approval} enabled onAnswer={onAnswer}/><controls.CodexInteractionCard item={question} enabled onAnswer={onAnswer}/></Panel>);
  expect(html).toContain('Linux 电脑');expect(html).toContain('当前研究');expect(html).toContain('1 项审批');expect(html).toContain('1 个问题');expect(html).toContain('1 项需在 Codex 处理');expect(html).toContain('1 条排队消息');
  expect(html).toContain('允许这一次');expect(html).toContain('拒绝');expect(html).not.toContain('type="submit"');expect(html).not.toContain('aria-pressed="true"');expect(onAnswer).not.toHaveBeenCalled();
  setAccessMode('public');
  const offline=renderToStaticMarkup(<Panel threadId="thread-a" sessionTitle="当前研究" computer="Linux 电脑" ready={false} status={{...status,fresh:false}}/>);
  expect(offline).toContain('重新连接后才能处理');expect(offline).not.toContain('没有待处理');
  const wrong=renderToStaticMarkup(<Panel threadId="thread-b" sessionTitle="另一会话" computer="本机" ready status={status}/>);
  expect(wrong).not.toContain('1 项审批');expect(wrong).not.toContain('当前没有待处理事项');
});
it('opens Mspace directly without rendering assistant controls or a pending panel',async()=>{
  const {offlineSession}=await import('../src/client/cloud-session');
  const detail=offlineSession({id:'thread-a',title:'当前研究'});
  const html=renderToStaticMarkup(<uw.FloatingUw detail={detail} active ready={false} onSelectSession={()=>{}}/>);
  expect(html).not.toContain('class="uw-panel"');
  expect(html).not.toContain('aria-label="当前会话待处理事项"');
  expect(html).toContain('aria-label="打开 Mspace"');
  expect(html).toContain('>Mspace<');
  expect(html).not.toMatch(/UW 助手|ChatGPT|companion-actions/);
});

it('shows a scoped opt-in switch and server countdown without changing approval policy during rendering',()=>{
  const status={threadId:'thread-a',approvals:1,questions:0,unsupported:0,queued:0,total:1,fresh:true,error:'',autoApproval:{enabled:true,idleSeconds:30 as const,observedAt:'2026-10-16T00:00:00Z',nextAt:'2026-10-16T00:00:30Z'}};
  const html=renderToStaticMarkup(<uw.UwSupervision threadId="thread-a" sessionTitle="Current" computer="Mac" ready status={status}/>);
  expect(html).toContain('30 秒未操作时自动同意');expect(html).toContain('30 秒后同意一次');expect(html).toContain('checked=""');expect(html).toContain('长期规则仍手动处理');
});
