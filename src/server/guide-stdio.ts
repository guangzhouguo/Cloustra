/** The automatic per-thread integration has no bridge to any host service.
 * Do not import the Session or Harness tool directories in this executable. */
import {discoverGuide,guideTool,productHelp} from '../shared/product-guide.js';
import {readLines} from './session-mcp/frames.js';

let initialized=false;
const send=(id:unknown,response:object)=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,...response})+'\n');
readLines(process.stdin,line=>{
 let request;
 try{request=JSON.parse(line);}catch{send(null,{error:{code:-32700,message:'Parse error'}});return;}
 if(!request||request.jsonrpc!=='2.0'||typeof request.method!=='string'){
  send(null,{error:{code:-32600,message:'Invalid request'}});return;
 }
 const {method,id,params}=request;
 if(id===undefined)return;
 if(typeof id!=='number'&&typeof id!=='string'){send(null,{error:{code:-32600,message:'Invalid ID'}});return;}
 if(method==='initialize'){
  initialized=true;
  send(id,{result:{protocolVersion:['2024-11-05','2025-03-26','2025-06-18','2025-11-25'].includes(params?.protocolVersion)?params.protocolVersion:'2025-06-18',
   capabilities:{tools:{}},serverInfo:{name:'cloustra-guide',version:'1.0.0'},instructions:discoverGuide}});
 }else if(method==='ping')send(id,{result:{}});
 else if(!initialized)send(id,{error:{code:-32000,message:'Not initialized'}});
 else if(method==='tools/list')send(id,{result:{tools:[guideTool]}});
 else if(method==='tools/call'&&params?.name===guideTool.name){
  try{send(id,{result:{content:[{type:'text',text:JSON.stringify(productHelp(params.arguments??{}))}]}});}
  catch{send(id,{result:{isError:true,content:[{type:'text',text:'Invalid product term.'}]}});}
 }else send(id,{error:{code:method==='tools/call'?-32602:-32601,message:'Unsupported guide request'}});
},()=>{process.exitCode=1;process.stdin.destroy();});
