import { expect,it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { SessionConversation } from '../src/client/SessionConversation';
import { CodexInteractionCard,buildCodexAnswer,canRetryInteraction,validateInteractionView } from '../src/client/CodexInteractions';
import type { CodexInteraction } from '../src/shared/codex-interactions';
import type { SessionItem } from '../src/shared/types';
import { reconcileCodexQuestionHistory } from '../src/client/CodexQuestionHistory';
const question:CodexInteraction={id:'async:exact-request',threadId:'thread-a',turnId:'turn-a',sourceItemId:'call-native',state:'unanswered',answers:{},kind:'question',title:'Codex 的问题',blocking:false,expiresAt:'2000-01-01T00:00:00Z',questions:[{id:'["request_user_input_async","call-native",0]',header:'问题 1',question:'你看到局部仍不清晰的那张图，是从哪里打开的？',isOther:true,isSecret:false,options:['电脑文件','M 空间','iPad 本地上传'].map(label=>({label,description:''}))}]};
const item:SessionItem={id:'call-native',turnId:'turn-a',role:'assistant',kind:'agentMessage',timestamp:null,text:'你看到局部仍不清晰的那张图，是从哪里打开的？\n- 电脑文件\n- M 空间\n- iPad 本地上传',asyncQuestions:[{title:question.questions![0].question,options:['电脑文件','M 空间','iPad 本地上传']}]};
const history={items:[question],enabled:true,busy:{},onAnswer:async()=>{throw Error('Rendering must not answer');}};
it('does not accept live approvals as persistent question history',()=>{
  expect(()=>validateInteractionView('thread-a',{threadId:'thread-a',items:[],questionHistory:[{...question,kind:'approval'}]})).toThrow();
});
it('omits only actionable questions from inline history, retaining queued and confirmed records',()=>{
 const queued={...question,id:'async:queued',sourceItemId:'queued',state:'pending' as const,deliveryStatus:'queued' as const};
 const answered={...question,id:'async:answered',sourceItemId:'answered',state:'answered' as const};
 const html=renderToStaticMarkup(<SessionConversation application="codex" items={[item]} questionHistory={{items:[question,queued,answered]}} inlinePending/>);
 expect(html).not.toContain('在会话交互中回答');
 expect(html).toContain('回答同步中');
 expect(html).toContain('在会话交互中查看进度');
 expect(html).toContain('答案已提交');
 expect(html.match(/Codex 问题记录/g)).toHaveLength(2);
});
it('renders compact original question records linking to session interactions at their conversation position',()=>{
  const html=renderToStaticMarkup(<SessionConversation application="codex" items={[item]} questionHistory={history}/>);
  expect(html).not.toContain('class="codex-choice-options"');expect(html).toContain('在会话交互中回答');expect(html).toContain(question.questions![0].question);
  expect(html).not.toContain('<li>电脑文件');expect(html).not.toContain('aria-pressed="true"');
});
it('keeps the chosen answer visible and prevents resubmission after a history reload',()=>{
  const answered={...question,state:'answered' as const,answers:{[question.questions![0].id]:['M 空间']}};
  const html=renderToStaticMarkup(<CodexInteractionCard item={answered} enabled onAnswer={history.onAnswer}/>);
  expect(html).toContain('已回答');expect(html).toContain('aria-pressed="true"');expect(html).toMatch(/<fieldset[^>]*disabled/);
  expect(html).not.toContain('type="submit"');
  expect(html).toContain('role="status">已回答</p>');
  expect(html).not.toContain('手动收起');expect(html).not.toContain('我已检查客户端弹窗');
  expect(()=>buildCodexAnswer(answered,{})).toThrow();
  expect(canRetryInteraction({...answered,responding:false},true,2,1)).toBe(false);
});
it.each(['receipt',undefined] as const)('does not report native-history delivery from an answered card with source %s',answerSource=>{
  const answered={...question,state:'answered' as const,answerSource,answers:{[question.questions![0].id]:['M 空间']}};
  const html=renderToStaticMarkup(<SessionConversation application="codex" items={[item]} questionHistory={{items:[answered]}}/>);
  expect(html).toContain('>答案已提交</strong>');
  expect(html).not.toContain('答案已送达 Codex');
  expect(html).not.toContain('在会话交互中回答');
  expect(html).not.toContain('type="submit"');
});
it('reports native-history delivery without claiming the desktop question card is closed',()=>{
  const answered={...question,state:'answered' as const,answerSource:'history' as const,answers:{[question.questions![0].id]:['M 空间']}};
  const html=renderToStaticMarkup(<SessionConversation application="codex" items={[item]} questionHistory={{items:[answered]}}/>);
  expect(html).toContain('>答案已送达 Codex</strong>');
  expect(html).toContain('title="原生 Codex 的问题卡片需在原生界面收起，无需重新回答。"');
  expect(html).not.toContain('答案已提交');
  expect(html).not.toContain('在会话交互中回答');
  expect(html).not.toContain('type="submit"');
});
it('matches only native question item and turn identity, leaving ordinary bullet messages untouched',()=>{
  const ordinary={...item,id:'ordinary',asyncQuestions:undefined};
  const reused={...item,turnId:'another-turn'};
  const html=renderToStaticMarkup(<SessionConversation application="codex" items={[ordinary,reused]} questionHistory={history}/>);
  const messages=html.slice(html.indexOf('<article class="message assistant"'));
  expect(messages).not.toContain('class="codex-choice-options"');expect(messages.match(/<li>电脑文件/g)).toHaveLength(2);
});
it('keeps async questions inline even when their native phase is commentary',()=>{
  const html=renderToStaticMarkup(<SessionConversation application="codex" items={[{...item,assistantPhase:'commentary'}]} questionHistory={history}/>);
  expect(html).toContain('在会话交互中回答');expect(html).not.toContain('class="codex-choice-options"');expect(html).not.toContain('conversation-activity');
});
it('retains questions outside the ordinary conversation message window',()=>{
  const html=renderToStaticMarkup(<SessionConversation application="codex" items={[]} questionHistory={history}/>);
  expect(html).toContain('更早的问题与回答');expect(html).toContain('在会话交互中回答');expect(html).not.toContain('class="codex-choice-options"');
});
it('retains answered fields in a partial reply while requiring only the unanswered question',()=>{
  const first=question.questions![0],second={...first,id:'second',question:'文件名？',options:null};
  const partial={...question,questions:[first,second],answers:{[first.id]:['电脑文件']}};
  expect(buildCodexAnswer(partial,{second:{choice:null,text:'figure.png'}})).toEqual({requestId:question.id,answers:{second:['figure.png']}});
});

it('retires a stale unanswered card when the conversation already contains its native reply',()=>{
  const reply:SessionItem={id:'native-answer',turnId:'turn-a',kind:'userMessage',role:'user',timestamp:null,text:'已选择 M 空间',sourceText:'<send_user_message_question_reply>'+JSON.stringify([{questionItemId:question.questions![0].id,question:question.questions![0].question,answer:'M 空间'}])+'</send_user_message_question_reply>'};
  const html=renderToStaticMarkup(<SessionConversation application="codex" items={[item,reply]} questionHistory={history}/>);
  expect(html).toContain('答案已送达 Codex');expect(html).toContain('M 空间');expect(html).not.toContain('class="codex-choice-options"');
  expect(html).not.toContain('type="submit"');
});

function nativeReply(overrides:Partial<SessionItem>={},answer={questionItemId:'["request_user_input_async","call-native",0]',question:question.questions![0].question,answer:'M 空间'}):SessionItem {
  return {id:'native-answer',turnId:'turn-a',kind:'userMessage',role:'user',timestamp:null,text:'<send_user_message_question_reply>'+JSON.stringify([answer])+'</send_user_message_question_reply>',...overrides};
}
it('settles a stale pending selection from a native reply without retaining the submit spinner',()=>{
  const pending={...question,state:'pending' as const,responding:true,answers:{[question.questions![0].id]:['M 空间']}};
  const html=renderToStaticMarkup(<SessionConversation application="codex" items={[item,nativeReply()]} questionHistory={{items:[pending]}}/>);
  expect(html).toContain('答案已送达 Codex');expect(html).toContain('M 空间');expect(html).not.toContain('class="codex-choice-options"');
  expect(html).not.toContain('正在同步选择');expect(html).not.toContain('type="submit"');
});
it('never interprets plain option text, assistant envelopes, or changed question identities as a native answer',()=>{
  for(const reply of [
    nativeReply({text:'M 空间'}),
    nativeReply({role:'assistant'}),
    nativeReply({}, {questionItemId:'["request_user_input_async","other-call",0]',question:question.questions![0].question,answer:'M 空间'}),
    nativeReply({}, {questionItemId:'["request_user_input_async","call-native",0]',question:'另一道问题',answer:'M 空间'}),
  ])expect(reconcileCodexQuestionHistory([question],[item,reply])[0]).toBe(question);
});
it('does not assign a reply to native item IDs reused across turns or a changed native prompt',()=>{
  const reused={...question,id:'async:other-turn',turnId:'other-turn'};
  expect(reconcileCodexQuestionHistory([question,reused],[item,nativeReply()])).toEqual([question,reused]);
  expect(reconcileCodexQuestionHistory([question],[item,{...item,turnId:'other-turn'},nativeReply()])[0]).toBe(question);
  const changed={...item,asyncQuestions:[{title:'另一道问题',options:null}]};
  expect(reconcileCodexQuestionHistory([question],[changed,nativeReply()])[0]).toBe(question);
});
it('keeps an unanswered field selectable when only part of a stale card has a native reply',()=>{
  const second={...question.questions![0],id:'["request_user_input_async","call-native",1]',question:'文件名？',options:null};
  const multi={...question,questions:[...question.questions!,second]};
  const source={...item,asyncQuestions:[...item.asyncQuestions!,{title:'文件名？',options:null}]};
  const reconciled=reconcileCodexQuestionHistory([multi],[source,nativeReply()])[0];
  expect(reconciled.state).toBe('unanswered');
  expect(reconciled.answers).toEqual({'["request_user_input_async","call-native",0]':['M 空间']});
  expect(buildCodexAnswer(reconciled,{[second.id]:{choice:null,text:'figure.png'}})).toEqual({requestId:'async:exact-request',answers:{'["request_user_input_async","call-native",1]':['figure.png']}});
  const pending={...multi,state:'pending' as const,responding:true,answers:{[second.id]:['queued.png']}};
  expect(reconcileCodexQuestionHistory([pending],[source,nativeReply()])[0]).toMatchObject({state:'pending',responding:true});
});
it('retains a native answer for an earlier question outside the displayed message window',()=>{
  const html=renderToStaticMarkup(<SessionConversation application="codex" items={[nativeReply()]} questionHistory={history}/>);
  expect(html).toContain('更早的问题与回答');expect(html).toContain('答案已送达 Codex');
  expect(html).toContain('M 空间');expect(html).not.toContain('class="codex-choice-options"');expect(html).not.toContain('type="submit"');
});

it('shows ignored history without pending forms while a late native answer still takes precedence',()=>{
  const ignored={...question,state:'ignored' as const,canIgnore:true};
  expect(()=>validateInteractionView('thread-a',{threadId:'thread-a',items:[],questionHistory:[ignored]})).not.toThrow();
  const html=renderToStaticMarkup(<SessionConversation application="codex" items={[item]} questionHistory={{items:[ignored]}}/>);
  expect(html).toContain('已忽略');expect(html).not.toContain('在会话交互中回答');
  expect(reconcileCodexQuestionHistory([ignored],[item,nativeReply()])[0]).toMatchObject({state:'answered',answerSource:'history'});
});

it('separates each submitted answer from its question while retaining the raw reply and ordinary messages',()=>{
 const raw='<send_user_message_question_reply>'+JSON.stringify([
  {questionItemId:'a',question:'选择目录？',answer:'项目目录'},
  {questionItemId:'b',question:'备注？',answer:'第一行\n第二行'},
 ])+'</send_user_message_question_reply>';
 const html=renderToStaticMarkup(<SessionConversation application="codex" items={[
  {...nativeReply(),sourceText:raw,text:'已回答'},
  {...nativeReply(),id:'ordinary',text:'普通问题？\n普通文字'},
 ]}/>);
 expect(html.match(/<dt>/g)).toHaveLength(2);
 expect(html.match(/<dd>/g)).toHaveLength(2);
 expect(html).toMatch(/<dt>.*?选择目录？.*?<\/dt>\s*<dd>.*?项目目录.*?<\/dd>/);
 expect(html).toContain('第一行\n第二行');
 expect(html).toContain('普通问题？\n普通文字');
 expect(html).toContain('原始消息');
 expect(html).toContain('&lt;send_user_message_question_reply&gt;');
});
