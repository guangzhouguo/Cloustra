import {readFile,realpath,stat,mkdir,writeFile,rename,lstat} from 'node:fs/promises';
import {resolve,relative,isAbsolute,extname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash,randomUUID} from 'node:crypto';
import {planSchema,roundSchema} from '../src/server/acceptance/service.js';
import {validAgentTaskTarget,type AgentTaskTarget} from '../src/shared/agent-task-center.js';
import type {AcceptanceView} from '../src/shared/acceptance.js';

/** Reads LobeHub's documented plan/cases/evidence shape; never executes report contents. */
export async function readAcceptanceReport(directory:string,inspected=false){
 const root=await realpath(directory),manifest=join(root,'result.json');
 if((await lstat(manifest)).isSymbolicLink()||(await stat(manifest)).size>512*1024)throw Error('Invalid result.json');
 const report=JSON.parse(await readFile(manifest,'utf8'));
 const media:Record<string,string>={'.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.webm':'video/webm','.mp4':'video/mp4','.txt':'text/plain','.log':'text/plain','.md':'text/markdown','.json':'application/json'};
 if(!Array.isArray(report.plan)||!Array.isArray(report.cases))throw Error('result.json requires plan[] and cases[]');
 const checks=planSchema.parse({requestId:randomUUID(),expectedRevision:0,checks:report.plan.map((p:any)=>({id:p.id,title:p.title,method:p.method,expected:p.expected,requiredEvidence:p.requiredEvidence}))}).checks;
 let total=0;
 const cases=await Promise.all(report.cases.map(async(c:any)=>{
  if(c.datasets||c.visualizations)throw Error('Structured charts are not supported by the Butler importer; preserve their raw data as evidence.');
  if(!Array.isArray(c.evidence))throw Error('Each case requires an evidence array');
  return {id:c.id,status:c.status,observation:c.observation,surface:c.surface,evidence:await Promise.all(c.evidence.map(async(e:any)=>{
   if(e.comparison||e.chapters)throw Error('Comparison/chapter metadata is not supported; import these as separate described evidence files.');
   if(typeof e.path!=='string'||isAbsolute(e.path)||e.path.includes('\\'))throw Error('Evidence must use a relative path');
   const path=await realpath(resolve(root,e.path)),rel=relative(root,path);
   if(!rel||rel==='..'||rel.startsWith('../')||isAbsolute(rel))throw Error('Evidence is outside the report directory');
   const s=await stat(path);total+=s.size;if(!s.isFile()||s.size>8*1024*1024||total>16*1024*1024)throw Error('Evidence exceeds the import size limit');
   const mime=media[extname(path).toLowerCase()];if(!mime)throw Error('Unsupported evidence format');
   return {name:rel.split('/').at(-1)!,mime,base64:(await readFile(path)).toString('base64'),description:e.description,inspected};
  }))};
 }));
 const provenance={entry:report.entry,environment:report.environment??report.surfaces?.join(', ')??'Imported report',capturedAt:report.createdAt,...(report.commit?{commit:report.commit}:{})};
 roundSchema.parse({requestId:randomUUID(),expectedRevision:0,sourceVersion:'validate',provenance,cases});
 return {checks,provenance,cases};
}

