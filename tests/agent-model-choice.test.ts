import {expect,it} from 'vitest';
import type {CodexDelivery} from '../src/shared/codex-sync';
import {lastAntigravityRequest} from '../src/client/agent-model-choice';

const base:CodexDelivery={id:'m',threadId:'a',requestId:'r',createdAt:'',updatedAt:'',text:'',
 status:'completed',error:null,turnId:'t',model:'gemini-4-neon-xhigh'};

it('restores only the latest verified ordinary model request for the current conversation',()=>{
 expect(lastAntigravityRequest('a',[
  {...base,threadId:'b',model:'flash'},
  {...base,steerTarget:'a'.repeat(64),model:undefined},
  {...base,status:'failed',turnId:null,model:'pro'},
  {...base,status:'delivery_unknown',model:'pro'},
  {...base,status:'submitting',model:'pro'},
  base
 ])).toBe(base.model);
 for(const status of ['accepted','interrupted','failed'] as const){
  expect(lastAntigravityRequest('a',[{...base,status,model:'pro'},base])).toBe('pro');
 }
 expect(lastAntigravityRequest('a',[{...base,status:'running',model:'flash'},base])).toBe('flash');
});

it('does not resurrect an older choice after a return to default or an unrecognized model',()=>{
 for(const model of ['default',undefined,'gemini-4-neon','unrecognized']){
  expect(lastAntigravityRequest('a',[{...base,model},base])).toBeUndefined();
 }
});
