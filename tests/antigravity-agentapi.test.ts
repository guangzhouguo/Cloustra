import {EventEmitter} from 'node:events';
import {isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {agentApiAvailable,runAgentApi,type AgentApiCommand} from '../src/server/antigravity-agentapi';

const mocks=vi.hoisted(()=>({execFile:vi.fn(),canonical:vi.fn(),lstat:vi.fn(),access:vi.fn()}));
vi.mock('node:child_process',()=>({execFile:mocks.execFile}));
vi.mock('node:fs',()=>({
  lstatSync:mocks.lstat,accessSync:mocks.access,realpathSync:Object.assign((path:string)=>path,{native:mocks.canonical}),constants:{X_OK:1}
}));

const id='fdb794ef-158f-4880-b919-7b58c22fc47b';
const other='fdb794ef-158f-4880-b919-7b58c22fc47c';
const text='你好\n"$(echo test); & |"';
const uri=process.platform==='win32'?'file:///C:/Projects/one%20two':'file:///Projects/one%20two';
const metadata=(workspaceUris:unknown,conversationId?:string)=>({
  response:{conversationMetadata:{metadata:{projectId:'desktop',workspaceUris,conversationId}}}
});
function reply(value:unknown,started=true){
  mocks.execFile.mockImplementation((_file,_args,_options,done)=>{
    const child=new EventEmitter();
    queueMicrotask(()=>{
      if(started)child.emit('spawn');
      if(value instanceof Error)done(value);
      else done(null,typeof value==='string'?value:JSON.stringify(value));
    });
    return child;
  });
}
beforeEach(()=>{
  vi.stubEnv('ANTIGRAVITY_LS_ADDRESS','test-sidecar');
  mocks.canonical.mockImplementation(path=>path);
  mocks.lstat.mockReturnValue({isFile:()=>true,mode:0o755});
});
afterEach(()=>{vi.unstubAllEnvs();vi.resetAllMocks();});

it('requires a sidecar host and an executable at a fixed installation path',async()=>{
  vi.stubEnv('ANTIGRAVITY_LS_ADDRESS',undefined);
  expect(agentApiAvailable()).toBe(false);
  await expect(runAgentApi({op:'new',text})).rejects.toMatchObject({delivery:'not-sent'});
  vi.stubEnv('ANTIGRAVITY_LS_ADDRESS','test-sidecar');
  expect(agentApiAvailable()).toBe(true);
  mocks.canonical.mockReturnValue('/untrusted/replacement');
  expect(agentApiAvailable()).toBe(false);
  await expect(runAgentApi({op:'send',id,text})).rejects.toMatchObject({delivery:'not-sent'});
  mocks.canonical.mockImplementation(path=>path);
  mocks.access.mockImplementation(()=>{throw Error('not executable');});
  expect(agentApiAvailable()).toBe(false);
  expect(mocks.execFile).not.toHaveBeenCalled();
});

it('uses a single absolute executable and preserves the title and message as separate arguments',async()=>{
  reply({response:{newConversation:{conversationId:id}}});
  const title='研究 & tests';
  await expect(runAgentApi({op:'new',text,title,model:'flash_lite'})).resolves.toEqual({id});
  const [path,args,options]=mocks.execFile.mock.calls[0];
  expect(isAbsolute(path)).toBe(true);
  expect(path).toMatch(/[\\/]language_server(?:\.exe)?$/);
  expect(args).toEqual(['agentapi','new-conversation','--model=flash_lite','--title='+title,text]);
  expect(options).toMatchObject({shell:false,windowsHide:true,timeout:12_000,maxBuffer:256*1024});
  expect(options).not.toHaveProperty('env');
});

it('reads only the requested conversation and a single local file workspace',async()=>{
  reply(metadata([uri]));
  await expect(runAgentApi({op:'metadata',id})).resolves.toEqual({id,workspaceUri:uri});
  expect(mocks.execFile.mock.calls[0][1]).toEqual(['agentapi','get-conversation-metadata',id]);
  for(const bad of [metadata([]),metadata([uri,uri]),metadata([uri],other),metadata([null]),
    metadata(['https://example.org']),metadata(['file://remote/folder']),metadata([uri+'/%2e%2e/other']),
    metadata([uri+'/%00']),metadata([uri+'?query']),metadata([uri+'/%2F']),metadata([uri+'/%x']),{}]){
    reply(bad);
    await expect(runAgentApi({op:'metadata',id})).rejects.toMatchObject({delivery:'not-sent'});
  }
});

it('selects only the verified workspace from multi-folder agentapi metadata and keeps the grant off the command line',async()=>{
  const parent=uri.slice(0,uri.lastIndexOf('/')),cwd=fileURLToPath(uri);
  mocks.lstat.mockReturnValue({isFile:()=>true,isDirectory:()=>true,mode:0o755});
  for(const uris of [[parent,uri],[uri,parent]]){
    reply(metadata(uris,id));
    await expect(runAgentApi({op:'metadata',id},cwd)).resolves.toEqual({id,workspaceUri:uri});
    expect(mocks.execFile.mock.calls.at(-1)?.[1]).toEqual(['agentapi','get-conversation-metadata',id]);
    await expect(runAgentApi({op:'metadata',id})).rejects.toMatchObject({delivery:'not-sent'});
  }
  for(const bad of [metadata([parent]),metadata([parent,uri+'2']),metadata([uri,parent],other),
    metadata([parent,uri,parent]),metadata([uri,uri.replace('one','%6fne')]),metadata([uri,null]),
    metadata(['file://server/folder',uri]),metadata([uri,'ssh://host/remote']),metadata([uri,parent+'/%2e%2e'])]){
    reply(bad);
    await expect(runAgentApi({op:'metadata',id},cwd)).rejects.toMatchObject({delivery:'not-sent'});
  }
});

it('continues as user on the selected ID and returns no delivery claim for the echo',async()=>{
  reply({response:{sendMessage:{recipientId:id,content:text}}});
  await expect(runAgentApi({op:'send',id,text,model:'pro'})).resolves.toEqual({id});
  expect(mocks.execFile.mock.calls[0][1]).toEqual(['agentapi','send-message','--as-user','--model=pro',id,text]);
  for(const bad of [{recipientId:other,content:text},{recipientId:id,content:'wrong'},{}]){
    reply({response:{sendMessage:bad}});
    await expect(runAgentApi({op:'send',id,text})).rejects.toMatchObject({delivery:'unknown'});
  }
});

it('uses a single exact --model argument for named efforts on new and existing conversations',async()=>{
  reply({response:{newConversation:{conversationId:id}}});
  await runAgentApi({op:'new',text,model:'gemini-helium-high'});
  reply({response:{sendMessage:{recipientId:id,content:text}}});
  await runAgentApi({op:'send',id,text,model:'gemini-4-neon-xhigh'});
  await runAgentApi({op:'send',id,text});
  expect(mocks.execFile.mock.calls.map(([,args])=>args)).toEqual([
    ['agentapi','new-conversation','--model=gemini-helium-high',text],
    ['agentapi','send-message','--as-user','--model=gemini-4-neon-xhigh',id,text],
    ['agentapi','send-message','--as-user',id,text]
  ]);
});

it('rejects untrusted command variants, flags and invalid payloads before launching the CLI',async()=>{
  const invalid=[
    {op:'shell',text},{op:'new',text,profile:'other'},{op:'send',id,text,model:'custom'},
    {op:'new',text,model:'gemini-4-neon'},{op:'send',id,text,model:'gemini-4-carbon-xhigh'},
    {op:'send',id,text,model:'gemini-4-neon-xhigh --profile=other'},{op:'new',text,model:'gemini-helium-high\n'},
    {op:'new',text,model:'pro',reasoningLevel:'high'},{op:'send',id,text,access:'auto'},
    {op:'send',id:'--help',text},{op:'metadata',id:id+'/path'},{op:'new',text:'--profile=other'},
    {op:'new',text:'   '},{op:'new',text:'hello\0there'},{op:'new',text:'\ud800'},
    {op:'new',text,title:'x\ny'},{op:'new',text,title:'x'.repeat(201)},{op:'new',text:'x'.repeat(64_001)}
  ];
  for(const input of invalid)
    await expect(runAgentApi(input as AgentApiCommand)).rejects.toMatchObject({delivery:'not-sent'});
  expect(mocks.execFile).not.toHaveBeenCalled();
});

it('redacts errors, reports uncertain native writes and never retries them automatically',async()=>{
  const failure=Error('sensitive command and stderr');
  reply(failure,false);
  await expect(runAgentApi({op:'new',text})).rejects.toMatchObject({delivery:'not-sent'});
  for(const value of [failure,'malformed response',{error:'sensitive error'},{response:{newConversation:{conversationId:'wrong'}}}]){
    reply(value);
    await expect(runAgentApi({op:'new',text})).rejects.toMatchObject({delivery:'unknown',message:expect.not.stringContaining('sensitive')});
  }
  expect(mocks.execFile).toHaveBeenCalledTimes(5);
});
