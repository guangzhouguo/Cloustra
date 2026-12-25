import {describe,it,expect,vi} from 'vitest';
import {readNativeCapabilities} from '../src/server/native-app-capabilities';
import {NativeChatGateway} from '../src/server/uw-chatgpt/native-gateway';

function catalog(target='chatgptWorkCloud') {
 const shape=(properties:Record<string,string>,required:string[])=>({type:'object',properties:Object.fromEntries(Object.entries(properties).map(([key,type])=>[key,{type}])),required});
 const tools={list_threads:{inputSchema:shape({limit:'integer'},[])},read_thread:{inputSchema:shape({threadId:'string',cursor:'string',turnLimit:'integer',includeOutputs:'boolean',maxOutputCharsPerItem:'integer'},['threadId'])},send_message_to_thread:{inputSchema:shape({threadId:'string',prompt:'string'},['threadId','prompt'])}};
 return {name:'codex_app',runtimeStatus:'connected',toolsError:null,tools:{...tools,create_thread:{name:'create_thread',inputSchema:{type:'object',properties:{prompt:{type:'string'},title:{type:'string'},target:{anyOf:[{type:'object',properties:{type:{type:'string',enum:[target]}},required:['type']}]}},required:['prompt','target']}}}};
}
describe('native desktop capabilities',()=>{
 it('does not equate listing history with send, create or desktop mode control',()=>{
  const server=catalog();delete (server.tools as any).send_message_to_thread;delete (server.tools as any).create_thread;
  expect(readNativeCapabilities([server])).toMatchObject({canRead:true,canSend:false,canCreateWork:false});
 });
 it('recognizes the advertised cloud Work target, not a similarly named local target',()=>{
  expect(readNativeCapabilities([catalog()])).toMatchObject({canRead:true,canSend:true,canCreateWork:true});
  expect(readNativeCapabilities([catalog('projectless')]).canCreateWork).toBe(false);
 });
 it('fails closed for missing servers, duplicate servers, startup failures and malformed tool records',()=>{
  for(const servers of [[],[catalog(),catalog()],[{...catalog(),runtimeStatus:'failed'}],[{...catalog(),toolsError:'private raw error'}],[{...catalog(),tools:[]}],[{...catalog(),name:'another_server'}]]){
   expect(readNativeCapabilities(servers)).toMatchObject({canRead:false,canSend:false,canCreateWork:false});
   expect(JSON.stringify(readNativeCapabilities(servers))).not.toContain('private raw error');
  }
 });
 it('rejects changed creation contracts that require extra parameters',()=>{
  const server=catalog();server.tools.create_thread.inputSchema.required.push('newRequiredField');
  expect(readNativeCapabilities([server]).canCreateWork).toBe(false);
  const scoped=catalog();scoped.tools.create_thread.inputSchema.properties.target.anyOf[0].required.push('projectId');
  expect(readNativeCapabilities([scoped]).canCreateWork).toBe(false);
 });
 it('does not advertise sending when the native schema requires fields the host cannot provide',()=>{
  const server=catalog();server.tools.send_message_to_thread.inputSchema.required.push('hostId');
  expect(readNativeCapabilities([server])).toMatchObject({canRead:true,canSend:false,canCreateWork:false});
  const changed=catalog();changed.tools.send_message_to_thread.inputSchema.properties.prompt.type='object';
  expect(readNativeCapabilities([changed]).canSend).toBe(false);
 });
 it('rejects incompatible argument bounds and unhandled constraints before dispatch',()=>{
  for(const constraint of [{maxLength:1},{minLength:200000},{pattern:'^other$'},{format:'email'},{maxLength:'unreadable'}]){
   const server=catalog();Object.assign(server.tools.send_message_to_thread.inputSchema.properties.prompt,constraint);
   expect(readNativeCapabilities([server]).canSend).toBe(false);
  }
  const valid=catalog();Object.assign(valid.tools.send_message_to_thread.inputSchema.properties.prompt,{minLength:1,maxLength:180000});
  expect(readNativeCapabilities([valid]).canSend).toBe(true);
  const read=catalog();Object.assign(read.tools.read_thread.inputSchema.properties.turnLimit,{maximum:5});
  expect(readNativeCapabilities([read]).canRead).toBe(false);
 });
 it('never guesses a creation target from a description or a nested unrelated schema',()=>{
  const server=catalog('project');
  (server.tools.create_thread.inputSchema as any).description='chatgptWorkCloud';
  (server.tools.create_thread.inputSchema as any).properties.unrelated={enum:['chatgptWorkCloud']};
  expect(readNativeCapabilities([server]).canCreateWork).toBe(false);
 });
 it('refreshes capabilities before an external write and proves rejected preflight was not sent',async()=>{
  const capabilities=vi.fn().mockResolvedValueOnce(readNativeCapabilities([catalog()])).mockResolvedValue(readNativeCapabilities([]));
  const call=vi.fn();const gateway=new NativeChatGateway({nativeAppCapabilities:capabilities,nativeAppTool:call});
  expect((await gateway.capabilities('context')).canSend).toBe(true);
  await expect(gateway.call('context','send_message_to_thread',{threadId:'chat',prompt:'hello'})).rejects.toMatchObject({delivery:'not-sent'});
  expect(capabilities).toHaveBeenCalledTimes(2);expect(call).not.toHaveBeenCalled();
 });
 it('keeps readback available when writes disappear, without classifying tool errors as unsent',async()=>{
  const server=catalog();delete (server.tools as any).send_message_to_thread;
  const call=vi.fn().mockResolvedValue({structuredContent:{thread:{id:'chat'}}});
  const gateway=new NativeChatGateway({nativeAppCapabilities:async()=>readNativeCapabilities([server]),nativeAppTool:call});
  expect(await gateway.call('context','read_thread',{threadId:'chat',turnLimit:10,includeOutputs:true,maxOutputCharsPerItem:20000})).toEqual({thread:{id:'chat'}});
  const rejected=new NativeChatGateway({nativeAppCapabilities:async()=>readNativeCapabilities([catalog()]),nativeAppTool:async()=>({isError:true})});
  await expect(rejected.call('context','send_message_to_thread',{threadId:'chat',prompt:'hello'})).rejects.not.toHaveProperty('delivery','not-sent');
 });
 it('marks local argument rejection as unsent before discovery or dispatch',async()=>{
  const capabilities=vi.fn(),call=vi.fn();const gateway=new NativeChatGateway({nativeAppCapabilities:capabilities,nativeAppTool:call});
  await expect(gateway.call('context','send_message_to_thread',{threadId:'chat',prompt:'',model:'override'})).rejects.toMatchObject({delivery:'not-sent'});
  expect(capabilities).not.toHaveBeenCalled();expect(call).not.toHaveBeenCalled();
 });
});
