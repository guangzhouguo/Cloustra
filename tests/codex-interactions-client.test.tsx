import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  CodexInteractionCard, CodexQueueList, buildCodexAnswer, buildCodexQueueAction,
  validateInteractionView, validateQueueView, submitCodexInteraction, submitCodexQueueAction,
  canRetryInteraction, canRetryQueueAction,
  questionDisplayDeadline, questionDisplayVisible,
  questionPresentation, interactionCandidates,
  watchQuestionEditor,
} from '../src/client/CodexInteractions';
import type { CodexInteraction, CodexQueueView } from '../src/shared/codex-interactions';

const question: CodexInteraction = {id:'request-a',threadId:'thread-a',turnId:'turn-a',kind:'question',title:'Codex 等待你的选择',blocking:true,questions:[{id:'system',header:'系统',question:'使用哪种系统？',isOther:true,isSecret:false,options:[{label:'iOS（推荐）',description:'沿用当前手机'},{label:'Android',description:'另一种手机'}]}]};
const queue: CodexQueueView={threadId:'thread-a',activeTurnId:'turn-a',canSteer:true,items:[{id:'queue-a',clientUserMessageId:'message-a',text:'补充要求',imageCount:1,revision:'rev-1',owned:true,canSteer:true,canDelete:true}]};

it('shows native queue waiting as delivered with a visible reason, not an uploading spinner',()=>{
  const reason='Codex 当前无法接收补充，空闲后会自动发送。';
  const html=renderToStaticMarkup(<CodexQueueList view={{...queue,activeTurnId:null,canSteer:false,items:[{...queue.items[0],canSteer:false,reason}]}} enabled busy={{}} onAction={async()=>{}}/>);
  expect(html).toContain('消息队列 · 1');
  expect(html).toContain(`>${reason}</small>`);
  expect(html).not.toContain('class="send-progress"');
  expect(html).toContain('撤回');expect(html).not.toContain('引导</button>');
});

