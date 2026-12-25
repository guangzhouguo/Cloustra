import type {DshCodeHandoff} from '../../shared/dsh-development.js';
import {codeHash} from './code-contract.js';
import {fileToolLimit} from './dsh-butler-plugin/file-tools.js';
import type {EventRecord,RunSnapshot} from './types.js';

type FileAccess =
 | {at:number;tool:'butler_files'}
 | {at:number;tool:'butler_read_file';fileId:string;sha256:string;format:'text'|'base64';offset:number;nextOffset:number|null};

interface WorkerExecution {
 ref:string;slot:string;actor:string;commandId:string;threadId:string;
 ackedAt:number;finishedAt:number;publishedAt:number;publicationHash:string;
 fileAccesses:FileAccess[];omittedFileAccesses:number;
}
interface WorkerOverlap {
 ref:string;slots:[string,string];commandIds:[string,string];startAt:number;endAt:number;durationMs:number;
}
export interface WorkerExecutionEvidence {workers:WorkerExecution[];overlaps:WorkerOverlap[]}

type ObservedAccess=FileAccess&{sequence:number};

function collectFileAccesses(events:EventRecord[],acked:EventRecord,published:EventRecord,files:Map<string,string>){
 const accesses:ObservedAccess[]=[];
 for(const e of events){
  if(e.type!=='task.files.accessed'||!files.size||e.sequence<=acked.sequence||e.sequence>=published.sequence||
    e.createdAt<acked.createdAt||e.createdAt>published.createdAt||!e.key.startsWith('task-files:'+acked.payload.commandId+':'))continue;
  const {tool,fileId,sha256,format,offset,nextOffset}=e.payload;
  if(tool==='butler_files')accesses.push({at:e.createdAt,sequence:e.sequence,tool});
  if(tool==='butler_read_file'&&typeof fileId==='string'&&typeof sha256==='string'&&files.get(fileId)===sha256&&
    (format==='text'||format==='base64')&&typeof offset==='number'&&Number.isSafeInteger(offset)&&offset>=0&&
    (nextOffset===null||typeof nextOffset==='number'&&Number.isSafeInteger(nextOffset)&&nextOffset>offset))
   accesses.push({at:e.createdAt,sequence:e.sequence,tool,fileId,sha256,format,offset,nextOffset});
 }
 return accesses;
}

function limitedAccesses(accesses:ObservedAccess[]){
 // Keep the list call and one read from each file when one long file has many pages.
 const first=new Map<string,FileAccess>();
 for(const a of accesses){const key=a.tool==='butler_files'?'list':a.fileId;if(!first.has(key))first.set(key,a);}
 const keep=new Set(first.values());
 for(const a of accesses){if(keep.size>=fileToolLimit)break;keep.add(a);}
 return {fileAccesses:accesses.filter(a=>keep.has(a)).slice(0,fileToolLimit).map(({sequence:_sequence,...a})=>a),omittedFileAccesses:Math.max(0,accesses.length-fileToolLimit)};
}

