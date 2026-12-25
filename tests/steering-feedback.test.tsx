import {expect,it} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import {canIgnoreCodexQuestion,CodexInteractionCard,CodexQueuePanel} from '../src/client/CodexInteractions';
import type {CodexInteraction} from '../src/shared/codex-interactions';
import type {CodexDelivery} from '../src/shared/codex-sync';

const uncertain:CodexInteraction={id:'async:old',threadId:'thread',turnId:'old-turn',sourceItemId:'question',kind:'question',title:'旧问题',questions:[{id:'question',header:'',question:'是否实施？',isOther:true,isSecret:false,options:null}],state:'pending',responding:true,deliveryStatus:'delivery_unknown',canIgnore:true,blocking:false,detail:'送达情况待核实'};
it('enables ignoring a host-eligible uncertain question while keeping answer and approval actions locked',()=>{
 expect(canIgnoreCodexQuestion(uncertain)).toBe(true);
 expect(canIgnoreCodexQuestion({...uncertain,canIgnore:false})).toBe(false);
 expect(canIgnoreCodexQuestion({...uncertain,deliveryStatus:'queued'})).toBe(false);
 expect(canIgnoreCodexQuestion({...uncertain,kind:'approval',blocking:true})).toBe(false);
 const html=renderToStaticMarkup(<CodexInteractionCard item={uncertain} enabled persistent onAnswer={async()=>{throw Error('must not answer');}} onIgnore={async()=>{}}/>);
 expect(html).toMatch(/<button[^>]*codex-question-ignore[^>]*>忽略此项/);
 expect(html).not.toMatch(/<button[^>]*codex-question-ignore[^>]*disabled/);
 expect(html).not.toContain('提交选择');
});
it('keeps uncertain receipts in the journal instead of rendering them as endlessly active sends',()=>{
 const receipt:CodexDelivery={id:'receipt',threadId:'thread',requestId:'request',text:'旧的交互回答',status:'delivery_unknown',turnId:null,queueId:null,createdAt:'2026-11-10T00:00:00Z',updatedAt:'2026-11-10T00:00:01Z',error:'未确认送达'};
 const panel=(pendingDeliveries:CodexDelivery[])=>renderToStaticMarkup(<CodexQueuePanel view={null} enabled busy={{}} pendingDeliveries={pendingDeliveries} onAction={async()=>{}} onRefresh={()=>{}} notice="" error=""/>);
 expect(panel([receipt])).toBe('');
 expect(panel([{...receipt,text:'<send_user_message_question_reply>[{"questionItemId":"question","question":"是否实施？","answer":"A"}]</send_user_message_question_reply>'}])).toBe('');
 expect(panel([{...receipt,status:'submitting'}])).not.toMatch(/主机已接收|send-progress/);
 expect(receipt.status).toBe('delivery_unknown');
});
