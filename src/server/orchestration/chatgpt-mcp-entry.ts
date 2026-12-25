// Standard local stdio MCP bridge. Never reads host credentials or task databases.
import {createInterface} from 'node:readline';
const port=Number(process.argv[2]??4327);
if(!Number.isInteger(port)||port<1024||port>65535)throw Error('INVALID_PORT');
const lines=createInterface({input:process.stdin,crlfDelay:Infinity});
for await(const line of lines){
 if(Buffer.byteLength(line)>48*1024){process.exitCode=1;break;}
 let request:any;try{request=JSON.parse(line);}catch{process.exitCode=1;break;}
 try{const response=await fetch('http://127.0.0.1:'+port+'/api/chatgpt-bridge/mcp',{method:'POST',redirect:'error',headers:{'Content-Type':'application/json'},body:line,signal:AbortSignal.timeout(15000)});
  if(response.status===202)continue;if(!response.ok)throw Error('BRIDGE_UNAVAILABLE');
  const result=await response.json();process.stdout.write(JSON.stringify(result)+'\n');
 }catch{if(request?.id!==undefined)process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:request.id,error:{code:-32000,message:'Mac Butler local bridge unavailable. Open Mac Butler and check its port.'}})+'\n');}
}