/** All inputs must come from the same database read transaction. */
export function projectWorkerExecutionEvidence(snapshot:RunSnapshot,record:(key:string)=>Record<string,unknown>|undefined,files:Map<string,string>):WorkerExecutionEvidence {
 const {run,tasks,artifacts,commands,events}=snapshot;
 const workers:WorkerExecution[]=[],overlaps:WorkerOverlap[]=[];
 if(!run.codeContract)return {workers,overlaps};
 const contract=run.codeContract,contractHash=codeHash(contract);
 for(const task of tasks){
  if(task.runId!==run.id||task.status!=='accepted'||!Object.hasOwn(contract.workers,task.taskKey))continue;
  const actor=[task.id,task.revision,task.attempt].join(':'),accepted=record('accepted:'+task.id);
  const receiptKey='published:'+actor,publication=record(receiptKey);
  if(accepted?.actor!==actor||accepted.status!=='accepted'||publication?.actor!==actor||publication.contractHash!==contractHash||
    typeof publication.treeHash!=='string'||!/^[0-9a-f]{64}$/.test(publication.treeHash)||
    typeof publication.testReceipt!=='string'||!publication.testReceipt.startsWith('test:'+actor+':'))continue;
  const test=record(publication.testReceipt);
  if(test?.state!=='completed'||test.passed!==true||test.exitCode!==0||test.actor!==actor||test.treeHash!==publication.treeHash)continue;
  const artifact=artifacts.find(a=>a.runId===run.id&&a.id===task.resultId&&a.taskId===task.id&&a.taskRevision===task.revision&&a.attempt===task.attempt);
  const command=commands.find(c=>c.id===artifact?.commandId&&c.runId===run.id&&c.taskId===task.id&&c.taskRevision===task.revision&&c.attempt===task.attempt);
  if(!command||command.role!=='worker'||command.kind==='consultation'||command.status!=='completed'||!command.threadId||!command.turnId)continue;
  const trace=events.filter(e=>e.runId===run.id&&e.payload.commandId===command.id);
  const publicationHash=codeHash(publication);
  const acked=trace.find(e=>e.key==='command.acked:'+command.id&&e.type==='command.acked'&&e.payload.turnId===command.turnId);
  const published=trace.find(e=>e.key==='code:'+receiptKey+':'+publicationHash&&e.type==='code.receipt'&&e.payload.receiptKey===receiptKey&&e.payload.sha256===publicationHash);
  const finished=trace.find(e=>e.key==='command.finished:'+command.id&&e.type==='command.finished'&&e.payload.status==='completed');
  if(!acked||!published||!finished||acked.sequence>=published.sequence||published.sequence>=finished.sequence||
    acked.createdAt>published.createdAt||published.createdAt>finished.createdAt)continue;
  const acceptedEvent=events.find(e=>e.runId===run.id&&e.key==='task.accepted:'+task.id+':'+task.attempt&&e.type==='task.accepted'&&
    e.payload.taskId===task.id&&e.payload.attempt===task.attempt&&e.payload.resultId===task.resultId);
  if(!acceptedEvent||finished.sequence>=acceptedEvent.sequence)continue;
  workers.push({ref:'worker-execution:'+command.id,slot:task.taskKey,actor,commandId:command.id,threadId:command.threadId,
   ackedAt:acked.createdAt,finishedAt:finished.createdAt,publishedAt:published.createdAt,publicationHash,...limitedAccesses(collectFileAccesses(trace,acked,published,files))});
 }
 workers.sort((a,b)=>a.slot.localeCompare(b.slot,'en'));
 for(let i=0;i<workers.length;i++)for(const b of workers.slice(i+1)){
  const a=workers[i],startAt=Math.max(a.ackedAt,b.ackedAt),endAt=Math.min(a.finishedAt,b.finishedAt);
  if(a.slot!==b.slot&&a.commandId!==b.commandId&&a.threadId!==b.threadId&&endAt>startAt)
   overlaps.push({ref:'worker-overlap:'+a.commandId+':'+b.commandId,slots:[a.slot,b.slot],commandIds:[a.commandId,b.commandId],startAt,endAt,durationMs:endAt-startAt});
 }
 return {workers,overlaps};
}

interface SelectedFile {id:string;sha256:string}
type ReadPage={tool?:unknown; fileId?:unknown; sha256?:unknown; format?:unknown; offset?:unknown; nextOffset?:unknown};

