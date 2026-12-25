import {resolve,join} from 'node:path';
import {mkdir,writeFile,readFile,chmod} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {callSessionBridge} from '../../session-mcp/transport.js';

export async function waitForPage(read:()=>Promise<any>,signal?:AbortSignal,interval=1000):Promise<any>{
 while(true){
  signal?.throwIfAborted();
  const state=await read();
  if(state?.closed)throw Error('原网页已关闭。');
  if(state?.available)return state;
  await delay(interval,undefined,{signal});
 }
}
export async function humanBrowserCli(args:string[]){
 const take=(name:string)=>{const index=args.indexOf(name);if(index<0)return undefined;const value=args[index+1];args.splice(index,2);return value;};
 const directory=take('--data-dir')??process.env.MAC_BUTLER_DATA_DIR,taskId=take('--task');
 if(!directory)throw Error('Usage: cloustra-task-browser --data-dir <host directory> [--task UUID] open|read|act|request-human|status|wait|close [JSON]');
 const root=resolve(directory),[command,json]=args,body=json?JSON.parse(json):{},folder=join(root,'browser/human/cli');
 if(command==='clients')return callSessionBridge(root,'cloustra_browser_clients',{});
 if(command==='open'){
  const task=await callSessionBridge(root,'cloustra_browser_open',{requestId:randomUUID(),...body}) as {taskId:string;taskToken:string};
  await mkdir(folder,{recursive:true,mode:0o700});const file=join(folder,task.taskId+'.json');await writeFile(file,JSON.stringify(task),{mode:0o600});await chmod(file,0o600);
  return {taskId:task.taskId,capabilityFile:file};
 }
 if(!taskId||! /^[a-f0-9-]{36}$/i.test(taskId))throw Error('Specify --task UUID from open.');
 const scope=JSON.parse(await readFile(join(folder,taskId+'.json'),'utf8'));
 const call=(name:string,extra:object={})=>callSessionBridge(root,name,{...extra,...scope});
 switch(command){
  case 'read':return call('cloustra_browser_act',{command:{kind:'read'}});
  case 'act':return call('cloustra_browser_act',{command:body});
  case 'request-human':return call('cloustra_browser_request_human',{requestId:randomUUID(),...body});
  case 'status':return call('cloustra_browser_status');
  case 'wait':return waitForPage(()=>call('cloustra_browser_status'));
  case 'close':return call('cloustra_browser_close');
  default:throw Error('Unknown task browser command.');
 }
}
