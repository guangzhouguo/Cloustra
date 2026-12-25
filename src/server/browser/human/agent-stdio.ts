import {isAbsolute} from 'node:path';
import {z} from 'zod';
import {readLines} from '../../session-mcp/frames.js';
import {callSessionBridge} from '../../session-mcp/transport.js';
import {agentBrowserTools,BrowserToolError} from './agent-tools.js';

const args=process.argv.slice(2);
if(args[0]!=='--data-dir'||!args[1]||!isAbsolute(args[1])||
 !(args.length===2||args.length===4&&args[2]==='--session-id'&&z.string().uuid().safeParse(args[3]).success)){
 process.stderr.write('Usage: agent-stdio.js --data-dir <absolute host directory> [--session-id <UUID>]\n');
 process.exitCode=1;
}else{
 const browser=agentBrowserTools((name,input)=>callSessionBridge(args[1],name,input),args[3]);
 const pending=new Set<Promise<void>>();
 const send=(id:unknown,response:object)=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,...response})+'\n');
 const fail=(id:unknown,code:number,message:string)=>send(id,{error:{code,message}});
 const reply=(id:unknown,text:string,isError=false)=>{send(id,{result:{content:[{type:'text',text}],...isError?{isError}:{} }});};
 let initialized=false;
 readLines(process.stdin,line=>{
  let request;
  try{request=JSON.parse(line);}catch{fail(null,-32700,'Parse error');return;}
  if(request?.jsonrpc!=='2.0'||typeof request.method!=='string'){fail(null,-32600,'Invalid request');return;}
  const {id,method,params}=request;
  if(id===undefined)return;
  if(typeof id!=='string'&&typeof id!=='number'){fail(null,-32600,'Invalid ID');return;}
  if(method==='initialize'){
   if(initialized||typeof params?.protocolVersion!=='string'){fail(id,-32602,'Invalid initialization');return;}
   initialized=true;
   const protocolVersion=['2024-11-05','2025-03-26','2025-06-18','2025-11-25'].includes(params.protocolVersion)?params.protocolVersion:'2025-06-18';
   send(id,{result:{protocolVersion,capabilities:{tools:{}},serverInfo:{name:'cloustra-browser',version:'1.0.0'},instructions:browser.instructions}});
  }else if(method==='ping')send(id,{result:{}});
  else if(!initialized)fail(id,-32000,'Initialize first');
  else if(method==='tools/list')send(id,{result:{tools:browser.tools}});
  else if(method!=='tools/call')fail(id,-32601,'Unknown method');
  else if(typeof params?.name!=='string')fail(id,-32602,'Invalid tool request');
  else if(pending.size>=8)reply(id,'Too many outstanding requests.',true);
  else{
   const work=browser.call(params.name,params.arguments===undefined?{}:params.arguments)
    .then(text=>reply(id,text),error=>reply(id,error instanceof BrowserToolError?error.message:'Tool unavailable.',true))
    .finally(()=>pending.delete(work));
   pending.add(work);
  }
 },()=>{fail(null,-32700,'Invalid frame');process.exitCode=1;process.stdin.destroy();});
 await new Promise<void>(resolve=>{process.stdin.once('end',resolve);process.stdin.once('close',resolve);});
 await Promise.allSettled([...pending]);
}