/** Host-validated tool pages use null only for the final page. Text and binary offsets are distinct. */
export function hasCompleteFileRead(accesses:readonly ReadPage[],file:SelectedFile):boolean {
 for(const format of ['text','base64']){
  const pages=accesses.filter(page=>page.tool==='butler_read_file'&&page.fileId===file.id&&page.sha256===file.sha256&&
   page.format===format&&typeof page.offset==='number'&&Number.isSafeInteger(page.offset)&&page.offset>=0)
   .sort((a,b)=>Number(a.offset)-Number(b.offset));
  let covered=0;
  for(const {offset,nextOffset} of pages){
   if(Number(offset)>covered)break;
   if(nextOffset===null)return true;
   if(typeof nextOffset==='number'&&Number.isSafeInteger(nextOffset)&&nextOffset>Number(offset))covered=Math.max(covered,nextOffset);
  }
 }
 return false;
}

interface ReaderTimes {slot:string;fileId:string;firstAt:number;lastAt:number}

export interface SharedFileReadReview {
 version:1;runId:string;digest:string;files:SelectedFile[];slots:string[];passed:boolean;reason:string;evidenceRefs:string[];
 readers:ReaderTimes[];
 windows:{slots:[string,string];startAt:number;endAt:number;reads:ReaderTimes[]}[];
}

