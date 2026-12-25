import {privatePath} from '../../shared/private-files.mjs';
// Local stdio proxy. A dedicated, revocable connection file grants only the plan tool surface.
import {createInterface} from 'node:readline';
import {readFileSync,lstatSync} from 'node:fs';
import {isAbsolute} from 'node:path';
const port=Number(process.argv[2]),file=process.argv[3];
if(!Number.isInteger(port)||port<1024||port>65535||!file||!isAbsolute(file))throw Error('INVALID_CONFIGURATION');
const s=lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||!privatePath(file,s))throw Error('UNSAFE_CREDENTIAL');
const {token}=JSON.parse(readFileSync(file,'utf8'));if(!/^[A-Za-z0-9_-]{43}$/.test(token))throw Error('INVALID_CREDENTIAL');
for await(const line of createInterface({input:process.stdin,crlfDelay:Infinity})){
 if(Buffer.byteLength(line)>32768)break;let request:any;try{request=JSON.parse(line);}catch{break;}
 try{const r=await fetch(`http://127.0.0.1:${port}/api/gpt-plan-local/mcp`,{method:'POST',redirect:'error',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:line,signal:AbortSignal.timeout(30000)});if(r.status===202)continue;if(!r.ok)throw Error();process.stdout.write(JSON.stringify(await r.json())+'\n');}
 catch{if(request.id!==undefined)process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:request.id,error:{code:-32000,message:'Mac Butler unavailable or connection revoked; do not repeat an uncertain operation with a new request ID.'}})+'\n');}
}