export async function importAcceptanceReport(options:{directory:string;url:string;target:AgentTaskTarget;sourceVersion:string;inspected?:boolean;stateDirectory:string}){
 const url=new URL(options.url);
 if(url.protocol!=='http:'||!['127.0.0.1','localhost','[::1]'].includes(url.hostname)||url.username||url.password||url.pathname!=='/'||url.search||url.hash)throw Error('Use the local Mac Butler HTTP origin');
 const report=await readAcceptanceReport(options.directory,options.inspected);
 if(!options.sourceVersion||options.sourceVersion.length>500)throw Error('The version captured when verification began is required');
 const identity=createHash('sha256').update(JSON.stringify({url:url.origin,target:options.target,sourceVersion:options.sourceVersion,report})).digest('hex');
 await mkdir(options.stateDirectory,{recursive:true,mode:0o700});
 const statePath=join(options.stateDirectory,identity+'.json');
 type Intent={action:string;body:Record<string,unknown>};type State={pending?:Intent;planned?:boolean;done?:boolean};
 let state:State={};try{if((await lstat(statePath)).isSymbolicLink())throw Error('Unsafe import receipt');state=JSON.parse(await readFile(statePath,'utf8'));}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
 const save=async()=>{const temp=statePath+'.'+randomUUID();await writeFile(temp,JSON.stringify(state),{mode:0o600,flag:'wx'});await rename(temp,statePath);};
 const bootstrap=await fetch(new URL('/api/bootstrap',url),{redirect:'error'});if(!bootstrap.ok)throw Error('Cannot connect to Mac Butler');
 const {csrfToken}=await bootstrap.json() as {csrfToken?:string};if(!csrfToken)throw Error('Local authorization unavailable');
 const base=`/api/orchestration/acceptance/${options.target.kind}/${options.target.id}`;
 const read=async()=>{const r=await fetch(new URL(base,url),{redirect:'error'});if(!r.ok)throw Error('Task is not available');return await r.json() as AcceptanceView;};
 const post=async(intent:Intent)=>{state.pending=intent;await save();const r=await fetch(new URL(base+'/'+intent.action,url),{method:'POST',redirect:'error',headers:{'Content-Type':'application/json','X-Butler-Token':csrfToken,Origin:url.origin},body:JSON.stringify(intent.body)});if(!r.ok)throw Error(`Import refused (${r.status}): ${(await r.json() as {code?:string}).code??'unknown'}`);await r.json();if(intent.action==='plan')state.planned=true;else state.done=true;delete state.pending;await save();};
 if(state.pending)await post(state.pending);
 if(state.done)return read();
 let view=await read();
 if(view.source.version!==options.sourceVersion)throw Error('Task result changed since verification; keep the old report and verify the new result');
 for(const check of report.checks){const existing=view.checks.find(c=>c.id===check.id);if(existing&&JSON.stringify(existing)!==JSON.stringify(check))throw Error('Existing check criteria differ; use a new check ID');}
 const extra=report.checks.filter(c=>!view.checks.some(p=>p.id===c.id));
 if(extra.length){await post({action:'plan',body:{requestId:randomUUID(),expectedRevision:view.revision,checks:[...view.checks,...extra]}});view=await read();}
 await post({action:'rounds',body:{requestId:randomUUID(),expectedRevision:view.revision,sourceVersion:options.sourceVersion,provenance:report.provenance,cases:report.cases}});
 return read();
}

async function main(){
 const args=process.argv.slice(2),take=(name:string)=>{const i=args.indexOf(name);return i<0?undefined:args[i+1];};
 if(args.includes('--help')){console.log('node --import tsx scripts/acceptance-import.ts --dir /report --kind super --id TASK_ID --source-version VERSION [--url http://127.0.0.1:4327] [--inspected] [--validate]\nRead source.version from GET /api/orchestration/acceptance/:kind/:id BEFORE verifying. Supports screenshot, video and text evidence. --inspected attests that the submitting agent/user actually inspected every artifact.');return;}
 const directory=take('--dir');if(!directory)throw Error('--dir is required');
 if(args.includes('--validate')){const r=await readAcceptanceReport(directory,args.includes('--inspected'));console.log(JSON.stringify({valid:true,checks:r.checks.length,cases:r.cases.length}));return;}
 const target=validAgentTaskTarget(take('--kind'),take('--id'));if(!target)throw Error('--kind and --id must identify an existing Butler task');
 const view=await importAcceptanceReport({directory,url:take('--url')??'http://127.0.0.1:4327',target,sourceVersion:take('--source-version')??'',inspected:args.includes('--inspected'),stateDirectory:resolve('.local/acceptance-imports')});
 console.log(JSON.stringify({target:view.target,rounds:view.rounds.length,accepted:view.accepted,checks:view.checks.length,complete:view.complete}));
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))void main().catch(e=>{console.error(e instanceof Error?e.message:'Import failed');process.exitCode=1;});
