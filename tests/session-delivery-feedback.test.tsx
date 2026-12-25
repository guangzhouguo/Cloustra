import {afterEach,expect,it,vi} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import type {CodexDelivery} from '../src/shared/codex-sync';
import {offlineSession} from '../src/client/cloud-session';
import {CodexDrafts} from '../src/client/codex-sync';
import {SessionDeliveryFeedback} from '../src/client/SessionDeliveryFeedback';
import {NativeActivityStatus} from '../src/client/NativeActivityStatus';
import {applyViewLanguage} from '../src/client/language';

afterEach(async()=>{await applyViewLanguage('zh-CN');vi.unstubAllGlobals();});
it.each(['zh-CN','en'] as const)('keeps the failed request in the conversation and retains its safety reason (%s)',async locale=>{
  vi.stubGlobal('document',{documentElement:{},title:''});
  await applyViewLanguage(locale);
  const en=locale==='en';
  const drafts=new CodexDrafts(),id='room';
  drafts.edit(id,'原始消息');
  const attempt=drafts.begin(id,'req');
  const detail=offlineSession({id,title:'例子'});
  const render=(latest?:CodexDelivery)=>renderToStaticMarkup(<SessionDeliveryFeedback
    detail={detail} draft={drafts.get(id)} agent="ZCode" latest={latest}
    returned={drafts.unsubmitted(id)} restore={()=>{throw Error('render must never restore or dispatch');}}/>);
  const reason='请先在 ZCode 中切换到 Build 或 Plan 模式。';
  drafts.fail(attempt,reason);
  expect(render()).toContain(en?'Switch to Build or Plan mode in ZCode first.':reason);
  expect(drafts.get(id).text).toBe('原始消息');
  drafts.fail(attempt,'待送达',true);
  const uncertain=render();
  expect(uncertain).toContain(en?'Awaiting delivery confirmation':'送达待确认');
  expect(uncertain).not.toMatch(/button|Retry|重试|未发送/);
  expect(drafts.get(id).attempt?.requestId).toBe(attempt.requestId);
  drafts.discard(id);
  detail.session.state='permission-required';
  const receipt:CodexDelivery={id:'r1',requestId:'req',threadId:id,turnId:'turn',status:'failed',text:'原始消息',
    error:'此操作需要在 ZCode 桌面版中确认。',createdAt:'t',updatedAt:'t'};
  expect(render(receipt)).toContain(en?'Confirm this action in the ZCode desktop app.':receipt.error);
  expect(render({...receipt,threadId:'other'})).not.toContain(en?'desktop app':receipt.error);
  detail.session.state='idle';
  expect(render(receipt)).toBe('');
  const waiting=renderToStaticMarkup(<NativeActivityStatus name="ZCode" activity={{phase:'working',stopTurnId:null,checking:false}}/>);
  expect(waiting).toContain(en?'ZCode is working…':'ZCode 正在处理');
  expect(waiting).not.toContain('Codex');
});
