/** Explicitly enabled isolated code product preview. Never touches an existing host. */
import {readFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {startOrchestrationPreview} from './orchestration-ui-preview.ts';
const args=process.argv.slice(2),get=(n:string)=>args[args.indexOf(n)+1],root=resolve(fileURLToPath(new URL('..',import.meta.url)));
async function main(){
 const allowed=['--enable-code-tasks','--data-dir','--product-dir','--profiles','--codex','--model','--worker-model','--credential-file','--port'];
 for(let i=0;i<args.length;i++){if(!allowed.includes(args[i]))throw Error('Invalid option');if(args[i]!=='--enable-code-tasks'){if(!args[++i]||args[i].startsWith('--'))throw Error('Option value required');}}
 if(!args.includes('--enable-code-tasks')||!['--data-dir','--product-dir','--codex','--model'].every(k=>args.includes(k)))throw Error('Explicit --enable-code-tasks, --data-dir, --product-dir, --codex, --model required');
 const {CodeProductService,readCodeProfiles}=await import(pathToFileURL(join(root,'dist/server/server/orchestration/code-product.js')).href) as typeof import('../src/server/orchestration/code-product.js');
 const service=new CodeProductService({dataDir:resolve(get('--product-dir')),codexBin:get('--codex'),model:get('--model'),profiles:args.includes('--profiles')?readCodeProfiles(resolve(get('--profiles'))):[],...(args.includes('--credential-file')&&args.includes('--worker-model')?{gateway:{workerModel:get('--worker-model'),credentialSource:{kind:'dsh-reference' as const,path:resolve(get('--credential-file'))}}}:{})});
 let preview;try{preview=await startOrchestrationPreview({projectRoot:root,dataDir:resolve(get('--data-dir')),port:args.includes('--port')?Number(get('--port')):0,codeProduct:service});}catch(e){await service.close();throw e;}
 console.log(JSON.stringify({url:preview.url+'/?app=butler',pid:process.pid,codeTasksEnabled:true}));
 process.once('SIGINT',()=>void preview.close());process.once('SIGTERM',()=>void preview.close());
}
void main().catch(e=>{console.error(e.code??'CODE_PREVIEW_FAILED');process.exitCode=1;});
