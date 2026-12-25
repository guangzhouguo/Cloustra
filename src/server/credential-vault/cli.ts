import {isAbsolute} from 'node:path';import {z} from 'zod';import {callSessionBridge} from '../session-mcp/transport.js';import {SessionToolError} from '../session-mcp/service.js';
import {macRequestInput,macStatusInput} from './mac-request.js';
import {sudoRunInput} from './tools.js';
// Universal local wrapper for Agents without an MCP client. It accepts IDs and
// operations only, never a password or a request to reveal one.
const args=process.argv.slice(2);
try{
 if(args[0]!=='--data-dir'||!args[1]||!isAbsolute(args[1]))throw Error();
 const dataDir=args[1],action=args[2];let name:string,input:unknown;
 if(action==='list'&&args.length===3){name='butler_credentials_list';input={};}
 else if(action==='unlock'&&args.length===3){name='butler_host_unlock';input={};}
 else if(action==='ssh'&&args.length===7&&args[3]==='--id'&&args[5]==='--command'){name='butler_ssh_run';input={credentialId:z.string().uuid().parse(args[4]),command:z.string().min(1).max(8192).parse(args[6])};}
 else if(process.platform==='darwin'&&args[3]==='--session-id'&&args[5]==='--request-id'){
  const ids={sessionId:args[4],requestId:args[6]};
  if(action==='mac-request'&&args.length===9&&args[7]==='--operation'){
   name='butler_mac_request';input=macRequestInput.parse({...ids,operation:args[8]});
  }else if(action==='mac-status'&&args.length===7){
   name='butler_mac_status';input=macStatusInput.parse(ids);
  }else throw Error();
 }
 else if(process.platform==='linux'&&action==='sudo'&&args.length===9&&args[3]==='--id'&&args[5]==='--operation'&&args[7]==='--unit'){
  name='butler_sudo_run';input=sudoRunInput.parse({id:args[4],operation:args[6],unit:args[8]});
 }
 else throw Error();
 const result=await callSessionBridge(dataDir,name,input);process.stdout.write(JSON.stringify(result)+'\n');if(result&&typeof result==='object'&&'ok' in result&&result.ok===false)process.exitCode=1;
}catch(error){
 const usage='Usage: credential-vault/cli.js --data-dir <absolute host data directory> list | unlock | ssh --id <credential UUID> --command <authorized command>'+
  (process.platform==='darwin'?' | mac-request --session-id <UUID> --request-id <UUID> --operation <safe-storage|install-package> | mac-status --session-id <UUID> --request-id <UUID>':'')+
  (process.platform==='linux'?' | sudo --id <grant UUID> --operation <status|is-active|restart> --unit <name.service>':'');
 process.stderr.write((error instanceof SessionToolError?error.message:usage)+'\n');process.exitCode=1;
}
