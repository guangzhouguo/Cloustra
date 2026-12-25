import {expect,it} from 'vitest';
import {createServer} from 'node:http';
import {mkdtemp,mkdir,readFile,rm,stat,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {zstdDecompressSync} from 'node:zlib';
import {phoneCodexPlanner} from '../src/server/phone-codex';
import {CodexServerConnection,type ServerRpc} from '../src/server/agent-workbench/connection';

it.runIf(process.platform==='win32'&&!!process.env.BUTLER_WINDOWS_CODEX_TEST_BIN)('renews the canonical fixture login before each isolated Windows phone turn',async()=>{
 const root=await mkdtemp(join(tmpdir(),'phone-native-')),home=join(root,'home');
 const answer={action:'status',reply:''},sent=JSON.stringify(answer);
 const content={id:'msg_phone',type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:sent,annotations:[]}]};
 const response={id:'resp_phone',object:'response',model:'fixture',status:'completed',output:[content],usage:{input_tokens:1,output_tokens:1,total_tokens:2}};
 let requestBody='',requests=0;
 const service=createServer(async(req,res)=>{
  if(req.method!=='POST'||!req.url?.endsWith('/responses')){res.writeHead(404).end();return;}
  const chunks:Buffer[]=[];for await(const part of req)chunks.push(part);const body=Buffer.concat(chunks);
  requestBody=(req.headers['content-encoding']==='zstd'?zstdDecompressSync(body):body).toString();requests++;
  const events=[{type:'response.created',response:{...response,status:'in_progress',output:[]}},{type:'response.output_item.added',output_index:0,item:{...content,status:'in_progress',content:[]}},
   {type:'response.output_text.delta',item_id:content.id,output_index:0,content_index:0,delta:sent},{type:'response.output_item.done',output_index:0,item:content},{type:'response.completed',response}];
  res.writeHead(200,{'Content-Type':'text/event-stream'});res.end(events.map(event=>'event: '+event.type+'\ndata: '+JSON.stringify(event)+'\n\n').join(''));
 });
 try{
  await mkdir(home);
  await new Promise<void>(done=>service.listen(0,'127.0.0.1',done));
  const address=service.address();if(!address||typeof address==='string')throw Error('Missing fixture port');
  const binary=process.env.BUTLER_WINDOWS_CODEX_TEST_BIN!,proxy='http://127.0.0.1:1';
  const endpoint='http://127.0.0.1:'+address.port+'/v1';
  const env={...process.env,CODEX_HOME:home,
   HTTP_PROXY:proxy,HTTPS_PROXY:proxy,ALL_PROXY:proxy,NO_PROXY:'127.0.0.1,localhost',http_proxy:proxy,https_proxy:proxy,all_proxy:proxy,no_proxy:'127.0.0.1,localhost'};
  const auth=join(home,'auth.json');
  await writeFile(auth,JSON.stringify({OPENAI_API_KEY:'sk-fixture-original'}));
  const directory=join(root,'phone'),denied=phoneCodexPlanner(directory,()=>binary,async()=>{},{environment:env});
  await expect(denied('fixture device status','')).rejects.toThrow(/登录 Codex/);
  expect(requests).toBe(0);
  await writeFile(join(home,'AGENTS.md'),'PHONE_PRIVATE_INSTRUCTION_MARKER');
  let rotations=0;
  const plan=phoneCodexPlanner(directory,()=>binary,async()=>{},{environment:env,connect:options=>{
   const rpc=new CodexServerConnection({...options,args:['app-server','--listen','stdio://','-c','openai_base_url='+JSON.stringify(endpoint),'-c','model_providers.openai.supports_websockets=false']});
   // A synthetic API-key write exercises the same native atomic replacement
   // used by renewal, without contacting a real ChatGPT account.
   const request:ServerRpc['request']=async<T>(method:string,params:Record<string,unknown>={})=>{
    if(method!=='account/read')return rpc.request<T>(method,params);
    if(params.refreshToken){
     expect(options.home).toBeUndefined();expect((await stat(auth)).nlink).toBe(1);
     await rpc.request('account/login/start',{type:'apiKey',apiKey:'sk-fixture-rotation-'+(++rotations)});
    }
    expect((await rpc.request<{account:{type:string}}>(method,{refreshToken:false})).account.type).toBe('apiKey');
    return {account:{type:'chatgpt'}} as T;
   };
   return {request,onEvent:rpc.onEvent.bind(rpc),respond:rpc.respond.bind(rpc),reject:rpc.reject.bind(rpc),close:()=>rpc.close()};
  }});
  expect(await Promise.all([plan('fixture device status',''),plan('fixture device status two','')])).toEqual([answer,answer]);
  expect(rotations).toBe(2);expect(requests).toBe(2);expect(await readFile(auth,'utf8')).toContain('sk-fixture-rotation-2');
  expect(requestBody).toContain('fixture device status two');expect(requestBody).not.toContain('PHONE_PRIVATE_INSTRUCTION_MARKER');
  const offered=JSON.stringify(JSON.parse(requestBody).tools??[]);
  expect(offered).not.toMatch(/"(?:exec|exec_command|spawn_agent|write_stdin|apply_patch|local_shell|web_search(?:_preview)?)"/);
  expect((await stat(auth)).nlink).toBe(1);
 }finally{
  service.closeAllConnections();await new Promise<void>(done=>service.close(()=>done()));
  await rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:150});
 }
},120000);
