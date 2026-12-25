import {afterEach,expect,it} from 'vitest';
import {mkdtempSync,realpathSync,mkdirSync,writeFileSync,readFileSync,rmSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {CodeWorkspace,prepareCodeRepository,finalizedCodeDiff,codeTestSourceEvidence} from '../src/server/orchestration/code-workspace.js';
import {codeHash,validateCodeContract,type CodeContract} from '../src/server/orchestration/code-contract.js';
import {projectGit,projectPath} from '../src/server/orchestration/code-project.js';
import {verifyCodeProfileSource,type CodeProfile} from '../src/server/orchestration/code-profile.js';
import {CodeProductService} from '../src/server/orchestration/code-product.js';
import {callOrchestrationTool} from '../src/server/orchestration/tools.js';
import {OrchestrationStore} from '../src/server/orchestration/store.js';
const cleanup:(()=>void|Promise<void>)[]=[];afterEach(async()=>{for(const fn of cleanup.splice(0).reverse())await fn();});
function fixture(){
 const directory=realpathSync(mkdtempSync(join(tmpdir(),'butler-project-'))),source=join(directory,'source');mkdirSync(source);cleanup.push(()=>rmSync(directory,{recursive:true,force:true}));
 const put=(path:string,text:string)=>{mkdirSync(join(source,path,'..'),{recursive:true});writeFileSync(join(source,path),text);};
 put('package.json','{"name":"test","type":"module"}\n');put('package-lock.json','{}\n');put('tsconfig.json','{}\n');put('vitest.config.ts','export default {};\n');put('.gitignore','node_modules/\nignored.ts\n');put('src/large.ts','// filler\n'.repeat(10000)+'export const value=0;\n');put('tests/value.test.ts','test fixture\n');
 for(let i=0;i<260;i++)put(`src/file${i}.ts`,`export const v${i}=0;\n`);
 projectGit(source,['init','-q']);projectGit(source,['add','.']);projectGit(source,['-c','user.name=Test','-c','user.email=test@example.invalid','commit','-qm','fixture']);
 // Synthetic executables isolate host sandbox/receipt behavior; real TypeScript
 // and Vitest are exercised separately against the enrolled Mac Butler tree.
 put('node_modules/typescript/package.json','{"type":"module"}');put('node_modules/typescript/bin/tsc',`import {writeFileSync,readFileSync} from 'node:fs';let denied=0;for(const p of [${JSON.stringify(join(directory,'outside.txt'))},${JSON.stringify(join(source,'package.json'))}]){try{readFileSync(p);}catch{denied++;}try{writeFileSync(p,'bad');}catch{denied++;}}if(denied!==4)process.exit(1);console.log('sandbox verified');`);
 put('node_modules/vitest/vitest.mjs',"console.log('synthetic selected tests passed');");
 writeFileSync(join(directory,'outside.txt'),'private');
 const c:CodeContract={version:1,sourceRepo:source,baseline:projectGit(source,['rev-parse','HEAD']).trim(),workspaceRoot:join(directory,'owned'),project:{version:1,kind:'node-typescript',followHead:true,instructions:'Follow repo rules'},readFiles:['**'],testFiles:[],main:{goal:'Implement objective',writeFiles:['src/**','tests/**','docs/**','ignored.ts'],testFiles:[],requiredOutputFields:['summary','tests','limits']},workers:{}};
 const {version:_v,workspaceRoot:_w,...template}=c;const profile:CodeProfile={...template,id:'project',label:'Project',workerProvider:'codex'};
 return {directory,source,c,profile,put};
}
function workspace(){const f=fixture();verifyCodeProfileSource(f.profile);prepareCodeRepository(f.c);const store=new OrchestrationStore(join(f.directory,'state.sqlite'));cleanup.push(()=>store.close());const run=store.createRun({objective:'Implement project requirement',coordinationPolicy:'adaptive-v1',codeContract:f.c}),lease=store.acquireLease(run.id,'test',300000),command=store.schedule(lease,[],[{role:'main',dedupeKey:'main',input:'project task'}])[0];store.claimCommand(lease,command.id);store.bindThread(lease,command.id,'main-thread');store.beginSubmission(lease,command.id);store.ackCommand(lease,command.id,'main-turn');const scope={runId:run.id,owner:lease.owner,epoch:lease.epoch,commandId:command.id};store.planRun(scope,{requestId:'plan',mode:'direct',reason:'Single project executor',acceptance:'Actual checks',ownWork:'Implement project'});return {...f,store,scope,w:new CodeWorkspace(store,scope),root:join(f.c.workspaceRoot,'workspaces/main')};}
it('admits a full project but retains legacy size/scope limits and denies private paths',()=>{
 const f=fixture();expect(()=>verifyCodeProfileSource(f.profile)).not.toThrow();expect(()=>verifyCodeProfileSource({...f.profile,project:undefined})).toThrow('CODE_UNSUPPORTED_SOURCE_TREE');expect(()=>validateCodeContract({...f.c,project:undefined})).toThrow('CODE_INVALID_CONTRACT');
 for(const p of ['../file','/tmp/file','.env','src/.env','node_modules/a','src/credentials.json','src/key.pem','.local/config','src/../secret'])expect(projectPath(p)).toBe(false);
 expect(()=>validateCodeContract({...f.c,workers:{worker:f.c.main}})).toThrow('CODE_INVALID_PROJECT_CONTRACT');
});
it('patches large source files with CAS, exact retries and deletion, preserving source bytes',()=>{
 const {w,root,source,c,store,scope}=workspace(),before=w.read('src/large.ts',99000,2000);expect(before.totalLength).toBeGreaterThan(64000);expect(before.content).toContain('export const value=0');
 const args=['edit','src/large.ts',before.contentHash!,'export const value=0','export const value=1'] as const;
 const reply=callOrchestrationTool(store,scope,'code_patch',{requestId:args[0],path:args[1],beforeHash:args[2],oldText:args[3],newText:args[4]},undefined,'compact-v1');expect(reply.isError).toBe(false);expect(JSON.stringify(reply)).not.toContain('filler');expect(w.patch(...args).state).toBe('applied');expect(()=>w.patch('stale',args[1],args[2],args[3],args[4])).toThrow('CODE_CONTENT_CONFLICT');
 expect(w.search('export const value=1','src/')).toMatchObject({hits:[{path:'src/large.ts'}]});expect(w.files('file').total).toBe(260);
 const paths:string[]=[];let offset:number|null=0;while(offset!==null){const page=w.files('file',offset);expect(page.paths.length).toBeLessThanOrEqual(25);paths.push(...page.paths);offset=page.nextOffset;}expect(new Set(paths).size).toBe(260);
 const removed=w.read('src/file0.ts');w.write('delete','src/file0.ts',removed.contentHash,null);
 symlinkSync(join(source,'package.json'),join(root,'src/link.ts'));expect(()=>w.read('src/link.ts')).toThrow('CODE_UNSAFE_FILE');rmSync(join(root,'src/link.ts'));
 expect(()=>w.write('ignored','ignored.ts',null,'x')).toThrow('CODE_PROJECT_IGNORED_PATH');
 expect(()=>w.write('secret','src/credentials.json',null,'x')).toThrow('CODE_PATH_DENIED');expect(readFileSync(join(source,'src/large.ts'),'utf8')).toContain('value=0');
 const state=w.state(),diff=finalizedCodeDiff(c,{treeHash:state.treeHash,contractHash:codeHash(c)});expect(diff.map(f=>f.path)).toContain('src/file0.ts');expect(diff.find(f=>f.path==='src/file0.ts')?.after).toBeNull();
});
it('requires both host checks on the final tree; receipts bind test selection and sandbox denies source/personal access',()=>{
 const {w,store,scope}=workspace();const before=w.read('src/file1.ts');w.write('edit','src/file1.ts',before.contentHash,'export const v1=1;\n');
 expect(()=>w.test('missing')).toThrow('CODE_PROJECT_CHECK_INVALID');expect(()=>w.test('bad',{check:'unit',files:['../outside.test.ts']})).toThrow('CODE_PROJECT_TEST_FILES_REQUIRED');
 const typecheck=w.test('types',{check:'typecheck'});expect(typecheck,JSON.stringify(typecheck)).toMatchObject({passed:true,state:'completed'});
 const output={summary:'Changed',tests:'Actual host checks',limits:'Synthetic executables'};expect(()=>w.finalize(output)).toThrow('CODE_PROJECT_CHECKS_REQUIRED');
 expect(w.test('unit',{check:'unit',files:['tests/value.test.ts']})).toMatchObject({passed:true});expect(()=>w.test('unit',{check:'unit',files:['tests/another.test.ts']})).toThrow('REQUEST_CONFLICT');
 const current=w.read('src/file1.ts');w.write('later','src/file1.ts',current.contentHash,'export const v1=2;\n');expect(()=>w.finalize(output)).toThrow('CODE_TEST_REQUIRED');
 w.test('types2',{check:'typecheck'});w.test('unit2',{check:'unit',files:['tests/value.test.ts']});expect(w.finalize(output).ownFiles).toEqual(['src/file1.ts']);
 const completed=callOrchestrationTool(store,scope,'complete_run',{requestId:'done',acceptedResultIds:[],ownContribution:'Implemented the file and checked final tree',report:'Exact scoped result'},undefined,'compact-v1');
 expect(completed.isError).toBe(false);const ack=JSON.parse(completed.content[0].text);expect(ack).toMatchObject({status:'completed',report:'Exact scoped result'});expect(ack).not.toHaveProperty('codeContract');expect(ack).not.toHaveProperty('objective');expect(store.snapshot(scope.runId).run.codeContract?.project?.instructions).toBe('Follow repo rules');

});
it('freezes current HEAD per preview, retains old previews and never includes uncommitted source changes',()=>{
 const f=fixture(),service=new CodeProductService({dataDir:join(f.directory,'product'),codexBin:process.execPath,model:'test-model',profiles:[f.profile]});cleanup.push(()=>service.close());
 const first=service.preview({requestId:randomUUID(),profileId:f.profile.id,objective:'First'});f.put('src/file1.ts','export const v1=2;\n');projectGit(f.source,['add','src/file1.ts']);projectGit(f.source,['-c','user.name=Test','-c','user.email=test@example.invalid','commit','-qm','new baseline']);
 const request={requestId:randomUUID(),profileId:f.profile.id,objective:'Second'},second=service.preview(request);expect(second.contract.baseline).not.toBe(first.contract.baseline);expect(service.preview(request)).toEqual(second);
 f.put('src/file1.ts','user uncommitted work\n');const job=service.create({requestId:randomUUID(),previewId:second.id,contractHash:second.contractHash});expect(job.initializationError).toBeNull();expect(readFileSync(join(f.source,'src/file1.ts'),'utf8')).toBe('user uncommitted work\n');expect(job.preview.contract.baseline).toBe(second.contract.baseline);
});

it('exposes only executed final-main project test source paths and marks mutable tests separately',()=>{
 const {w,c,store,scope}=workspace(),before=w.read('src/file1.ts');w.write('source-edit','src/file1.ts',before.contentHash,'export const v1=3;\n');
 w.test('source-types',{check:'typecheck'});w.test('source-unit',{check:'unit',files:['tests/value.test.ts']});
 const final=w.finalize({summary:'Changed',tests:'Selected checks',limits:'Synthetic executables'}),receipts=store.codeRecords(scope.runId);
 const bad={key:'test:main:forged-selection',value:{state:'completed',treeHash:final.treeHash,selection:{check:'unit',files:['../outside.test.ts']}}};
 const bundle=codeTestSourceEvidence(store.snapshot(scope.runId).run.codeContract!,final,[...receipts,bad]);
 expect(bundle.refsByTest).toEqual({'stage:test:main:source-types':[],'stage:test:main:source-unit':['test-source:tests/value.test.ts']});
 expect(bundle.sources).toEqual([expect.objectContaining({path:'tests/value.test.ts',text:'test fixture\n',protected:false,baselineHash:null,unchanged:null,available:true,truncated:false})]);
});
