import {describe,expect,it} from 'vitest';
import {projectNativeItem} from '../src/server/agent-workbench/items.js';

describe('Codex native item projection',()=>{
 it('keeps MCP public output without exposing invocation arguments or private result metadata',()=>{
  const message=projectNativeItem({id:'mcp-1',type:'mcpToolCall',server:'files',tool:'read',status:'completed',arguments:{token:'PRIVATE_ARGUMENT'},result:{content:[{type:'text',text:'Found the requested paragraph'}],structuredContent:{secret:'PRIVATE_STRUCTURED'},_meta:{token:'PRIVATE_META'}},error:null},'turn-a');
  expect(message).toMatchObject({id:'mcp-1',turnId:'turn-a',kind:'mcpToolCall',role:'tool',activityStatus:'completed'});
  expect(message?.text).toContain('Found the requested paragraph');expect(JSON.stringify(message)).not.toContain('PRIVATE_');
 });
 it('keeps dynamic text output and reports unsupported media without passing embedded bytes',()=>{
  const m=projectNativeItem({id:'dynamic',type:'dynamicToolCall',tool:'draw',status:'completed',contentItems:[{type:'inputText',text:'Created drawing'},{type:'inputAudio',audioUrl:'data:audio/wav;base64,PRIVATE_AUDIO'}]},'turn-a');
  expect(m?.text).toContain('Created drawing');expect(m?.readWarning).toBe('attachment');expect(JSON.stringify(m)).not.toContain('PRIVATE_AUDIO');
 });
 it('preserves command output, exit code and file diffs for inspection',()=>{
  expect(projectNativeItem({id:'cmd',type:'commandExecution',command:'npm test',status:'failed',exitCode:7,aggregatedOutput:'One assertion failed'},'t')).toMatchObject({kind:'commandExecution',exitCode:7,activityStatus:'failed',text:expect.stringContaining('One assertion failed')});
  expect(projectNativeItem({id:'edit',type:'fileChange',status:'completed',changes:[{path:'/project/test.ts',kind:{type:'update',movePath:null},diff:'-before\n+after'}]},'t')?.text).toContain('-before\n+after');
 });
 it.each([
  [{id:'plan',type:'plan',text:'Implement and verify'},'plan','Implement and verify'],
  [{id:'search',type:'webSearch',query:'app server protocol',action:null,results:null},'webSearch','app server protocol'],
  [{id:'agents',type:'collabAgentToolCall',tool:'spawnAgent',status:'completed',prompt:'PRIVATE_AGENT_PROMPT',agentsStates:{}},'collabAgentToolCall','spawnAgent'],
  [{id:'child',type:'subAgentActivity',agentPath:'/review',kind:'spawn'},'subAgentActivity','子助手'],
  [{id:'compact',type:'contextCompaction'},'contextCompaction','上下文'],
  [{id:'review',type:'enteredReviewMode',review:'Review changed files'},'enteredReviewMode','Review changed files'],
  [{id:'output',type:'functionCallOutput',name:'calculate',output:'42'},'functionCallOutput','42'],
 ] as const)('does not silently drop %s',(input,kind,text)=>{
  const m=projectNativeItem(input,'t');expect(m?.kind).toBe(kind);expect(m?.text).toContain(text);expect(JSON.stringify(m)).not.toContain('PRIVATE_AGENT_PROMPT');
 });
 it('uses only the public reasoning summary and does not expose private content',()=>{
  const m=projectNativeItem({id:'reason',type:'reasoning',summary:['Checking the implementation'],content:['PRIVATE_REASONING']},'t');
  expect(m?.text).toBe('Checking the implementation');expect(JSON.stringify(m)).not.toContain('PRIVATE_REASONING');
 });
 it('preserves asynchronous questions and does not mark a live question as a final answer',()=>{
  const m=projectNativeItem({id:'q',type:'agentMessage',text:'Choose an output',phase:'final',delivery:'async',questions:[{title:'Which format?',options:['PDF','HTML']}]},'t');
  expect(m?.asyncQuestions).toEqual([{title:'Which format?',options:['PDF','HTML']}]);expect(m?.assistantPhase).not.toBe('final');
 });
 it.each([{moderated:true,display:{mode:'hide',version:1,replacement:{kind:'unknown'}}},{moderated:true,display:{mode:'block',version:1,reason:'unknown'}},{moderated:true,display:{mode:'newMode',version:2}}])('does not expose moderated content with an unsupported display contract',moderation=>{
  const m=projectNativeItem({id:'hidden',type:'agentMessage',text:'PRIVATE_ANSWER',questions:[{title:'PRIVATE_QUESTION',options:null}],moderation},'t');
  expect(m?.readWarning).toBe('unreadable');expect(JSON.stringify(m)).not.toContain('PRIVATE_');
 });
 it('retains an unknown item marker without serializing its payload',()=>{
  const m=projectNativeItem({id:'future',type:'futureTool',internal:{credential:'PRIVATE_SECRET'}},'t');
  expect(m).toMatchObject({id:'future',kind:'futureTool',readWarning:'unreadable'});expect(JSON.stringify(m)).not.toContain('PRIVATE_SECRET');
 });
 it('survives malformed fields and ignores items without a usable identity',()=>{
  expect(projectNativeItem({id:'x',type:'mcpToolCall',result:{content:'malformed'}},'t')).not.toBeNull();
  expect(projectNativeItem({id:'x',type:'reasoning',summary:[null,{},'visible']},'t')?.text).toBe('visible');
  for(const bad of [null,{},[],{id:5,type:'agentMessage'}])expect(projectNativeItem(bad,'t')).toBeNull();
 });
});
