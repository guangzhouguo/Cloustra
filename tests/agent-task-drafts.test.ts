import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {readAgentDraft,writeAgentDraft,discardAgentDraft,otherAgentDrafts} from '../src/client/agent-task-drafts';
import {setAccountScope} from '../src/client/computer-scope';
import {executionPlanSchema,minimumTextPlan,planFieldPath} from '../src/shared/gpt-plan-schema';
beforeEach(()=>{const data=new Map<string,string>();vi.stubGlobal('localStorage',{get length(){return data.size;},key:(index:number)=>[...data.keys()][index]??null,getItem:(key:string)=>data.get(key)??null,setItem:(key:string,value:string)=>data.set(key,value),removeItem:(key:string)=>data.delete(key)});});
afterEach(()=>{setAccountScope(null);vi.unstubAllGlobals();});
it('keeps composers, task versions and computer accounts separate without task writes',()=>{
 writeAgentDraft('composer:text',{objective:'未提交的文字'});writeAgentDraft('composer:plan','{"version":1}');
 writeAgentDraft('review:text:a:digest1','第一版意见');writeAgentDraft('review:text:a:digest2','第二版意见');
 expect(readAgentDraft('review:text:b:digest1')).toBeNull();expect(readAgentDraft('composer:plan')?.value).toBe('{"version":1}');
 expect(otherAgentDrafts('review:text:a:','review:text:a:digest2')).toHaveLength(1);
 discardAgentDraft('review:text:a:digest2');expect(readAgentDraft('review:text:a:digest1')?.value).toBe('第一版意见');
 setAccountScope('11111111-1111-4111-8111-111111111111');expect(readAgentDraft('composer:text')).toBeNull();
});
it('tolerates unavailable or malformed local storage without losing editability',()=>{
 vi.stubGlobal('localStorage',{getItem:()=>'{broken',setItem:()=>{throw Error('quota');},removeItem:()=>{throw Error('disabled');}});
 expect(readAgentDraft('composer:plan')).toBeNull();expect(writeAgentDraft('composer:plan','still editing').value).toBe('still editing');expect(()=>discardAgentDraft('composer:plan')).not.toThrow();
});
it('locates missing plan fields and invalid dependency paths before any request',()=>{
 const missing=executionPlanSchema.safeParse({...minimumTextPlan,target:{kind:'text'}});expect(missing.success).toBe(false);
 if(!missing.success)expect(missing.error.issues.map(i=>planFieldPath(i.path))).toContain('target.expert');
 const dependencies=executionPlanSchema.safeParse({...minimumTextPlan,steps:[{id:'a',instruction:'处理',dependsOn:['future']}]});expect(dependencies.success).toBe(false);
 if(!dependencies.success)expect(dependencies.error.issues.map(i=>planFieldPath(i.path))).toContain('steps[0].dependsOn');
 expect(executionPlanSchema.safeParse(minimumTextPlan).success).toBe(true);
});
