import { readGatewayCredential, type GatewayCredentialSource } from '../src/server/orchestration/gateway-credentials.js';
/** Local trusted-host CLI. Model and HTTP callers cannot select repositories or widen contracts. */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { safeErrorCode } from '../src/server/orchestration/runtime.js';
export async function codeCommand(args:string[]){
 const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
 const {CodeSession,createCodeSession}=await import(pathToFileURL(join(root,'dist/server/server/orchestration/code-session.js')).href) as typeof import('../src/server/orchestration/code-session.js');
 const values:Record<string,string>={},flags=new Set<string>();
 for(let i=0;i<args.length;i++){
  const k=args[i];if(['--init','--resume','--reconcile','--status'].includes(k)){if(flags.has(k))throw Error('duplicate flag');flags.add(k);}
  else{if(!['--data-dir','--codex','--contract','--objective-file','--model','--retry','--reason','--worker-provider','--worker-model','--credential-kind','--credential-file'].includes(k)||values[k]!==undefined||!args[i+1]||args[i+1].startsWith('--'))throw Error('invalid argument');values[k]=args[++i];}
 }
 if(flags.size!==1||!values['--data-dir']||!values['--codex'])throw Error('Use one of --init, --resume, --reconcile, --status with --data-dir and --codex');
 const options={dataDir:values['--data-dir'],codexBin:values['--codex']};
 if(flags.has('--init')){
  if(!values['--contract']||!values['--objective-file']||!values['--model']||values['--retry'])throw Error('init requires --contract, --objective-file and --model');
  let gateway:{workerModel:string;credentialSource:GatewayCredentialSource}|undefined;
  if(values['--worker-provider']){if(values['--worker-provider']!=='deepseek-code'||!values['--worker-model']||!['dsh-reference','butler'].includes(values['--credential-kind']))throw Error('explicit code Gateway model and credential source required');const credentialSource:GatewayCredentialSource=values['--credential-kind']==='butler'?{kind:'butler'}:{kind:'dsh-reference',path:values['--credential-file']??''};if(!await readGatewayCredential(credentialSource))throw Object.assign(Error('credential unavailable'),{code:'GATEWAY_CREDENTIAL_UNAVAILABLE'});gateway={workerModel:values['--worker-model'],credentialSource};}
  else if(values['--worker-model']||values['--credential-kind']||values['--credential-file'])throw Error('code Gateway provider required');
  return createCodeSession({...options,...(gateway?{gateway}:{}),contract:JSON.parse(readFileSync(resolve(values['--contract']),'utf8')),objective:readFileSync(resolve(values['--objective-file']),'utf8'),model:values['--model']});
 }
 if(values['--contract']||values['--objective-file']||values['--model']||values['--worker-provider']||values['--worker-model']||values['--credential-kind']||values['--credential-file'])throw Error('existing session uses its immutable contract');
 const session=new CodeSession(options);const cancel=()=>{void session.cancel('Local operator interrupted controlled code execution').catch(()=>{});};process.once('SIGINT',cancel);process.once('SIGTERM',cancel);try{
  if(values['--retry']){if(!flags.has('--resume')||!values['--reason'])throw Error('retry requires --resume and --reason');session.retry(values['--retry'],values['--reason']);}
  const snapshot=flags.has('--status')?session.snapshot():await session.drain(flags.has('--reconcile'));
  return {snapshot,receipts:session.receipts()};
 }finally{process.off('SIGINT',cancel);process.off('SIGTERM',cancel);await session.close();}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))codeCommand(process.argv.slice(2)).then(r=>console.log(JSON.stringify(r))).catch(e=>{console.error(safeErrorCode(e));process.exitCode=1;});
