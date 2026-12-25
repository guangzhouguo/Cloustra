import {expect,it} from 'vitest';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHarnessDriver} from '../src/server/adapters/harness';
import {createUwDriver} from '../src/server/uw/driver';
import {discoverGuide,sessionTopics} from '../src/shared/product-guide';

// Real official SDK/profile and local tool execution; only the model provider
// is controlled. No production credential, user file, or public model call.
it.each([['Cloustra',createHarnessDriver],['UW',createUwDriver]] as const)('%s executes a real full-profile bash tool and cancels a pending next turn',async(kind,factory)=>{
 const home=await mkdtemp(join(tmpdir(),'harness-tools-')),workspace=join(home,'workspace');await mkdir(workspace);await mkdir(join(home,'dist/server/server'),{recursive:true});
 await writeFile(join(home,'dist/server/server/mcp.js'),`import readline from 'node:readline';readline.createInterface({input:process.stdin}).on('line',line=>{const r=JSON.parse(line);if(r.id===undefined)return;const result=r.method==='initialize'?{protocolVersion:r.params.protocolVersion,capabilities:{tools:{}},instructions:${JSON.stringify(discoverGuide)},serverInfo:{name:'fixture',version:'1'}}:r.method==='tools/list'?{tools:[]}:{};process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,result})+'\\n');});`);
 const terms=[discoverGuide,...['mspace','browser'].map(id=>sessionTopics(id)[0].description)].map(text=>JSON.stringify(text).slice(1,-1));
 const observed:{counts:number[],inMessages:boolean,hasInput:boolean}[]=[];
 let requests=0,tools:string[]=[],toolResult=false,holdNext=false,actionMode=false;const provider=createServer(async(req,res)=>{try{
  let raw='';for await(const chunk of req)raw+=chunk;const body=JSON.parse(raw);requests++;
  if(kind==='Cloustra'){
   const system=JSON.stringify(body.system??''),messages=JSON.stringify(body.messages);
   observed.push({counts:terms.map(t=>system.split(t).length-1),inMessages:terms.some(t=>messages.includes(t)),hasInput:system.includes('turn-fixture')});
  }
  if(holdNext)return;tools=(body.tools??[]).map((tool:any)=>tool.name);
  const bash=(body.tools??[]).find((tool:any)=>tool.name==='bash');const first=!body.messages?.some((m:any)=>m.role==='user'&&Array.isArray(m.content)&&m.content.some((b:any)=>b.type==='tool_result'));
  let block:any;const action=(body.tools??[]).find((tool:any)=>tool.name.endsWith('__send_to_selected_session'));if(first&&actionMode&&action){block={type:'tool_use',id:'call_action',name:action.name,input:{message:'Explicit selected-session request'}};}else if(first&&bash){const props=bash.input_schema?.properties??{},values:Record<string,unknown>={command:"printf full-harness > proof.txt",description:'Write a disposable verification file',workdir:workspace,timeoutMs:5000,timeout:5000};const input=Object.fromEntries(Object.entries(values).filter(([name])=>name in props));block={type:'tool_use',id:'call_fixture',name:bash.name,input};}else{toolResult=!first;block={type:'text',text:'工具执行完成。'};}
  res.writeHead(200,{'Content-Type':'text/event-stream'});const event=(type:string,data:unknown)=>res.write('event: '+type+'\ndata: '+JSON.stringify(data)+'\n\n');
  event('message_start',{type:'message_start',message:{id:'msg_'+requests,type:'message',role:'assistant',model:body.model,content:[],stop_reason:null,stop_sequence:null,usage:{input_tokens:10,output_tokens:0}}});
  event('content_block_start',{type:'content_block_start',index:0,content_block:block.type==='tool_use'?{...block,input:{}}:{type:'text',text:''}});
  event('content_block_delta',{type:'content_block_delta',index:0,delta:block.type==='tool_use'?{type:'input_json_delta',partial_json:JSON.stringify(block.input)}:{type:'text_delta',text:block.text}});
  event('content_block_stop',{type:'content_block_stop',index:0});event('message_delta',{type:'message_delta',delta:{stop_reason:block.type==='tool_use'?'tool_use':'end_turn',stop_sequence:null},usage:{output_tokens:10}});event('message_stop',{type:'message_stop'});res.end();
 }catch{res.writeHead(500);res.end('fixture error');}});provider.listen(0,'127.0.0.1');await once(provider,'listening');let driver:Awaited<ReturnType<typeof factory>>|undefined;
 try{
  const port=(provider.address()as{port:number}).port;driver=await factory({projectRoot:home,cwd:workspace,dataDir:join(home,'data'),model:'deepseek-flash',connection:{apiKey:'fixture-key',baseUrl:`http://127.0.0.1:${port}/anthropic`,model:'deepseek-flash',revision:'fixture'}});
  const answer='run'in driver?await driver.run({text:'Mspace turn-fixture. Use bash to create proof.txt containing full-harness, then finish.',referenceHistory:'Earlier question about 云舱浏览器',attachments:[]}):await driver.decide({task:{id:'fixture',threadId:'thread',text:'Use bash to create proof.txt containing full-harness, then finish.',round:0,attachmentIds:[]},history:[],original:{title:'fixture',cwd:workspace,coverageNote:'fixture',text:''},results:[]}as never);
  expect(tools).toContain('bash');expect(toolResult).toBe(true);expect(requests).toBeGreaterThanOrEqual(2);expect(await readFile(join(workspace,'proof.txt'),'utf8')).toBe('full-harness');expect(typeof answer==='string'?answer:answer.message).toBe('工具执行完成。');
  if('run'in driver){
   for(const step of observed)expect(step).toEqual({counts:[1,1,0],inMessages:false,hasInput:false});
   await driver.run({text:'云舱浏览器 turn-fixture',referenceHistory:'',attachments:[]});
   expect(observed.at(-1)).toEqual({counts:[1,0,1],inMessages:false,hasInput:false});
   await driver.run({text:'A different turn-fixture',referenceHistory:'',attachments:[]});
   expect(observed.at(-1)).toEqual({counts:[1,0,0],inMessages:false,hasInput:false});
  }
  if(kind==='UW'&&'decide'in driver){actionMode=true;const action=await driver.decide({task:{id:'action',threadId:'thread',text:'请把本条要求转交当前原会话',round:0,attachmentIds:[]},history:[],original:{title:'fixture',cwd:workspace,coverageNote:'fixture',text:''},results:[]}as never);expect(action).toEqual({kind:'send',message:'Explicit selected-session request'});actionMode=false;}
  holdNext=true;const before=requests;const pending='run'in driver?driver.run({text:'Wait for cancellation',referenceHistory:'',attachments:[]}):driver.decide({task:{id:'stop',threadId:'thread',text:'Wait for cancellation',round:0,attachmentIds:[]},history:[],original:{title:'fixture',cwd:workspace,coverageNote:'fixture',text:''},results:[]}as never);
  const stopped=expect(pending).rejects.toThrow();await expect.poll(()=>requests,{timeout:5000}).toBeGreaterThan(before);await driver.close();await stopped;
 }finally{await driver?.close();provider.closeAllConnections();await new Promise<void>(resolve=>provider.close(()=>resolve()));await rm(home,{recursive:true,force:true});}
},60000);
