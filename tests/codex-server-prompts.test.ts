import {expect,it} from 'vitest';
import {parseNativePrompt} from '../src/server/agent-workbench/prompts.js';
const id='11111111-1111-4111-8111-111111111111';
it('limits humanCommand and stdin approvals to the requested single action',()=>{
 for(const kind of ['humanCommand','writeStdin']){
  const p=parseNativePrompt(id,'item/commandExecution/requestApproval',{kind,command:'pwd'});
  expect(p.prompt.decisions).toEqual(['accept','decline','cancel']);
  expect(p.answer({promptId:id,decision:'accept'})).toEqual({decision:'accept'});
  expect(()=>p.answer({promptId:id,decision:'acceptForSession'} as never)).toThrow();
 }
});
it('grants only the requested permission profile for this turn and allows a no-permission reply',()=>{
 const p=parseNativePrompt(id,'item/permissions/requestApproval',{permissions:{network:{enabled:true},fileSystem:{read:['/project/data'],write:null}}});
 expect(p.answer({promptId:id,decision:'accept'})).toEqual({scope:'turn',permissions:{network:{enabled:true},fileSystem:{read:['/project/data'],write:null}}});
 expect(p.answer({promptId:id,decision:'decline'})).toEqual({scope:'turn',permissions:{}});
 expect(()=>parseNativePrompt(id,'item/permissions/requestApproval',{permissions:{network:{enabled:true,extra:'all'}}})).toThrow();
});
it('validates typed MCP form values and sends cancellation without field contents',()=>{
 const p=parseNativePrompt(id,'mcpServer/elicitation/request',{mode:'form',message:'Details',requestedSchema:{type:'object',required:['count','region'],properties:{count:{type:'integer',minimum:1,maximum:3},region:{type:'string',enum:['east','west']},enabled:{type:'boolean'}}}});
 expect(p.answer({promptId:id,answers:{count:'2',region:'east',enabled:'false'}})).toEqual({action:'accept',content:{count:2,region:'east',enabled:false},_meta:null});
 expect(()=>p.answer({promptId:id,answers:{count:'4',region:'east'}})).toThrow();
 expect(()=>p.answer({promptId:id,answers:{count:'2',region:'wrong'}})).toThrow();
 expect(p.answer({promptId:id,decision:'cancel',answers:{count:'2'}})).toEqual({action:'cancel',content:null,_meta:null});
 expect(()=>parseNativePrompt(id,'mcpServer/elicitation/request',{mode:'form',requestedSchema:{type:'object',properties:{nested:{type:'object'}}}})).toThrow();
});
it('offers only safe user-opened elicitation URLs and never claims login success automatically',()=>{
 const p=parseNativePrompt(id,'mcpServer/elicitation/request',{mode:'url',message:'Sign in',url:'https://example.test/login'});
 expect(p.prompt.url).toBe('https://example.test/login');expect(p.answer({promptId:id,decision:'cancel'})).toEqual({action:'cancel',content:null,_meta:null});
 for(const url of ['javascript:alert(1)','file:///etc/passwd','https://user:secret@example.test'])expect(()=>parseNativePrompt(id,'mcpServer/elicitation/request',{mode:'url',url})).toThrow();
});