describe('Codex pending interactions and queue client',()=>{
  it('collapses an edited question on an outside touch or background, even without a form blur',()=>{
    const owner=Object.assign(new EventTarget(),{hidden:false}),inside=new EventTarget(),leave=vi.fn();
    const stop=watchQuestionEditor(owner as unknown as Document,target=>target===inside,leave);
    const touch=new Event('pointerdown');Object.defineProperty(touch,'target',{value:inside});owner.dispatchEvent(touch);
    expect(leave).not.toHaveBeenCalled();
    owner.dispatchEvent(new Event('pointerdown'));expect(leave).toHaveBeenCalledTimes(1);
    owner.hidden=true;owner.dispatchEvent(new Event('visibilitychange'));expect(leave).toHaveBeenCalledTimes(2);
    stop();owner.dispatchEvent(new Event('pointerdown'));expect(leave).toHaveBeenCalledTimes(2);
  });
  it('does not pin an expired question just because its form received focus',()=>{
    expect(questionPresentation(1000,false,true,false,1001)).toBe('hidden');
    expect(questionPresentation(1000,true,true,false,1001)).toBe('question');
    expect(questionPresentation(1000,true,false,false,1001)).toBe('draft');
    expect(questionPresentation(1000,true,false,true,1001)).toBe('pending');
    expect(questionPresentation(undefined,false,false,false,1001)).toBe('question');
  });
  it('keeps expired current-turn draft candidates separate from live options and removes resolved ones',()=>{
    const expired={...question,id:'expired',blocking:false,expiresAt:new Date(0).toISOString()};
    const view={threadId:'thread-a',items:[question],retainedQuestions:[expired]};
    expect(interactionCandidates(view,new Set()).map(item=>item.id)).toEqual(['request-a','expired']);
    expect(interactionCandidates(view,new Set(['expired'])).map(item=>item.id)).toEqual(['request-a']);
    expect(()=>validateInteractionView('thread-a',{...view,retainedQuestions:[{...expired,threadId:'wrong'}]})).toThrow();
  });
  it('keeps an actively edited answer after display expiry but does not extend untouched panels',()=>{
    const now=100000;
    const deadline=questionDisplayDeadline({...question,blocking:false,expiresAt:new Date(30000).toISOString()},new Date(10000).toISOString(),now);
    expect(deadline).toBe(120000);
    expect(questionDisplayVisible(deadline,false,false,119999)).toBe(true);
    expect(questionDisplayVisible(deadline,false,false,120000)).toBe(false);
    expect(questionDisplayVisible(deadline,true,false,150000)).toBe(true);
    expect(questionDisplayVisible(deadline,false,true,150000)).toBe(true);
    expect(questionDisplayDeadline({...question,expiresAt:null},undefined,now)).toBeUndefined();
    expect(questionDisplayDeadline({...question,blocking:false,expiresAt:null},undefined,now)).toBe(0);
  });
  it('hides an untouched async panel after its native display deadline without treating it as answered',()=>{
    const now=Date.now();
    const html=renderToStaticMarkup(<CodexInteractionCard item={{...question,blocking:false,expiresAt:new Date(now-1).toISOString()}} observedAt={new Date(now).toISOString()} enabled onAnswer={async()=>{throw Error('must not auto-answer');}}/>);
    expect(html).toBe('');
  });
  it('uses the server clock for a fresh async question even when the phone clock differs',()=>{
    const server=Date.now()-3600000;
    const html=renderToStaticMarkup(<CodexInteractionCard item={{...question,blocking:false,expiresAt:new Date(server+30000).toISOString()}} observedAt={new Date(server).toISOString()} enabled onAnswer={async()=>{}}/>);
    expect(html).toContain('使用哪种系统？');
  });
  it('does not hide a submitted async answer while its receipt is still being synchronized',()=>{
    const html=renderToStaticMarkup(<CodexInteractionCard item={{...question,blocking:false,responding:true,expiresAt:new Date(0).toISOString()}} enabled onAnswer={async()=>{}}/>);
    expect(html).toContain('等待结果。');
    expect(html).not.toContain('使用哪种系统？');
    expect(html).not.toContain('class="codex-choice-options"');
  });
  it('renders the real question/options and waits for an explicit answer',()=>{
    const html=renderToStaticMarkup(<CodexInteractionCard item={question} enabled onAnswer={async()=>{}}/>);
    expect(html).toContain('使用哪种系统？'); expect(html).toContain('iOS（推荐）'); expect(html).toContain('沿用当前手机'); expect(html).toContain('其他');
    expect(html).not.toContain('type="submit"'); expect(html).not.toContain('aria-pressed="true"'); expect(html).toContain('aria-pressed="false"');
  });
  it('requires each answer and only accepts current option labels or an allowed freeform answer',()=>{
    expect(()=>buildCodexAnswer(question,{})).toThrow('请回答');
    expect(buildCodexAnswer(question,{system:{choice:'iOS（推荐）',text:''}})).toEqual({requestId:'request-a',answers:{system:['iOS（推荐）']}});
    expect(buildCodexAnswer(question,{system:{choice:'__other',text:'  iPad  '}})).toEqual({requestId:'request-a',answers:{system:['iPad']}});
    expect(()=>buildCodexAnswer({...question,questions:question.questions?.map(q=>({...q,isOther:false}))},{system:{choice:'__other',text:'iPad'}})).toThrow();
    expect(()=>buildCodexAnswer(question,{system:{choice:'fake-option',text:''}})).toThrow();
  });
  it('requires all questions and preserves opaque question IDs in freeform replies',()=>{
    const multi={...question,questions:[...question.questions!,{id:'__proto__',header:'补充',question:'补充要求？',isOther:false,isSecret:false,options:null}]};
    expect(()=>buildCodexAnswer(multi,{system:{choice:'Android',text:''}})).toThrow('请回答');
    const result=buildCodexAnswer(multi,{system:{choice:'Android',text:''},['__proto__']:{choice:null,text:'需要简洁'}});
    expect(JSON.parse(JSON.stringify(result)).answers.__proto__).toEqual(['需要简洁']);
  });
  it('keeps a native asynchronous answer disabled while it is syncing',()=>{
    const html=renderToStaticMarkup(<CodexInteractionCard item={{...question,responding:true}} enabled onAnswer={async()=>{}}/>);
    expect(html).toContain('等待结果。'); expect(html).toMatch(/<fieldset[^>]*disabled/);
  });
  it('shows uncertain delivery outside collapsed details and offers a read-only recheck',()=>{
    const item={...question,state:'pending' as const,responding:true,deliveryStatus:'delivery_unknown' as const,detail:'送达情况待核实；不会自动重发。'};
    const html=renderToStaticMarkup(<CodexInteractionCard item={item} enabled status="正在同步选择…" onAnswer={async()=>{throw Error('must not replay');}} onRecheck={()=>{}}/>);
    expect(html).not.toContain('正在同步选择');
    expect(html).toMatch(/role="status"[^>]*>送达情况待核实/);
    expect(html).toContain('刷新状态');
    expect(html).not.toContain('<pre>送达情况待核实');
    expect(html).toMatch(/<fieldset[^>]*disabled/);
  });
  it('renders explicit approval scopes, never a preselected acceptance, and keeps secret input private',()=>{
    const html=renderToStaticMarkup(<CodexInteractionCard item={{...question,kind:'approval',questions:undefined,detail:'读取当前项目',decisions:[{id:'once',label:'允许这一次'},{id:'deny',label:'拒绝'}]}} enabled onAnswer={async()=>{}}/>);
    expect(html).toContain('允许这一次'); expect(html).toContain('拒绝'); expect(html).not.toContain('自动批准');
    const secret=renderToStaticMarkup(<CodexInteractionCard item={{...question,questions:[{id:'token',header:'口令',question:'请输入口令',isOther:false,isSecret:true,options:null}]}} enabled onAnswer={async()=>{}}/>);
    expect(secret).toContain('type="password"'); expect(secret).toMatch(/autocomplete="off"/i);
  });
  it('disables stale and pending requests and gives unsupported requests an honest notice',()=>{
    const html=renderToStaticMarkup(<CodexInteractionCard item={{...question,kind:'approval',decisions:[{id:'once',label:'允许这一次'}]}} enabled={false} status="正在核对选择结果…" onAnswer={async()=>{}}/>);
    expect(html).toMatch(/<button[^>]*disabled/); expect(html).toContain('正在核对选择结果');
    const unsupported=renderToStaticMarkup(<CodexInteractionCard item={{...question,kind:'unsupported'}} enabled onAnswer={async()=>{}}/>);
    expect(unsupported).toContain('请在 Codex 中处理'); expect(unsupported).not.toContain('提交选择');
  });
  it('shows actionable queue entries including image-only messages and respects capability flags',()=>{
    const html=renderToStaticMarkup(<CodexQueueList view={queue} enabled busy={{}} onAction={async()=>{}}/>);
    expect(html).toContain('消息队列'); expect(html).toContain('补充要求'); expect(html).toContain('1 张图片'); expect(html).toContain('立即发送'); expect(html).toContain('撤回');
    const disabled=renderToStaticMarkup(<CodexQueueList view={{...queue,activeTurnId:null,items:[{...queue.items[0],text:'',canSteer:false,canDelete:false,reason:'由 Codex 管理'}]}} enabled busy={{}} onAction={async()=>{}}/>);
    expect(disabled).toContain('1 张图片'); expect(disabled).not.toContain('执行'); expect(disabled).not.toContain('撤回'); expect(disabled).toContain('由 Codex 管理');
  });
  it('binds queue actions to the observed revision and active turn, rejecting unavailable actions',()=>{
    expect(buildCodexQueueAction(queue,'queue-a','steer')).toEqual({queueId:'queue-a',action:'steer',revision:'rev-1',expectedTurnId:'turn-a'});
    expect(buildCodexQueueAction({...queue,activeTurnId:null},'queue-a','steer').expectedTurnId).toBeNull();
    expect(()=>buildCodexQueueAction({...queue,canSteer:false},'queue-a','steer')).toThrow();
    expect(()=>buildCodexQueueAction(queue,'missing','delete')).toThrow();
  });
  it('rejects cross-thread snapshots and acknowledgements without resending a mutation',async()=>{
    expect(()=>validateInteractionView('thread-b',{threadId:'thread-a',items:[question]})).toThrow();
    expect(()=>validateInteractionView('thread-a',{threadId:'thread-a',items:[{...question,threadId:'thread-b'}]})).toThrow();
    expect(()=>validateQueueView('thread-b',queue)).toThrow();
    const post=vi.fn().mockResolvedValue({threadId:'thread-b',requestId:'request-a',status:'resolved'});
    await expect(submitCodexInteraction('thread-a',{requestId:'request-a',answers:{system:['iOS（推荐）']}},post)).rejects.toThrow(); expect(post).toHaveBeenCalledTimes(1);
    const queuePost=vi.fn().mockResolvedValue({threadId:'thread-a',queueId:'wrong',status:'steered'});
    await expect(submitCodexQueueAction('thread-a',buildCodexQueueAction(queue,'queue-a','steer'),queuePost)).rejects.toThrow(); expect(queuePost).toHaveBeenCalledTimes(1);
  });
  it('releases an uncertain interaction only on a newer authoritative unsubmitted snapshot',()=>{
    const available={...question,responding:false};
    expect(canRetryInteraction(available,true,8,7)).toBe(true);
    expect(canRetryInteraction(available,true,7,7)).toBe(false);
    expect(canRetryInteraction(available,false,8,7)).toBe(false);
    expect(canRetryInteraction({...available,responding:true},true,8,7)).toBe(false);
    expect(canRetryInteraction(question,true,8,7)).toBe(false);
    expect(canRetryInteraction(undefined,true,8,7)).toBe(false);
  });
  it('releases an uncertain queue action only when a newer snapshot still allows explicit action',()=>{
    const item=queue.items[0];
    expect(canRetryQueueAction(item,true,8,7)).toBe(true);
    expect(canRetryQueueAction(item,true,7,7)).toBe(false);
    expect(canRetryQueueAction(item,false,8,7)).toBe(false);
    expect(canRetryQueueAction({...item,canSteer:false,canDelete:false},true,8,7)).toBe(false);
    expect(canRetryQueueAction(undefined,true,8,7)).toBe(false);
  });
  it('shows a readable pending choice preview while keeping the exact native message unchanged',()=>{
    const text='<send_user_message_question_reply>\n'+JSON.stringify([{questionItemId:'native-question',question:'使用哪种系统？',answer:'iOS'}])+'\n</send_user_message_question_reply>';
    const view={...queue,items:[{...queue.items[0],text}]};
    const html=renderToStaticMarkup(<CodexQueueList view={view} enabled busy={{}} onAction={async()=>{}}/>);
    expect(html).toContain('使用哪种系统？');expect(html).toContain('iOS');expect(html).not.toContain('send_user_message_question_reply');expect(html).not.toContain('questionItemId');
    expect(view.items[0].text).toBe(text);
  });
  it('shows the compact document label for a queued file without an extra note',()=>{
    const text='请查看这份 PDF。\n\n文件（PDF）：[report.pdf](</private/uw-documents/11111111-1111-4111-8111-111111111111/original.pdf>)';
    const html=renderToStaticMarkup(<CodexQueueList view={{...queue,items:[{...queue.items[0],text}]}} enabled busy={{}} onAction={async()=>{}}/>);
    expect(html).toContain('PDF文件 · report.pdf');expect(html).not.toContain('/private/uw-documents');
  });
  it('preserves pending and unknown acknowledgements instead of claiming a completed action',async()=>{
    const post=vi.fn().mockResolvedValue({threadId:'thread-a',requestId:'request-a',status:'pending'});
    await expect(submitCodexInteraction('thread-a',{requestId:'request-a',decision:'once'},post)).resolves.toMatchObject({status:'pending'});
    expect(post.mock.calls[0][0]).toBe('/api/apps/codex/sessions/thread-a/interactions/answer');
    const queuePost=vi.fn().mockResolvedValue({threadId:'thread-a',queueId:'queue-a',status:'unknown',message:'结果待核对'});
    await expect(submitCodexQueueAction('thread-a',buildCodexQueueAction(queue,'queue-a','steer'),queuePost)).resolves.toMatchObject({status:'unknown'});
    expect(queuePost.mock.calls[0][0]).toBe('/api/apps/codex/sessions/thread-a/queue/action');
  });
});
