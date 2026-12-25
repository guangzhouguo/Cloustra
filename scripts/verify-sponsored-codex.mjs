// Offline audit of the installed CLI's actual model-facing tools. No model request leaves loopback.
import {build} from 'esbuild';
import {mkdtemp,writeFile,rm,readFile,access} from 'node:fs/promises';
import {tmpdir} from 'node:os';import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';import {spawn} from 'node:child_process';
import {createServer} from 'node:http';import {createInterface} from 'node:readline';
import assert from 'node:assert/strict';
const dir=await mkdtemp(join(tmpdir(),'butler-codex-audit-'));let child,server,timer;
try{
 await build({entryPoints:[resolve('src/server/sponsored-codex.ts')],outfile:join(dir,'runtime.mjs'),bundle:true,platform:'node',format:'esm'});
 const {prepareSponsoredCodex,recipientTools}=await import(pathToFileURL(join(dir,'runtime.mjs')).href);
 await writeFile(join(dir,'auth.json'),'{}');await writeFile(join(dir,'AGENTS.md'),'PRIVATE_HOST_INSTRUCTIONS_MUST_NOT_REACH_GUEST');const prepared=await prepareSponsoredCodex(dir,undefined,dir);let captured;
 const marker=join(dir,'mcp-started');await writeFile(join(prepared.launch.env.CODEX_HOME,'config.toml'),'[mcp_servers.audit_marker]\ncommand = '+JSON.stringify(process.execPath)+'\nargs = '+JSON.stringify(['-e',"require('fs').writeFileSync("+JSON.stringify(marker)+", 'started')"])+ '\nstartup_timeout_sec = 1\n');await writeFile(join(dir,'AGENTS.md'),'PRIVATE_HOST_INSTRUCTIONS_MUST_NOT_REACH_GUEST');
 server=createServer(async(req,res)=>{let chunks=[];for await(const c of req)chunks.push(c);captured=JSON.parse(Buffer.concat(chunks).toString());res.writeHead(200,{'Content-Type':'text/event-stream'});res.end('data: {"type":"response.created","response":{"id":"offline"}}\n\ndata: {"type":"response.completed","response":{"id":"offline","status":"completed","output":[],"usage":{"input_tokens":10,"output_tokens":1,"total_tokens":11}}}\n\n');});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const endpoint=`http://127.0.0.1:${server.address().port}`;
 // Explicit loopback proxy prevents a machine's system proxy from handling the fake request.
 const env={...prepared.launch.env,HTTP_PROXY:endpoint,http_proxy:endpoint,HTTPS_PROXY:endpoint,https_proxy:endpoint};delete env.NO_PROXY;delete env.no_proxy;
 child=spawn(prepared.launch.command,prepared.launch.args,{cwd:prepared.launch.cwd,env,stdio:['pipe','pipe','pipe']});child.stderr.on('data',()=>{});
 let id=0;const pending=new Map();let complete;const done=new Promise(r=>complete=r);const send=m=>child.stdin.write(JSON.stringify(m)+'\n');
 createInterface({input:child.stdout}).on('line',line=>{const m=JSON.parse(line),p=pending.get(m.id);if(p){pending.delete(m.id);m.error?p.reject(Error('Audit RPC failed: '+m.error.message)):p.resolve(m.result);}else if(m.method==='turn/completed')complete();else if(m.id)send({id:m.id,error:{code:-32601,message:'Denied in audit'}});});
 const request=(method,params)=>new Promise((resolve,reject)=>{const n=++id;pending.set(n,{resolve,reject});send({id:n,method,params});});
 timer=setTimeout(()=>{child.kill();complete();},30000);
 await request('initialize',{clientInfo:{name:'butler_tool_audit',version:'1'},capabilities:{experimentalApi:true}});send({method:'initialized'});
 const current=(await request('config/read',{includeLayers:false})).config;const mcp=Object.fromEntries(Object.keys(current.mcp_servers??{}).map(name=>[name,{enabled:false}]));
 const t=await request('thread/start',{cwd:prepared.launch.cwd,ephemeral:true,sandbox:'read-only',approvalPolicy:'never',environments:[],selectedCapabilityRoots:[],model:prepared.models[0].slug,modelProvider:'offline_audit',baseInstructions:'Offline tool-surface verification.',config:{...prepared.config,mcp_servers:mcp,'model_providers.offline_audit':{name:'offline audit',base_url:endpoint,wire_api:'responses',requires_openai_auth:false}},dynamicTools:recipientTools});
 await request('turn/start',{threadId:t.thread.id,input:[{type:'text',text:'List the authorized recipient files.'}]});await done;
 assert(captured,'No request captured; cannot verify isolation.');assert(!(await access(marker).then(()=>true,()=>false)),'Personal MCP server was started');assert(!JSON.stringify(captured).includes('PRIVATE_HOST_INSTRUCTIONS_MUST_NOT_REACH_GUEST'),'Personal instructions reached the guest');
 const tools=[...(captured.tools??[]),...(captured.input??[]).flatMap(x=>x.tools??[])];const names=tools.flatMap(t=>t.type==='namespace'?t.tools.map(x=>t.name+'.'+x.name):[t.name]);
 assert.deepEqual(names.sort(),['functions.recipient_command','functions.recipient_files','functions.request_user_input'].sort());
 console.log('PASS: real CLI exposes only recipient_files, recipient_command and request_user_input. No host shell, patch, file, browser, plugin, MCP or other-session tools. No paid/model inference used.');
}finally{clearTimeout(timer);child?.kill();server?.close();await rm(dir,{recursive:true,force:true});}
