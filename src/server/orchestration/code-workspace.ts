import {syncDirectory,secureDirectory} from '../../shared/private-files.mjs';
import {gitExecutable,gitNull,codeGitEnvironment} from './git-runtime.js';
import {assertProjectWritable,assertProjectDependencies,codeScopeAllows,projectFiles,projectGit,projectMaxBytes,projectDependencies,projectCheckArgs,projectSandbox,type ProjectCheck} from './code-project.js';
import {projectReceipt} from './economics/receipt-projection.mjs';
import {receiptReference} from './economics/receipt-reference.mjs';
import { codeTestSandboxProfile, codeTestSandboxCommand } from './code-sandbox.js';
import { spawnSync } from 'node:child_process';
import { constants, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, writeFileSync, openSync, closeSync, fsyncSync, unlinkSync, symlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {createHash} from 'node:crypto';
import type {DshDevelopmentTrace} from '../../shared/dsh-development.js';
import type { OrchestrationStore } from './store.js';
import { codeFault, codeHash, assignedSlot, integrationSlot, safeCodeDirectory, validateCodeContract, type CodeContract } from './code-contract.js';
import type { ToolScope, RunRecord, CommandRecord } from './types.js';

const MAX_BYTES=64000;
const gitEnv=codeGitEnvironment;
function git(cwd:string,args:string[]):string {
  const r=spawnSync(gitExecutable(),['-c','core.hooksPath='+gitNull,...args],{windowsHide:true,cwd,env:gitEnv,encoding:'utf8',timeout:15000,maxBuffer:2*1024*1024});
  if(r.status!==0)codeFault('CODE_GIT_FAILED');return r.stdout.trimEnd();
}
function checked(root:string,file:string):string {
  if(!file||file.startsWith('/')||file.split('/').some(s=>!s||s==='.'||s==='..'||s==='.git'))codeFault('CODE_PATH_DENIED');
  safeCodeDirectory(root,true);
  let p=root;
  for(const part of file.split('/')){
    p=join(p,part);
    try{
      const s=lstatSync(p);
      if(s.isSymbolicLink()||s.isFile()&&s.nlink>1||!s.isFile()&&!s.isDirectory())codeFault('CODE_UNSAFE_FILE');
    }catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
  }
  return p;
}
function content(root:string,file:string,max=MAX_BYTES):string|null {
  const path=checked(root,file);if(!existsSync(path))return null;
  const s=lstatSync(path);if(!s.isFile()||s.size>max)codeFault('CODE_FILE_TOO_LARGE');
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  try {const b=readFileSync(fd);return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(b);}finally{closeSync(fd);}
}
function atomic(root:string,file:string,text:string|null){
  const path=checked(root,file);
  if(text===null){if(existsSync(path))unlinkSync(path);return;}
  mkdirSync(dirname(path),{recursive:true,mode:0o700});
  const tmp=join(dirname(path),`.p13-${codeHash(file).slice(0,12)}.tmp`);
  // A prior crash's exact temporary is not a new authority. Never follow it.
  if(existsSync(tmp)){if(lstatSync(tmp).isSymbolicLink()||!lstatSync(tmp).isFile())codeFault('CODE_UNSAFE_FILE');unlinkSync(tmp);}
  const fd=openSync(tmp,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_NOFOLLOW,0o600);
  try{writeFileSync(fd,text);fsyncSync(fd);}finally{closeSync(fd);}
  renameSync(tmp,path);
  syncDirectory(dirname(path));
}
export interface CodePublication {actor:string;contractHash:string;treeHash:string;files:{path:string;before:string|null;after:string|null}[];testReceipt:string;output:Record<string,string>}
interface Effect {requestHash:string;actor:string;kind:'write'|'integrate';state:'prepared'|'applied'|'conflict';files:{path:string;before:string|null;after:string|null}[];sourceTaskId?:string;publicationHash?:string}
/** Host-only initialization. Source Git metadata and dirty files are never modified. */
export function prepareCodeRepository(value:CodeContract):void {
  const c=validateCodeContract(value);if(existsSync(c.workspaceRoot))codeFault('CODE_FRESH_ROOT_REQUIRED');
  if(git(c.sourceRepo,['rev-parse',`${c.baseline}^{commit}`])!==c.baseline)codeFault('CODE_BASELINE_MISMATCH');
  const tree=git(c.sourceRepo,['ls-tree','-r',c.baseline]).split('\n').filter(Boolean);
  if(tree.length>(c.project?8192:256)||tree.some(row=>!/^100(?:644|755) blob /.test(row)))codeFault('CODE_UNSUPPORTED_SOURCE_TREE');
  secureDirectory(c.workspaceRoot);
  if(c.project){
    assertProjectDependencies(c);
    projectGit(c.workspaceRoot,['init','--bare',join(c.workspaceRoot,'repository.git')]);
    projectGit(c.workspaceRoot,['--git-dir',join(c.workspaceRoot,'repository.git'),'fetch','--depth=1','--no-tags','--',c.sourceRepo,c.baseline]);
  }else git(c.workspaceRoot,['clone','--no-local','--bare','--',c.sourceRepo,join(c.workspaceRoot,'repository.git')]);
  // The bare clone contains only committed source, not source hooks/config/login state.
  for(const [key,s] of Object.entries({main:c.main,...c.workers})){
    const path=join(c.workspaceRoot,'workspaces',key);mkdirSync(dirname(path),{recursive:true,mode:0o700});
    git(c.workspaceRoot,['--git-dir',join(c.workspaceRoot,'repository.git'),'worktree','add','--detach',path,c.baseline]);
    if(c.project)symlinkSync(projectDependencies(c),join(path,'node_modules'),process.platform==='win32'?'junction':'dir');
    else for(const f of c.readFiles)content(path,f);
    for(const f of c.testFiles)if(content(path,f)===null)codeFault('CODE_TEST_MISSING');
    if(!c.project)for(const f of s.writeFiles)checked(path,f);
  }
  writeFileSync(join(c.workspaceRoot,'identity.json'),JSON.stringify({contractHash:codeHash(c)}),{flag:'wx',mode:0o600});
}
export class CodeWorkspace {
  constructor(private readonly store:OrchestrationStore,private readonly scope:ToolScope,private readonly faultAfterEffect?:(key:string)=>void,private readonly recovery?:{receiptHash:string;round?:number}){}
  private access<T>(action:(run:RunRecord,command:CommandRecord,put:(key:string,value:unknown)=>void)=>T):T{return this.store.codeAccess(this.scope,action,this.recovery) as T;}
  private context(){return this.access((run,command)=>{
    const c=validateCodeContract(run.codeContract); // no nested transaction
    const key=command.role==='main'?'main':this.taskKey(run,command);
    const plan=c.dispatchReviewVersion&&key==='main'?this.store.codeRecord<import('../../shared/dsh-development.js').DshCodeHandoff>(run.id,'dsh-handoff')?.plan:null;
    const assigned=plan&&!this.store.codeRecord(run.id,'delivery-correction')?plan.workers.map(w=>w.slot):[];
    const slot=plan?integrationSlot(c,assigned):assignedSlot(c,key);
    const actor=command.role==='main'?'main':`${command.taskId}:${command.taskRevision}:${command.attempt}`;
    if(JSON.parse(readFileSync(join(c.workspaceRoot,'identity.json'),'utf8')).contractHash!==codeHash(c))codeFault('CODE_CONTRACT_MISMATCH');
    const root=join(c.workspaceRoot,'workspaces',key);safeCodeDirectory(root,true);
    if(git(root,['rev-parse','HEAD'])!==c.baseline)codeFault('CODE_BASELINE_MISMATCH');
    return {c,run,command,key,slot,actor,root};
  });}
  private taskKey(run:RunRecord,command:CommandRecord):string {
    // Reading the public snapshot would nest a transaction; tasks are immutable
    // for code runs and the worker command contains its host-frozen JSON input.
    const task=this.store.codeRecord<{key:string}>(run.id,`task-key:${command.taskId}`);
    if(!task)codeFault('CODE_TASK_SCOPE');return task.key;
  }
  private receipt(key:string,value:unknown){this.access((_r,_c,put)=>put(key,value));}
  private record<T=any>(key:string){return this.store.codeRecord<T>(this.scope.runId,key);}
  private tree(root:string,c:CodeContract){return codeTreeHash(root,c);}
  private gateMutable(){if(this.record('final'))codeFault('CODE_ALREADY_FINALIZED');}
  private recoverEffects(ctx:ReturnType<CodeWorkspace['context']>){
    for(const {key,value} of this.store.codeRecords(ctx.run.id))if(key.startsWith(`effect:${ctx.command.role==='main'?'main':ctx.command.taskId}:`)&&value.state==='prepared')this.apply(key,value,ctx);
    if(this.store.codeRecords(ctx.run.id).some(({key,value})=>key.startsWith(`effect:${ctx.command.role==='main'?'main':ctx.command.taskId}:`)&&value.state==='conflict'))codeFault('CODE_RECOVERY_CONFLICT');
  }
  private apply(key:string,e:Effect,ctx:ReturnType<CodeWorkspace['context']>){
    // Check the entire patch before the first write. Mixed before/after is a
    // recoverable prefix; any unrelated bytes are a conflict, never overwritten.
    this.access(()=>{
      for(const f of e.files){const actual=content(ctx.root,f.path,ctx.c.project?projectMaxBytes:MAX_BYTES);if(actual!==f.before&&actual!==f.after){codeFault('CODE_RECOVERY_CONFLICT');}}
      for(const f of e.files){if(content(ctx.root,f.path,ctx.c.project?projectMaxBytes:MAX_BYTES)!==f.after)atomic(ctx.root,f.path,f.after);}
    });
    this.faultAfterEffect?.(key);
    this.access((_run,_command,put)=>{
      put(key,{...e,state:'applied'});
      if(e.sourceTaskId)put(`integrated:${e.sourceTaskId}`,{publicationHash:e.publicationHash,actor:ctx.actor});
    });
  }
  state(){const ctx=this.context();this.recoverEffects(ctx);return {contract:ctx.c,contractHash:codeHash(ctx.c),slot:ctx.slot,actor:ctx.actor,...(ctx.c.assessmentPolicy?{reviewHistory:this.store.codeReviews(ctx.run.id)}:{}),treeHash:this.tree(ctx.root,ctx.c),receipts:this.store.codeRecords(ctx.run.id).filter(r=>!r.key.startsWith('context-projection:')).map(({key,value})=>({key,state:value.state,treeHash:value.treeHash,passed:value.passed,files:value.files?.map((f:any)=>({path:f.path,beforeHash:f.before===null?null:codeHash(f.before),afterHash:f.after===null?null:codeHash(f.after)}))}))};}
  /** Scoped evidence retrieval deliberately does not reconcile or execute anything. */
  readReceipt(receiptKey:string,receiptHash:string){
    return this.access((_run,command)=>{
      if(command.role!=='main'||!['effect:main:','test:main:'].some(prefix=>receiptKey.startsWith(prefix)&&receiptKey.length>prefix.length))codeFault('CODE_RECEIPT_DENIED');
      const value=this.record(receiptKey);if(!value)codeFault('CODE_RECEIPT_MISSING');
      if(codeHash(value)!==receiptHash)codeFault('CODE_RECEIPT_MISMATCH');return value;
    });
  }
  projectResult(tool:string,args:unknown,value:unknown):unknown {
    return this.access((_run,command,put)=>{
      if(command.role!=='main'||!['code_write','code_patch','code_integrate','code_test'].includes(tool))return value;
      const receiptKey=receiptReference('main',tool,(args as {requestId:string}).requestId)!;
      const receiptHash=codeHash(value),projected={...projectReceipt(tool,value,receiptKey),receiptHash};
      const prefix=`context-projection:${command.id}:`,sequence=this.store.codeRecords(this.scope.runId).filter(r=>r.key.startsWith(prefix)).length;
      put(prefix+sequence,{commandId:command.id,tool,receiptKey,receiptHash,fullBytes:Buffer.byteLength(JSON.stringify(value)),sentBytes:Buffer.byteLength(JSON.stringify(projected)),at:Date.now()});
      return projected;
    });
  }
  read(path:string,offset=0,limit=24000){const ctx=this.context();if(!codeScopeAllows(ctx.c,ctx.c.readFiles,path))codeFault('CODE_PATH_DENIED');const value=content(ctx.root,path,ctx.c.project?projectMaxBytes:MAX_BYTES);return {path,content:ctx.c.project?value?.slice(offset,offset+limit)??null:value,contentHash:value===null?null:codeHash(value),...(ctx.c.project?{offset,totalLength:value?.length??0,truncated:(value?.length??0)>offset+limit}:{})};}
  files(query='',offset=0){const ctx=this.context();if(!ctx.c.project)codeFault('CODE_PROJECT_REQUIRED');const paths=projectFiles(ctx.root).filter(p=>p.includes(query));return {paths:paths.slice(offset,offset+25),total:paths.length,nextOffset:offset+25<paths.length?offset+25:null};}
  search(query:string,pathPrefix=''){
    const ctx=this.context();if(!ctx.c.project)codeFault('CODE_PROJECT_REQUIRED');const hits:{path:string;line:number;text:string}[]=[];
    for(const path of projectFiles(ctx.root).filter(p=>p.startsWith(pathPrefix))){let value:string|null;try{value=content(ctx.root,path,projectMaxBytes);}catch(error){if((error as {code?:string}).code==='CODE_FILE_TOO_LARGE'||error instanceof TypeError)continue;throw error;}
      for(const [i,line] of (value??'').split('\n').entries())if(line.includes(query)){hits.push({path,line:i+1,text:line.slice(0,400)});if(hits.length===100)return {hits,truncated:true};}}
    return {hits,truncated:false};
  }
  patch(requestId:string,path:string,beforeHash:string,oldText:string,newText:string){
    const ctx=this.context();if(!ctx.c.project||!codeScopeAllows(ctx.c,ctx.slot.writeFiles,path))codeFault('CODE_PATH_DENIED');
    const prior=this.record<Effect>(`effect:${ctx.actor}:${requestId}`);
    const before=prior?.files[0]?.before??content(ctx.root,path,projectMaxBytes);
    if(before===null||codeHash(before)!==beforeHash)codeFault('CODE_CONTENT_CONFLICT');
    const i=before.indexOf(oldText);if(!oldText||i<0||before.indexOf(oldText,i+oldText.length)>=0)codeFault('CODE_PATCH_NOT_UNIQUE');
    return this.write(requestId,path,beforeHash,before.slice(0,i)+newText+before.slice(i+oldText.length));
  }
  /** Host reference only; current-file CAS still gates every actual mutation. */
  readBaseline(path:string){const ctx=this.context();if(!codeScopeAllows(ctx.c,ctx.c.readFiles,path))codeFault('CODE_PATH_DENIED');const value=this.baseline(ctx.c,path);return {path,content:value,contentHash:value===null?null:codeHash(value)};}
  write(requestId:string,path:string,beforeHash:string|null,text:string|null){
    const ctx=this.context();this.gateMutable();this.recoverEffects(ctx);
    if(!codeScopeAllows(ctx.c,ctx.slot.writeFiles,path)||text===null&&!ctx.c.project||text!==null&&Buffer.byteLength(text)>(ctx.c.project?projectMaxBytes:MAX_BYTES))codeFault('CODE_PATH_DENIED');
    if(ctx.c.project)assertProjectWritable(ctx.root,path);
    if(this.record(`published:${ctx.actor}`))codeFault('CODE_ALREADY_PUBLISHED');
    const key=`effect:${ctx.actor}:${requestId}`,requestHash=codeHash({path,beforeHash,text}),old=this.record<Effect>(key);
    if(old){if(old.requestHash!==requestHash)codeFault('REQUEST_CONFLICT');return old;}
    this.budget(ctx.actor);
    const before=content(ctx.root,path,ctx.c.project?projectMaxBytes:MAX_BYTES);if((before===null?null:codeHash(before))!==beforeHash)codeFault('CODE_CONTENT_CONFLICT');
    const e:Effect={requestHash,actor:ctx.actor,kind:'write',state:'prepared',files:[{path,before,after:text}]};
    this.receipt(key,e);this.apply(key,e,ctx);return this.record(key);
  }
  private budget(actor:string){if(this.store.codeRecords(this.scope.runId).filter(r=>r.key.includes(`:${actor}:`)).length>=128)codeFault('CODE_OPERATION_LIMIT');}
  test(requestId:string,selection?:ProjectCheck){
    return this.runTest(requestId,selection).test;
  }

  testAndPublish(requestId:string,output:Record<string,string>){
    const {test,publication}=this.runTest(requestId,undefined,output);
    return {test,published:!!publication,...(publication?{testReceipt:publication.testReceipt,publicationHash:codeHash(publication)}:{})};
  }

  private runTest(requestId:string,selection?:ProjectCheck,output?:Record<string,string>){
    const ctx=this.context();this.recoverEffects(ctx);
    if(ctx.c.project&&!selection||!ctx.c.project&&selection)codeFault('CODE_PROJECT_CHECK_INVALID');
    const checkArgs=ctx.c.project?projectCheckArgs(ctx.c,selection!):null;
    const key=`test:${ctx.actor}:${requestId}`,publishKey='published:'+ctx.actor;
    const intent=output?{publicationOutputHash:codeHash(output)}:{};
    // Reserve the operation before running the sandbox. A concurrent caller or a
    // restart observes the receipt, including an unresolved execution.
    const prepared=this.access((_run,_command,put)=>{
      const hash=this.tree(ctx.root,ctx.c),old=this.record(key);
      if(old&&(old.treeHash!==hash||old.publicationOutputHash!==intent.publicationOutputHash||
        codeHash(old.selection??null)!==codeHash(selection??null)))codeFault('REQUEST_CONFLICT');
      const previous=output?this.checkedPublication(ctx,output):undefined;
      if(previous&&(previous.testReceipt!==key||previous.treeHash!==hash))codeFault('REQUEST_CONFLICT');
      if(old)return {hash,old,publication:previous};
      const publication=output?this.makePublication(ctx,hash,key,output):undefined;
      this.budget(ctx.actor);
      put(key,{state:'unknown',treeHash:hash,actor:ctx.actor,...(selection?{selection}:{}),...intent});
      return {hash,old:undefined,publication};
    });
    const {hash,old,publication}=prepared;
    if(old)return {test:old,publication};
    // No shell, user environment, project hooks, install step or arbitrary argv.
    // Deny-by-default file reads plus system runtime and this exact worktree.
    const project=ctx.c.project?projectSandbox(ctx.root,ctx.c):null;
    const profile=project?.profile??codeTestSandboxProfile(ctx.root,ctx.c.readFiles);
    // The experimental spelling supports Node 22 as well as Node 24.
    const sandbox=codeTestSandboxCommand(ctx.root,ctx.c.project?projectFiles(ctx.root):ctx.c.readFiles,checkArgs??['--test','--experimental-test-isolation=none',...ctx.slot.testFiles],profile,project?{dependencies:projectDependencies(ctx.c),temp:project.temp}:undefined);
    const result=(()=>{try{return spawnSync(sandbox.command,sandbox.args,{windowsHide:true,cwd:ctx.root,env:'env' in sandbox?sandbox.env:{PATH:'/usr/bin:/bin',HOME:'/nonexistent',TZ:'UTC',LANG:'C',...(project?{HOME:project.temp,XDG_CONFIG_HOME:project.temp,TMPDIR:project.temp,TMP:project.temp,TEMP:project.temp,CI:'1'}:{})},encoding:'utf8',timeout:(ctx.c.project?180000:12000)+(process.platform==='win32'?6000:0),maxBuffer:128*1024,killSignal:'SIGKILL'});}finally{if('cleanup' in sandbox)sandbox.cleanup();}})();
    this.faultAfterEffect?.(key);
    let conflict=false;
    const receipt=this.access((_run,_command,put)=>{
      const passed=result.status===0&&!result.error&&this.tree(ctx.root,ctx.c)===hash;
      const test={...(selection?{selection}:{}),...intent,state:result.error?'unknown':'completed',treeHash:hash,actor:ctx.actor,
        exitCode:result.status,signal:result.signal,stdout:result.stdout??'',stderr:result.stderr??'',passed};
      put(key,test);
      if(passed&&publication){
        const other=this.record<CodePublication>(publishKey);
        if(other)conflict=codeHash(other)!==codeHash(publication);
        else put(publishKey,publication);
      }
      return test;
    });
    if(conflict)codeFault('REQUEST_CONFLICT');
    return {test:receipt,publication:receipt.passed?publication:undefined};
  }

  private checkedPublication(ctx:ReturnType<CodeWorkspace['context']>,output:Record<string,string>){
    this.gateMutable();
    if(ctx.command.role!=='worker')codeFault('CODE_WORKER_ONLY');
    if(JSON.stringify(Object.keys(output).sort())!==JSON.stringify([...ctx.slot.requiredOutputFields].sort())||Object.values(output).some(v=>typeof v!=='string'||!v.trim()||v.length>8000))codeFault('CODE_OUTPUT_CONTRACT');
    const old=this.record<CodePublication>('published:'+ctx.actor);
    if(old&&codeHash(old.output)!==codeHash(output))codeFault('REQUEST_CONFLICT');
    return old;
  }
  private makePublication(ctx:ReturnType<CodeWorkspace['context']>,treeHash:string,testReceipt:string,output:Record<string,string>):CodePublication {
    this.store.assertPublisherFileReads(ctx.run,ctx.command);
    const files=ctx.slot.writeFiles.map(path=>({path,before:this.baseline(ctx.c,path),after:content(ctx.root,path,ctx.c.project?projectMaxBytes:MAX_BYTES)})).filter(f=>f.before!==f.after);
    if(!files.length)codeFault('CODE_NO_CHANGES');
    return {actor:ctx.actor,contractHash:codeHash(ctx.c),treeHash,files,testReceipt,output};
  }
  publish(requestId:string,output:Record<string,string>){
    const ctx=this.context();this.recoverEffects(ctx);
    return this.access((_run,_command,put)=>{
      const old=this.checkedPublication(ctx,output);if(old)return old;
      const treeHash=this.tree(ctx.root,ctx.c),test=this.store.codeRecords(ctx.run.id).find(r=>r.key.startsWith(`test:${ctx.actor}:`)&&r.value.passed&&r.value.treeHash===treeHash);
      if(!test)codeFault('CODE_TEST_REQUIRED');
      const publication=this.makePublication(ctx,treeHash,test.key,output);
      put('published:'+ctx.actor,publication);return publication;
    });
  }
  private baseline(c:CodeContract,path:string):string|null {
    const exists=git(c.workspaceRoot,['--git-dir',join(c.workspaceRoot,'repository.git'),'ls-tree',c.baseline,'--',path]);
    if(!exists)return null;
    return spawnSync(gitExecutable(),['--git-dir',join(c.workspaceRoot,'repository.git'),'show',`${c.baseline}:${path}`],{windowsHide:true,env:gitEnv,encoding:'utf8',maxBuffer:(c.project?projectMaxBytes:MAX_BYTES)+1}).stdout;
  }
  inspect(taskId:string){
    const ctx=this.context();if(ctx.command.role!=='main')codeFault('CODE_MAIN_ONLY');
    const results=this.store.codeRecords(ctx.run.id).filter(r=>r.key.startsWith(`published:${taskId}:`)).map(r=>({...r,publicationHash:codeHash(r.value)}));
    for(const r of results)this.receipt(`inspected:${r.value.actor}`,{publicationHash:r.publicationHash,commandId:ctx.command.id});return results;
  }
  integrate(requestId:string,taskId:string,publicationHash:string){
    const ctx=this.context();this.gateMutable();this.recoverEffects(ctx);if(ctx.command.role!=='main')codeFault('CODE_MAIN_ONLY');
    const binding=this.record<{actor:string;status:string}>(`accepted:${taskId}`);if(!binding)codeFault('CODE_ACCEPTANCE_REQUIRED');
    const p=this.record<CodePublication>(`published:${binding.actor}`);if(!p||codeHash(p)!==publicationHash)codeFault('CODE_PUBLICATION_MISMATCH');
    const key=`effect:main:${requestId}`,requestHash=codeHash({taskId,publicationHash}),old=this.record<Effect>(key);
    if(old){if(old.requestHash!==requestHash)codeFault('REQUEST_CONFLICT');return old;}
    const e:Effect={kind:'integrate',actor:'main',state:'prepared',requestHash,files:p.files,sourceTaskId:taskId,publicationHash};
    // Conflict detection precedes both receipt and mutation.
    if(p.files.some(f=>content(ctx.root,f.path,ctx.c.project?projectMaxBytes:MAX_BYTES)!==f.before&&content(ctx.root,f.path,ctx.c.project?projectMaxBytes:MAX_BYTES)!==f.after))codeFault('CODE_INTEGRATION_CONFLICT');
    this.receipt(key,e);this.apply(key,e,ctx);return this.record(key);
  }
  finalize(output:Record<string,string>){
    const ctx=this.context();if(ctx.command.role!=='main')codeFault('CODE_MAIN_ONLY');this.recoverEffects(ctx);
    if(JSON.stringify(Object.keys(output).sort())!==JSON.stringify([...ctx.slot.requiredOutputFields].sort())||Object.values(output).some(v=>typeof v!=='string'||!v.trim()||v.length>8000))codeFault('CODE_OUTPUT_CONTRACT');
    const prior=this.record('final');if(prior){if(codeHash(prior.output)!==codeHash(output))codeFault('REQUEST_CONFLICT');assertCodeFinalEvidence(ctx.c,prior);return prior;}
    this.store.assertPublisherFileReads(ctx.run,ctx.command);
    const treeHash=this.tree(ctx.root,ctx.c),test=this.store.codeRecords(ctx.run.id).find(r=>r.key.startsWith('test:main:')&&r.value.passed&&r.value.treeHash===treeHash);
    if(!test)codeFault('CODE_TEST_REQUIRED');
    if(ctx.c.project&&!['typecheck','unit'].every(check=>this.store.codeRecords(ctx.run.id).some(r=>r.key.startsWith('test:main:')&&r.value.passed&&r.value.treeHash===treeHash&&r.value.selection?.check===check)))codeFault('CODE_PROJECT_CHECKS_REQUIRED');
    const ownFiles=(ctx.c.project?[...new Set(projectGit(ctx.root,['diff','--name-only',ctx.c.baseline,'-z']).split('\0').concat(projectGit(ctx.root,['ls-files','--others','--exclude-standard','-z']).split('\0')))].filter(p=>codeScopeAllows(ctx.c,ctx.slot.writeFiles,p)):ctx.slot.writeFiles).filter(f=>this.baseline(ctx.c,f)!==content(ctx.root,f,ctx.c.project?projectMaxBytes:MAX_BYTES));
    const accepted=this.store.codeRecords(ctx.run.id).filter(r=>r.key.startsWith('accepted:')).map(r=>r.key.slice(9));
    if(accepted.some(t=>!this.record(`integrated:${t}`)))codeFault('CODE_INTEGRATION_REQUIRED');
    const hasMainWrite=ownFiles.length>0&&this.store.codeRecords(ctx.run.id).some(r=>r.key.startsWith('effect:main:')&&r.value.kind==='write'&&r.value.state==='applied'&&r.value.files.some((f:any)=>ownFiles.includes(f.path)&&f.before!==f.after));
    if(!hasMainWrite&&!(ctx.c.dispatchReviewVersion&&accepted.length))codeFault('CODE_MAIN_CONTRIBUTION_REQUIRED');
    const result={contractHash:codeHash(ctx.c),treeHash,testReceipt:test.key,ownFiles,integrated:accepted.sort(),output};this.receipt('final',result);return result;
  }
}

export function codeTreeHash(root:string,c:CodeContract,selectedHashes?:Map<string,string|null>):string {
 if(!c.project)return codeHash(c.readFiles.map(path=>[path,content(root,path)]));
 // Capture requested revision files from the exact byte reads used to validate
 // this tree. An absent delivered path remains null, even if an ignored copy exists.
 return codeHash(projectFiles(root).map(file=>{
  const path=checked(root,file);
  const digest=existsSync(path)?codeHash(readFileSync(path)):null;
  if(selectedHashes?.has(file))selectedHashes.set(file,digest);
  return [file,digest];
 }));
}
export function assertCodeFinalEvidence(c:CodeContract,receipt:{treeHash:string;contractHash:string},selectedHashes?:Map<string,string|null>):void {
 if(receipt.contractHash!==codeHash(c)||codeTreeHash(join(c.workspaceRoot,'workspaces','main'),c,selectedHashes)!==receipt.treeHash)codeFault('CODE_FINAL_TREE_CHANGED');
}

/** Host evidence for reviewers: compare protected test bytes against the frozen Git baseline. */
export function codeTestBaselineEvidence(c:CodeContract,receipt:{treeHash:string;contractHash:string}) {
 assertCodeFinalEvidence(c,receipt);
 const root=join(c.workspaceRoot,'workspaces','main');
 return c.testFiles.map(path=>{
  const original=spawnSync(gitExecutable(),['--git-dir',join(c.workspaceRoot,'repository.git'),'show',`${c.baseline}:${path}`],{windowsHide:true,env:gitEnv,encoding:'utf8',maxBuffer:MAX_BYTES+1});
  if(original.status!==0)codeFault('CODE_GIT_FAILED');
  const current=content(root,path);
  return {path,baselineHash:codeHash(original.stdout),currentHash:codeHash(current),unchanged:current===original.stdout};
 });
}

export interface CodeTestSourceBundle {
 sources:(DshDevelopmentTrace['sources'][number]&{text:string|null})[];
 refsByTest:Record<string,string[]>;
 sourcesOmitted:number;
}
/** Runtime reviewer context only. Paths come from host-executed main checks, never model refs. */
export function codeTestSourceEvidence(c:CodeContract,final:{treeHash:string;contractHash:string},tests:{key:string;value:any}[]):CodeTestSourceBundle {
 assertCodeFinalEvidence(c,final);
 const pathsByTest:Record<string,string[]>={};
 for(const r of tests){
  if(!r.key.startsWith('test:main:')||r.value.state!=='completed'||r.value.treeHash!==final.treeHash)continue;
  let paths:string[]=[];
  if(c.project){
   const selection=r.value.selection as ProjectCheck|undefined;
   if(!selection)continue;
   // Revalidate persisted selection; typecheck has no assertion-source claim.
   try{projectCheckArgs(c,selection);}catch{continue;}
   if(selection.check==='unit')paths=selection.files!;
  }else paths=c.dispatchReviewVersion?c.testFiles:c.main.testFiles;
  pathsByTest['stage:'+r.key]=[...new Set(paths)];
 }
 const allPaths=[...new Set(Object.values(pathsByTest).flat())],paths=allPaths.slice(0,16),root=join(c.workspaceRoot,'workspaces','main');
 const sha=(text:string)=>createHash('sha256').update(text).digest('hex');
 let budget=16000;
 const sources:CodeTestSourceBundle['sources']=paths.map(path=>{
  const base={ref:'test-source:'+path,path,protected:c.testFiles.includes(path),baselineHash:null as string|null,unchanged:null as boolean|null};
  try{
   const full=content(root,path,c.project?projectMaxBytes:MAX_BYTES);if(full===null)throw Error('missing');
   const sha256=sha(full),text=full.slice(0,Math.min(8000,budget));budget-=text.length;
   const lines=(value:string)=>value?value.split('\n').length-(value.endsWith('\n')?1:0):0;
   if(base.protected){
    const original=spawnSync('/usr/bin/git',['--git-dir',join(c.workspaceRoot,'repository.git'),'show',`${c.baseline}:${path}`],{env:gitEnv,encoding:'utf8',maxBuffer:MAX_BYTES+1});
    if(original.status===0){base.baselineHash=sha(original.stdout);base.unchanged=sha256===base.baselineHash;}
   }
   return {...base,sha256,startLine:text?1:0,endLine:lines(text),totalLines:lines(full),truncated:text.length<full.length,available:true,text};
  }catch{return {...base,sha256:null,startLine:0,endLine:0,totalLines:0,truncated:false,available:false,text:null};}
 });
 // A source snapshot cannot be attached to an earlier test/tree after any concurrent drift.
 assertCodeFinalEvidence(c,final);
 return {sources,refsByTest:Object.fromEntries(Object.entries(pathsByTest).map(([ref,ps])=>[ref,ps.filter(p=>paths.includes(p)).map(p=>'test-source:'+p)])),sourcesOmitted:allPaths.length-paths.length};
}

/** Read-only final patch. Both bytes and tests must still describe the finalized tree. */
export function finalizedCodeDiff(c:CodeContract,receipt:{treeHash:string;contractHash:string},selectedHashes?:Map<string,string|null>):CodePublication['files'] {
 assertCodeFinalEvidence(c,receipt,selectedHashes);
 const root=join(c.workspaceRoot,'workspaces','main');
 const scopes=[...new Set([c.main,...Object.values(c.workers)].flatMap(slot=>slot.writeFiles))];
 const changed=c.project?new Set(projectGit(root,['diff','--name-only',c.baseline,'-z']).split('\0').concat(projectGit(root,['ls-files','--others','--exclude-standard','-z']).split('\0'))):null;
 const files=c.project?[...changed!].filter(p=>codeScopeAllows(c,scopes,p)):scopes;
 return files.map(path=>{
  const exists=git(c.workspaceRoot,['--git-dir',join(c.workspaceRoot,'repository.git'),'ls-tree',c.baseline,'--',path]);
  // git() trims terminal newlines for command output; blob bytes must be exact.
  const original=exists?spawnSync(gitExecutable(),['--git-dir',join(c.workspaceRoot,'repository.git'),'show',`${c.baseline}:${path}`],{windowsHide:true,env:gitEnv,encoding:'utf8',maxBuffer:(c.project?projectMaxBytes:MAX_BYTES)+1}):null;
  if(original&&original.status!==0)codeFault('CODE_GIT_FAILED');
  return {path,before:original?original.stdout:null,after:content(root,path,c.project?projectMaxBytes:MAX_BYTES)};
 }).filter(f=>f.before!==f.after);
}

/** Complete bounded final-file observations. Diffs and model claims are never parsed as artifacts. */
export function codeArtifactEvidence(c:CodeContract,final:{treeHash:string;contractHash:string}):import('../../shared/dsh-planning-contract.js').ArtifactCheck[] {
 assertCodeFinalEvidence(c,final);
 const checks=(c.artifactRequirements?.artifacts??[]).map(a=>{
  const base={id:a.id,path:a.path,treeHash:final.treeHash,contractHash:final.contractHash,sha256:null as string|null,observedKeys:null as string[]|null};
  try{
   const text=content(join(c.workspaceRoot,'workspaces','main'),a.path);if(text===null)return {...base,status:'failed' as const,code:'ARTIFACT_MISSING'};
   base.sha256=codeHash(text);let value:unknown;try{value=JSON.parse(text);}catch{return {...base,status:'failed' as const,code:'ARTIFACT_JSON_INVALID'};}
   if(!value||typeof value!=='object'||Array.isArray(value))return {...base,status:'failed' as const,code:'ARTIFACT_OBJECT_REQUIRED'};
   base.observedKeys=Object.keys(value);
   if(a.requiredKeys.some(k=>!Object.hasOwn(value,k))||base.observedKeys.some(k=>!a.allowedKeys.includes(k)))return {...base,status:'failed' as const,code:'ARTIFACT_KEYS_MISMATCH'};
   if(a.identityFields.some(f=>(value as Record<string,unknown>)[f.field]!==c.artifactRequirements!.subjects.find(s=>s.id===f.subjectId)!.value))return {...base,status:'failed' as const,code:'ARTIFACT_IDENTITY_MISMATCH'};
   return {...base,status:'passed' as const,code:'ARTIFACT_DECLARATION_SATISFIED'};
  }catch{return {...base,status:'unknown' as const,code:'ARTIFACT_UNAVAILABLE'};}
 });
 assertCodeFinalEvidence(c,final);return checks;
}
