import {renderToStaticMarkup} from 'react-dom/server';
import {expect,it,vi} from 'vitest';
import * as controls from '../src/client/CodexInteractions';
import type {CodexQueueView} from '../src/shared/codex-interactions';

const view:CodexQueueView={threadId:'thread-a',activeTurnId:'turn-a',canSteer:true,items:[{id:'queue-a',clientUserMessageId:'request-a',text:'原来的要求',imageCount:1,revision:'revision-a',owned:true,canSteer:true,canDelete:true,canEdit:true} as CodexQueueView['items'][number]]};
it('offers editing only for an owned, explicitly editable queue item',()=>{
  const html=renderToStaticMarkup(<controls.CodexQueueList view={view} enabled busy={{}} onAction={async()=>{}} onBeginEdit={()=>{}}/>);
  expect(html).toContain('修改');
  for(const patch of [{canEdit:false},{owned:false}]){
    const hidden=renderToStaticMarkup(<controls.CodexQueueList view={{...view,items:[{...view.items[0],...patch}]}} enabled busy={{}} onAction={async()=>{}} onBeginEdit={()=>{}}/>);
    expect(hidden).not.toContain('修改');
  }
});
it('retains full text and independent drafts across session switches',()=>{
  const Store=(controls as any).CodexQueueDrafts;expect(Store).toBeTypeOf('function');
  const drafts=new Store();drafts.begin(view,'queue-a');drafts.change('thread-a','queue-a','补充后的要求');
  expect(drafts.list('thread-b')).toEqual([]);
  drafts.begin({...view,threadId:'thread-b'},'queue-a');
  expect(drafts.list('thread-b')[0].text).toBe('原来的要求');
  expect(drafts.list('thread-a')[0].text).toBe('补充后的要求');
  drafts.begin({...view,items:[{...view.items[0],text:'新的快照'}]},'queue-a');
  expect(drafts.list('thread-a')[0].text).toBe('补充后的要求');
  drafts.pending('thread-a','queue-a',true);drafts.change('thread-a','queue-a','不应覆盖未确认请求');
  expect(drafts.list('thread-a')[0]).toMatchObject({text:'补充后的要求',pending:true});
});
it('binds saved edits to the opened revision and turn while preserving attachments at the server',async()=>{
  const build=(controls as any).buildCodexQueueEdit;expect(build).toBeTypeOf('function');
  const draft={threadId:'thread-a',queueId:'queue-a',revision:'revision-a',expectedTurnId:'turn-a',text:'更完整的要求',originalText:'原来的要求',imageCount:1,pending:false};
  const action=build(view,draft);
  expect(action).toEqual({queueId:'queue-a',action:'edit',revision:'revision-a',expectedTurnId:'turn-a',text:'更完整的要求'});
  const post=vi.fn(async()=>({threadId:'thread-a',queueId:'queue-a',status:'edited'}));
  await expect(controls.submitCodexQueueAction('thread-a',action,post)).resolves.toMatchObject({status:'edited'});
  expect(post).toHaveBeenCalledExactlyOnceWith('/api/apps/codex/sessions/thread-a/queue/action',action);
  expect(()=>build({...view,activeTurnId:'turn-b'},draft)).toThrow();
  expect(()=>build({...view,items:[{...view.items[0],revision:'new'}]},draft)).toThrow();
  expect(()=>build(view,{...draft,text:'x'.repeat(50001)})).toThrow();
  expect(build(view,{...draft,text:''}).text).toBe('');
  expect(()=>build({...view,items:[{...view.items[0],imageCount:0}]},{...draft,imageCount:0,text:'  '})).toThrow();
});
it('keeps a pending or stale edit visible without silently resubmitting or replacing its draft',()=>{
  const Editor=(controls as any).CodexQueueEditor;expect(Editor).toBeTypeOf('function');
  const draft={threadId:'thread-a',queueId:'queue-a',revision:'revision-a',expectedTurnId:'turn-a',text:'我的修改还在',originalText:'原来的要求',imageCount:1,pending:true};
  const save=vi.fn();
  const html=renderToStaticMarkup(<Editor draft={draft} item={view.items[0]} enabled status="修改结果待核对" activeTurnId="turn-a" onChange={()=>{}} onCancel={()=>{}} onReload={()=>{}} onSave={save}/>);
  expect(html).toContain('我的修改还在');expect(html).toContain('保留原有 1 张图片');expect(html).toMatch(/<textarea[^>]*readonly/i);expect(html).toMatch(/<button[^>]*disabled[^>]*>保存修改/);expect(save).not.toHaveBeenCalled();
  const stale=renderToStaticMarkup(<Editor draft={{...draft,pending:false}} item={{...view.items[0],revision:'new'}} enabled activeTurnId="turn-a" onChange={()=>{}} onCancel={()=>{}} onReload={()=>{}} onSave={save}/>);
  expect(stale).toContain('草稿已保留');expect(stale).toContain('重新载入原消息');expect(stale).toMatch(/<button[^>]*disabled[^>]*>保存修改/);
});
it('retains an edit draft when the queue item disappears without inventing an editable replacement',()=>{
  const edits=[{threadId:'thread-a',queueId:'queue-a',revision:'revision-a',expectedTurnId:'turn-a',text:'不可丢失的草稿',originalText:'原来的要求',imageCount:1,pending:false}];
  const html=renderToStaticMarkup(<controls.CodexQueueList view={{...view,items:[]}} enabled busy={{}} edits={edits} onAction={async()=>{}}/>);
  expect(html).toContain('不可丢失的草稿');expect(html).toContain('1 份草稿');expect(html).not.toContain('立即发送</button>');expect(html).toMatch(/<button[^>]*disabled[^>]*>保存修改/);
});
