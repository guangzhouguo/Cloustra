import {expect,it} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import {interactionCandidates,summarizeCodexControls,CodexInteractionCard} from '../src/client/CodexInteractions';
import {SessionConversation} from '../src/client/SessionConversation';
import type {CodexInteraction} from '../src/shared/codex-interactions';

const question:CodexInteraction={id:'async:old',threadId:'thread',turnId:'turn',sourceItemId:'call',kind:'question',title:'选择目标',state:'unanswered',blocking:false,expiresAt:'2000-01-01T00:00:00Z',questions:[{id:'q',header:'目标',question:'保存到哪里？',isOther:true,isSecret:false,options:[{label:'本机',description:''},{label:'云端',description:''}]}]};
it('keeps an unanswered historical question actionable and counted in session interactions after the native popup expires',()=>{
  const view={threadId:'thread',items:[],questionHistory:[question]};
  const candidates=interactionCandidates(view,new Set());
  expect(candidates).toEqual([question]);
  expect(summarizeCodexControls('thread',view,null,new Set(),true,'')).toMatchObject({questions:1,total:1});
  expect(renderToStaticMarkup(<CodexInteractionCard item={candidates[0]} enabled onAnswer={async()=>{}}/>)).toContain('class="codex-choice-options"');
});
it('deduplicates native question sources and lets an answered history snapshot retire stale live controls',()=>{
  const view={threadId:'thread',items:[question],retainedQuestions:[question],questionHistory:[{...question,id:'async:confirmed',state:'answered' as const,answers:{q:['本机']}}]};
  expect(interactionCandidates(view,new Set())).toEqual([]);
  expect(summarizeCodexControls('thread',view,null,new Set(),true,'')).toMatchObject({questions:0,total:0});
});
it('leaves a compact question record in the conversation and moves all answer controls to session interactions',()=>{
  const html=renderToStaticMarkup(<SessionConversation application="codex" items={[]} questionHistory={{items:[question]}}/>);
  expect(html).toContain('保存到哪里？');
  expect(html).toContain('在会话交互中回答');
  expect(html).not.toContain('class="codex-choice-options"');
  expect(html).not.toContain('<form');
});
