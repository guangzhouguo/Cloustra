/** Trusted local host CLI. No provider routing or credentials are accepted by HTTP/model tools. */
import { randomUUID } from 'node:crypto';
import { constants, closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readGatewayCredential, type GatewayCredentialSource } from '../src/server/orchestration/gateway-credentials.js';
import { safeErrorCode } from '../src/server/orchestration/runtime.js';
import { safeCodeDirectory } from '../src/server/orchestration/code-contract.js';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
export async function gatewayCommand(args:string[]){
 const values:Record<string,string>={},flags=new Set<string>();for(let i=0;i<args.length;i++){const k=args[i];if(['--init','--resume','--reconcile','--status','--retry'].includes(k)){if(flags.has(k))throw Error('duplicate mode');flags.add(k);}else{if(!['--data-dir','--codex','--main-model','--worker-model','--credential-kind','--credential-file','--objective-file','--command-id','--reason'].includes(k)||values[k]!==undefined||!args[i+1]||args[i+1].startsWith('--'))throw Error('invalid arguments');values[k]=args[++i];}}
 if(flags.size!==1||!values['--data-dir'])throw Error('one explicit mode and data directory required');
 const dataDir=values['--data-dir'];safeCodeDirectory(dataDir);
 const {OrchestrationService}=await import(pathToFileURL(join(root,'dist/server/server/orchestration/service.js')).href) as typeof import('../src/server/orchestration/service.js');
 const identityPath=join(dataDir,'gateway-session.json');
 let identity:{kind:'butler-gateway-v1';runId:string;codexBin:string;credentialSource:GatewayCredentialSource;mainModel:string;workerModel:string};
 if(flags.has('--init')){
  if(existsSync(dataDir)||!values['--codex']||!values['--objective-file']||!values['--main-model']||!values['--worker-model']||!['butler','dsh-reference'].includes(values['--credential-kind']))throw Error('fresh init paths/model/objective/source required');
  const source:GatewayCredentialSource=values['--credential-kind']==='butler'?{kind:'butler'}:{kind:'dsh-reference',path:values['--credential-file']??''};
  if(!await readGatewayCredential(source))throw Object.assign(Error('credential unavailable'),{code:'GATEWAY_CREDENTIAL_UNAVAILABLE'});
  mkdirSync(dataDir,{recursive:true,mode:0o700});const service=new OrchestrationService({dataDir,codexBin:values['--codex'],gateway:{credentialSource:source,mainModel:values['--main-model'],workerModel:values['--worker-model']}});
  try{const detail=service.createGateway(readFileSync(values['--objective-file'],'utf8'));identity={kind:'butler-gateway-v1',runId:detail.run.id,codexBin:values['--codex'],credentialSource:source,mainModel:values['--main-model'],workerModel:values['--worker-model']};writeFileSync(identityPath,JSON.stringify(identity)+'\n',{mode:0o600,flag:'wx'});return detail;}finally{await service.close();}
 }
 const fd=openSync(identityPath,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{const stat=fstatSync(fd);if(!stat.isFile()||stat.uid!==process.getuid?.()||(stat.mode&0o077)||stat.size>16384)throw Error('private session identity required');identity=JSON.parse(readFileSync(fd,'utf8'));}finally{closeSync(fd);}
 if(identity.kind!=='butler-gateway-v1'||values['--codex']||values['--main-model']||values['--worker-model']||values['--credential-kind']||values['--credential-file']||values['--objective-file'])throw Error('immutable session identity required');
 const service=new OrchestrationService({dataDir,codexBin:identity.codexBin,gateway:{credentialSource:identity.credentialSource,mainModel:identity.mainModel,workerModel:identity.workerModel}});
 let closing=false;const cancel=()=>{if(closing)return;closing=true;service.cancel(identity.runId,{requestId:randomUUID(),reason:'Local operator interrupted Gateway execution'});};
 try{
  if(flags.has('--retry')){if(!values['--command-id']||!values['--reason'])throw Error('retry command and reason required');service.retry(identity.runId,{requestId:randomUUID(),commandId:values['--command-id'],reason:values['--reason']});return service.detail(identity.runId);}
  if(flags.has('--status'))return service.detail(identity.runId);
  process.once('SIGINT',cancel);process.once('SIGTERM',cancel);service.resume(identity.runId,{requestId:randomUUID(),mode:flags.has('--reconcile')?'reconcile':'continuous'});await service.waitForIdle();return service.detail(identity.runId);
 }finally{process.off('SIGINT',cancel);process.off('SIGTERM',cancel);await service.close();}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))gatewayCommand(process.argv.slice(2)).then(value=>console.log(JSON.stringify(value))).catch(e=>{console.error(safeErrorCode(e));process.exitCode=1;});