export function projectSharedFileReadReview(snapshot:RunSnapshot,record:(key:string)=>Record<string,unknown>|undefined,
 files:SelectedFile[],expectedDigest:string):SharedFileReadReview|undefined {
 const {run,commands,events,tasks}=snapshot;
 const handoff=record('dsh-handoff') as unknown as DshCodeHandoff|undefined;
 const plan=handoff?.plan;
 if(!run.codeContract?.sharedFileReadVersion||plan?.sharedFileRead!=='each-executor')return;
 const slots=plan.workers.map(w=>w.slot).sort();
 const review:SharedFileReadReview={version:1,runId:run.id,digest:expectedDigest,files,slots,passed:false,evidenceRefs:[],readers:[],windows:[],reason:''};
 const gaps:string[]=[];
 const missing=(message:string)=>{gaps.push(message);return {...review,reason:gaps.join('；')};};
 const final=record('final'),fileHashes=new Map(files.map(f=>[f.id,f.sha256]));
 if(!files.length||!final||!Array.isArray(final.integrated)||final.contractHash!==codeHash(run.codeContract)||
   codeHash({final,report:run.finalReport})!==expectedDigest)return missing('缺少与最终交付版本匹配的文件快照或集成回执');
 const receipt=(key:string,value:Record<string,unknown>)=>{
  const hash=codeHash(value);
  return events.find(e=>e.runId===run.id&&e.type==='code.receipt'&&e.key==='code:'+key+':'+hash&&e.payload.receiptKey===key&&e.payload.sha256===hash);
 };
 const finalEvent=receipt('final',final),main=commands.find(c=>c.id===finalEvent?.payload.commandId&&c.role==='main'&&c.status==='completed'&&c.runId===run.id);
 if(!finalEvent||!main?.threadId)return missing('无法定位完成最终集成的主执行器会话');
 review.evidenceRefs.push('final:'+expectedDigest);
 const readFiles=(slot:string,accesses:FileAccess[],times:ReaderTimes[])=>{
  let complete=true;
  for(const file of files){
   const pages=accesses.filter(a=>a.tool==='butler_read_file'&&a.fileId===file.id&&a.sha256===file.sha256);
   if(!hasCompleteFileRead(pages,file)){complete=false;continue;}
   times.push({slot,fileId:file.id,firstAt:pages[0].at,lastAt:pages[pages.length-1].at});
  }
  return complete;
 };
 if(!slots.length||(Array.isArray(final.ownFiles)&&final.ownFiles.length)){
  const mainAccess:FileAccess[]=[];
  for(const c of commands.filter(c=>c.runId===run.id&&c.role==='main'&&c.status==='completed'&&c.threadId===main.threadId&&c.turnId)){
   const trace=events.filter(e=>e.runId===run.id&&e.payload.commandId===c.id);
   const ack=trace.find(e=>e.type==='command.acked'&&e.key==='command.acked:'+c.id&&e.payload.turnId===c.turnId);
   const end=c.id===main.id?finalEvent:trace.find(e=>e.type==='command.finished'&&e.key==='command.finished:'+c.id&&e.sequence<finalEvent.sequence&&e.payload.status==='completed');
   if(ack&&end)mainAccess.push(...collectFileAccesses(trace,ack,end,fileHashes));
  }
  if(readFiles('main',mainAccess.sort((a,b)=>a.at-b.at),review.readers))review.evidenceRefs.push('main-file-read:'+main.id);
  else gaps.push('主执行器本人会话缺少完整的所选文件读取回执');
 }
 const execution=projectWorkerExecutionEvidence(snapshot,record,fileHashes);
 const byCommand=new Map<string,ObservedAccess[]>();
 for(const slot of slots){
  const worker=execution.workers.find(w=>w.slot===slot);
  const task=tasks.find(t=>t.taskKey===slot&&t.status==='accepted');
  const integration=task&&record('integrated:'+task.id);
  const integrated=task&&integration&&receipt('integrated:'+task.id,integration);
  const integrator=integrated&&commands.find(c=>c.id===integrated.payload.commandId&&c.runId===run.id&&c.role==='main'&&c.status==='completed');
  if(!worker||!task||!integration||integration.actor!=='main'||integration.publicationHash!==worker.publicationHash||
    !integrator||!integrated||integrated.sequence>=finalEvent.sequence||integrated.createdAt<worker.publishedAt||!final.integrated.includes(task.id)){
   gaps.push(slot+' 缺少与最终树匹配的已接受发布或集成回执');continue;
  }
  const trace=events.filter(e=>e.runId===run.id&&e.payload.commandId===worker.commandId);
  const ack=trace.find(e=>e.key==='command.acked:'+worker.commandId)!;
  const publication=trace.find(e=>e.type==='code.receipt'&&e.payload.sha256===worker.publicationHash&&e.payload.receiptKey==='published:'+worker.actor)!;
  const accesses=collectFileAccesses(trace,ack,publication,fileHashes);
  byCommand.set(worker.commandId,accesses);
  review.evidenceRefs.push(worker.ref);
  if(!readFiles(slot,accesses,review.readers))gaps.push(slot+' 本次发布前缺少完整的所选文件读取回执');
 }
 if(final.integrated.length!==slots.length||execution.workers.length!==slots.length)gaps.push('最终集成的发布槽位与派单不一致');
 if(plan.strategy==='parallel-workers'){
  const together=new Set<string>();
  for(const overlap of execution.overlaps){
   if(!overlap.slots.every(slot=>slots.includes(slot)))continue;
   // Event sequence disambiguates a read and the other command's ACK/finish in the same millisecond.
   const after=Math.max(...overlap.commandIds.map(id=>events.find(e=>e.runId===run.id&&e.key==='command.acked:'+id)!.sequence));
   const before=Math.min(...overlap.commandIds.map(id=>events.find(e=>e.runId===run.id&&e.key==='command.finished:'+id)!.sequence));
   const reads:ReaderTimes[]=[];
   if(!overlap.commandIds.every((id,index)=>{
    const within=byCommand.get(id)?.filter(a=>a.sequence>after&&a.sequence<before&&a.at>=overlap.startAt&&a.at<=overlap.endAt);
    return within&&readFiles(overlap.slots[index],within,reads);
   }))continue;
   review.windows.push({slots:overlap.slots,startAt:overlap.startAt,endAt:overlap.endAt,reads});
   review.evidenceRefs.push(overlap.ref);
   overlap.slots.forEach(slot=>together.add(slot));
  }
  if(slots.length<2||slots.some(slot=>!together.has(slot)))gaps.push('未验证各助手在执行重叠期间分别通读同一文件快照');
 }
 review.passed=!gaps.length;
 review.reason=gaps.length?gaps.join('；'):(plan.strategy==='parallel-workers'?'已核实各助手在执行重叠期分别通读所选文件，且各自发布已集成。':'已核实实际执行者分别通读所选文件并完成交付。');
 return review;
}
