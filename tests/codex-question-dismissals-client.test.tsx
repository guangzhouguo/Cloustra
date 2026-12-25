import {expect,it} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import {CodexInteractionCard,CodexIgnoredQuestions,buildCodexDismiss,submitCodexDismiss,interactionCandidates,summarizeCodexControls} from '../src/client/CodexInteractions';
import type {CodexInteraction} from '../src/shared/codex-interactions';
const question:CodexInteraction={id:'async:one',threadId:'thread',turnId:'turn',sourceItemId:'native',state:'unanswered',canIgnore:true,kind:'question',title:'Question',blocking:false,questions:[{id:'q',header:'',question:'Where?',isOther:true,isSecret:false,options:null}]};
it('exposes ignore only for eligible nonblocking async cards and excludes ignored cards from pending counts',()=>{
  const render=(item:CodexInteraction)=>renderToStaticMarkup(<CodexInteractionCard item={item} persistent enabled onAnswer={async()=>{}} onIgnore={async()=>{}}/>);
  expect(render(question)).toContain('忽略此项');
  for(const item of [{...question,canIgnore:undefined},{...question,blocking:true},{...question,state:'pending' as const},{...question,responding:true},{...question,kind:'approval' as const}])expect(render(item)).not.toContain('忽略此项');
  const ignored={...question,state:'ignored' as const},view={threadId:'thread',items:[question],questionHistory:[ignored]};
  expect(interactionCandidates(view,new Set())).toEqual([]);
  expect(summarizeCodexControls('thread',view,null,new Set(),true,'')).toMatchObject({questions:0,total:0});
  const html=renderToStaticMarkup(<CodexIgnoredQuestions items={[ignored]} enabled onRestore={async()=>{}}/>);
  expect(html).toContain('已忽略 · 1');expect(html).toContain('恢复待处理');expect(html).toContain('Where?');
});
it('builds explicit scoped eligible IDs and refuses old-host capabilities, pending answers or a different session',()=>{
  expect(buildCodexDismiss('thread',[question])).toEqual({requestIds:['async:one']});
  for(const item of [{...question,threadId:'other'},{...question,canIgnore:undefined},{...question,state:'pending' as const},{...question,responding:true},{...question,blocking:true}])expect(()=>buildCodexDismiss('thread',[item])).toThrow();
  expect(buildCodexDismiss('thread',[{...question,state:'ignored'}],true)).toEqual({requestIds:['async:one'],restore:true});
});
it('requires exact per-ID acknowledgements and leaves uncertain responses rejected for authoritative refresh',async()=>{
  const body={requestIds:['async:one','async:two']},calls:unknown[]=[];
  const post=async(path:string,input:unknown)=>{calls.push({path,input});return {threadId:'thread',nativePanel:'unsupported',items:[{requestId:'async:one',status:'ignored'},{requestId:'async:two',status:'unavailable'}]};};
  expect((await submitCodexDismiss('thread',body,post)).items).toHaveLength(2);
  expect(calls).toEqual([{path:'/api/apps/codex/sessions/thread/interactions/dismiss',input:body}]);
  for(const result of [null,{threadId:'other',nativePanel:'unsupported',items:[]},{threadId:'thread',nativePanel:'closed',items:[]},{threadId:'thread',nativePanel:'unsupported',items:[{requestId:'async:one',status:'ignored'},{requestId:'async:one',status:'ignored'}]},{threadId:'thread',nativePanel:'unsupported',items:[{requestId:'async:one',status:'ignored'},{requestId:'later',status:'ignored'}]}])await expect(submitCodexDismiss('thread',body,async()=>result)).rejects.toThrow();
  await expect(submitCodexDismiss('thread',body,async()=>{throw Error('disconnected');})).rejects.toThrow('disconnected');
  expect(calls).toHaveLength(1);
});
