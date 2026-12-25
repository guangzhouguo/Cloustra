import {isValidElement,Children,type ReactNode} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {expect,it,vi} from 'vitest';
import * as controls from '../src/client/CodexInteractions';
import type {CodexQueueView} from '../src/shared/codex-interactions';
import type {CodexDelivery} from '../src/shared/codex-sync';
const view:CodexQueueView={threadId:'thread-a',activeTurnId:'turn-a',canSteer:true,items:[{id:'queue-a',clientUserMessageId:'request-a',text:'补充原来的要求',imageCount:0,revision:'current-revision',owned:true,canSteer:true,canDelete:true}]};
function portals(value:ReactNode):any[]{if(value&&typeof value==='object'&&'containerInfo'in value)return [value];if(isValidElement<{children?:ReactNode}>(value))return Children.toArray(value.props.children).flatMap(portals);return [];}
it('renders queued messages and steering outside the hidden UW panel using the same controller presentation',()=>{
  const Layout=(controls as any).CodexControlsLayout;
  expect(Layout,'The queue must have a main-conversation rendering destination').toBeTypeOf('function');
  const target={nodeType:1} as HTMLElement;
  const queue=<controls.CodexQueueList view={view} enabled busy={{}} onAction={async()=>{}}/>;
  const tree=Layout({queueTarget:target,queue,children:<p>UW 的审批问题</p>});
  const [portal,...rest]=portals(tree);expect(rest).toEqual([]);expect(portal.containerInfo).toBe(target);
  const html=renderToStaticMarkup(portal.children);expect(html).toContain('立即发送');expect(html).toContain('补充原来的要求');expect(html).toMatch(/<details[^>]*open/);expect(html).not.toContain('UW 的审批问题');
  const main=Children.toArray(tree.props.children).filter((node:any)=>!node?.containerInfo);const uw=renderToStaticMarkup(<>{main}</>);expect(uw).toContain('UW 的审批问题');expect(uw).not.toContain('立即发送</button>');
});
it('keeps queue feedback beside inline actions and disables stale or already-submitted entries',()=>{
  const Panel=(controls as any).CodexQueuePanel;expect(Panel).toBeTypeOf('function');
  const html=renderToStaticMarkup(<Panel view={view} enabled={false} busy={{'queue-a':'正在发送到 Codex…'}} onAction={async()=>{}} notice="" error="同步中断" onRefresh={()=>{}}/>);
  expect(html).not.toContain('同步中断');expect(html).not.toContain('重新核对');expect(html).not.toContain('正在发送到 Codex…');expect(html).not.toContain('Codex 已接收');expect(html).toContain('send-progress');expect(html).toMatch(/<button[^>]*disabled[^>]*>[\s\S]*?立即发送/);
  const empty=renderToStaticMarkup(<Panel view={{...view,items:[]}} enabled busy={{}} onAction={async()=>{}} notice="已将这条消息引导给当前任务。" error="" onRefresh={()=>{}}/>);
  expect(empty).toBe('');
});
it('keeps just the actions when history already shows the queued message',()=>{
  const html=renderToStaticMarkup(<controls.CodexQueueList view={view} hidePreview enabled busy={{}} onAction={async()=>{}}/>);
  expect(html).not.toMatch(/已排队|待发送|等待当前任务结束|Codex 已接收|send-progress|补充原来的要求|消息队列/);
  expect(html).toContain('立即发送');
});
it('shows a blocked queue reason as readable content on touch screens',()=>{
  const reason='Codex 当前无法接收补充，空闲后会自动发送。';
  const html=renderToStaticMarkup(<controls.CodexQueueList view={{...view,canSteer:false,items:[{...view.items[0],canSteer:false,reason}]}} enabled busy={{}} onAction={async()=>{}}/>);
  expect(html).toContain(`>${reason}<`);expect(html).not.toContain('立即发送</button>');expect(html).toContain('撤回');
});
it('retains the existing authenticated queue action and the observed turn/revision',async()=>{
  const posted=vi.fn(async()=>({threadId:'thread-a',queueId:'queue-a',status:'steered',turnId:'turn-a'}));
  const action=controls.buildCodexQueueAction(view,'queue-a','steer');
  await controls.submitCodexQueueAction('thread-a',action,posted);
  expect(posted).toHaveBeenCalledExactlyOnceWith('/api/apps/codex/sessions/thread-a/queue/action',{queueId:'queue-a',action:'steer',expectedTurnId:'turn-a',revision:'current-revision'});
});
const pending:CodexDelivery={id:'host-receipt',threadId:'thread-a',requestId:'request-a',text:'开始整改吧',queueId:'queue-a',turnId:null,status:'queued',createdAt:'2026-10-19T00:08:00Z',updatedAt:'2026-10-19T00:08:00Z',error:null};
it('shows a queued host receipt without implying native acceptance or allowing another queue action',()=>{
 const html=renderToStaticMarkup(<controls.CodexInteractions threadId="thread-a" active ready deliveries={[pending]}/>);
 expect(html).toContain('开始整改吧');expect(html).not.toMatch(/发送中|send-progress/);
 expect(html).not.toContain('Codex 已接收');expect(html).not.toContain('<button');
});
it('does not pin historical unknown deliveries above the composer when they are absent from loaded history',()=>{
 const deliveries=[{...pending,status:'delivery_unknown' as const,text:'Earlier uncertain message'},
  {...pending,id:'second',requestId:'second',status:'delivery_unknown' as const,text:'Another uncertain message',attachmentIds:['image']}];
 const html=renderToStaticMarkup(<controls.CodexInteractions threadId="thread-a" active ready deliveries={deliveries} historyItems={[]}/>);
 expect(html).toBe('');
 expect(deliveries.map(receipt=>receipt.status)).toEqual(['delivery_unknown','delivery_unknown']);
});
it('keeps a prepared host message visible before native queue creation and exposes no duplicate action',()=>{
 const html=renderToStaticMarkup(<controls.CodexInteractions threadId="thread-a" active ready deliveries={[{...pending,status:'submitting',queueId:null,attachmentIds:['image']}]}/>);
 expect(html).toContain('开始整改吧');expect(html).not.toMatch(/主机已接收|send-progress/);expect(html).toContain('1 张图片');
 expect(html).not.toContain('Codex 已接收');expect(html).not.toContain('<button');
});
it.each([
 {...pending,threadId:'other'},
 {...pending,id:'cloud:request-a'},
 {...pending,turnId:'accepted-turn',status:'accepted' as const},
 {...pending,status:'cancelled' as const},
 {...pending,status:'failed' as const},
])('does not revive an unrelated or settled receipt ($status, $id, $threadId)',receipt=>{
 const html=renderToStaticMarkup(<controls.CodexInteractions threadId="thread-a" active ready deliveries={[receipt]}/>);
 expect(html).not.toContain('开始整改吧');
});
it('retires only the exact native user item when history arrives before the delivery poll',()=>{
 const item={id:'native-user',role:'user' as const,kind:'userMessage',text:pending.text,timestamp:pending.createdAt};
 const render=(clientRequestId:string)=>renderToStaticMarkup(<controls.CodexInteractions threadId="thread-a" active ready deliveries={[pending]} historyItems={[{...item,clientRequestId}]}/>);
 expect(render('request-a')).not.toContain('开始整改吧');
 expect(render('other-request')).toContain('开始整改吧');
});
