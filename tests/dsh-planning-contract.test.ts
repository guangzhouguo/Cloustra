import {validateDevelopmentPlan} from '../src/server/orchestration/dsh-development.js';
import {afterEach,expect,it} from 'vitest';
import {rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {p13Fixture} from './helpers/p13-code.js';
import {assignedSlot,codeHash,integrationSlot,requiredWorkerSlots,validateCodeContract,type CodeContract} from '../src/server/orchestration/code-contract.js';
import {planningContract} from '../src/server/orchestration/dsh-planning-contract.js';
import {codeArtifactEvidence,codeTreeHash} from '../src/server/orchestration/code-workspace.js';
import {validateCodeProfile} from '../src/server/orchestration/code-profile.js';
const cleanup:(()=>void)[]=[];afterEach(()=>{for(const close of cleanup.splice(0).reverse())close();});
function fixture(){const f=p13Fixture(false,undefined,c=>{c.artifactRequirements={version:1,subjects:[{id:'source',kind:'git-commit',value:'c'.repeat(40)}],artifacts:[{id:'report',path:'main.mjs',writer:'main',requiredKeys:['facts','sourceRevision'],allowedKeys:['facts','sourceRevision'],identityFields:[{field:'sourceRevision',subjectId:'source'}]}],tests:[{path:'tests.test.mjs',role:'entry',artifactIds:['report']}]};});cleanup.push(()=>{f.store.close();rmSync(f.directory,{recursive:true,force:true});});return f;}
it('freezes separate executor fields, declared artifact shape and subject identity without inferring unknown schemas',()=>{
 const f=fixture(),p=planningContract(f.contract);
 expect(p.contractHash).toBe(codeHash(f.contract));expect(p.workspaceBaseline).toBe(f.contract.baseline);expect(p.subjects[0].value).not.toBe(p.workspaceBaseline);
 expect(p.executorOutputs[0]).toEqual({slot:'main',operation:'finalize',exactStringKeys:['summary','tests','limits']});
 expect(p.artifacts.find(a=>a.path==='main.mjs')?.expectedShape).toMatchObject({state:'declared',requiredKeys:['facts','sourceRevision']});
 expect(p.artifacts.find(a=>a.path==='worker.mjs')?.expectedShape).toEqual({state:'unknown'});
 expect(p.tests).toEqual([{path:'tests.test.mjs',role:'entry',artifactIds:['report']}]);
 f.contract.artifactRequirements!.artifacts[0].requiredKeys.push('late');expect(p.artifacts[0].expectedShape).not.toHaveProperty('requiredKeys',expect.arrayContaining(['late']));
 const old={...f.contract};delete old.artifactRequirements;expect(planningContract(old).artifacts.every(a=>a.expectedShape.state==='unknown')).toBe(true);expect(planningContract(old).tests[0].role).toBe('unknown');
});
it('reserves declared artifact writers while allowing DSH to assign ordinary files directly',()=>{
 const f=fixture(),c=structuredClone(f.contract);c.dispatchReviewVersion=1;
 c.main.writeFiles.push('worker.mjs');c.workers.fix.writeFiles.push('main.mjs');
 const artifact=c.artifactRequirements!.artifacts[0];artifact.path='worker.mjs';artifact.writer='fix';
 const contract=validateCodeContract(c);
 expect(requiredWorkerSlots(contract)).toEqual(['fix']);
 expect(integrationSlot(contract,[]).writeFiles).toEqual(['main.mjs']);
 expect(planningContract(contract).artifacts.find(a=>a.path==='worker.mjs')?.writers).toEqual(['fix']);
 const scope={version:1 as const,harnesses:[{id:'codex',label:'Codex'}],workerSlots:['fix'],requiredWorkerSlots:['fix'],maxParallelWorkers:1};
 const direct={version:1,complexity:'simple',rationale:'Single executor',harnessId:'codex',strategy:'direct',workers:[],mainGoal:'Implement',evaluation:[{id:'verify',method:'Run tests',criterion:'Correct implementation'}]};
 expect(()=>validateDevelopmentPlan(direct,scope)).toThrow('DSH_DEVELOPMENT_CONTRACT');
 artifact.path='main.mjs';artifact.writer='main';expect(assignedSlot(c,'fix').writeFiles).toEqual(['worker.mjs']);
 expect(integrationSlot(c,['fix']).writeFiles).toEqual(['main.mjs']);
});
it.each(['path','writer','subject','keys','test','version'] as const)('rejects an invalid registered %s declaration before planning',fault=>{
 const f=fixture(),c=structuredClone(f.contract),r=c.artifactRequirements!;
 if(fault==='path')r.artifacts[0].path='../outside.json';
 if(fault==='writer')r.artifacts[0].writer='unknown';
 if(fault==='subject')r.artifacts[0].identityFields[0].subjectId='missing';
 if(fault==='keys')r.artifacts[0].requiredKeys.push('undeclared');
 if(fault==='test')r.tests[0].path='not-registered.test.mjs';
 if(fault==='version')(r as {version:number}).version=2;
 expect(()=>validateCodeContract(c)).toThrow();
 const {version:_v,workspaceRoot:_w,...profile}=c;expect(()=>validateCodeProfile({...profile,id:'p',label:'test',workerProvider:'codex'},join(f.directory,'profiles'),['codex'])).toThrow();
});
it.each([
 ['valid',JSON.stringify({facts:[],sourceRevision:'c'.repeat(40)}),'passed','ARTIFACT_DECLARATION_SATISFIED'],
 ['extra',JSON.stringify({facts:[],sourceRevision:'c'.repeat(40),summary:'executor field'}),'failed','ARTIFACT_KEYS_MISMATCH'],
 ['missing',JSON.stringify({sourceRevision:'c'.repeat(40)}),'failed','ARTIFACT_KEYS_MISMATCH'],
 ['identity',JSON.stringify({facts:[],sourceRevision:'d'.repeat(40)}),'failed','ARTIFACT_IDENTITY_MISMATCH'],
 ['suffix','{"facts":[],"sourceRevision":"'+ 'c'.repeat(40)+'"} suffix','failed','ARTIFACT_JSON_INVALID'],
] as const)('checks the complete final %s artifact against registered structure and distinct source identity',(_label,text,status,code)=>{
 const f=fixture(),root=join(f.contract.workspaceRoot,'workspaces/main');writeFileSync(join(root,'main.mjs'),text);
 const final={contractHash:codeHash(f.contract),treeHash:codeTreeHash(root,f.contract)};
 expect(codeArtifactEvidence(f.contract,final)).toMatchObject([{id:'report',status,code,treeHash:final.treeHash,sha256:codeHash(text)}]);
 writeFileSync(join(root,'main.mjs'),text+' ');expect(()=>codeArtifactEvidence(f.contract,final)).toThrow('CODE_FINAL_TREE_CHANGED');
});
it('keeps unregistered semantics outside deterministic artifact verification',()=>{
 const f=fixture(),c:CodeContract={...f.contract};delete c.artifactRequirements;
 const root=join(c.workspaceRoot,'workspaces/main'),final={contractHash:codeHash(c),treeHash:codeTreeHash(root,c)};
 expect(codeArtifactEvidence(c,final)).toEqual([]);
});

it('requires complete frozen requirement ID coverage, rejects invented/duplicate bindings and preserves old plans',()=>{
 const p={version:1,complexity:'simple',rationale:'Check declared report',harnessId:'codex',strategy:'direct',mainGoal:'Write report',workers:[],evaluation:[{id:'report-check',criterion:'Explanation only',method:'Inspect final declared shape',requirementIds:['report']}]};
 const scope={version:1 as const,harnesses:[{id:'codex',label:'Codex'}],workerSlots:[],maxParallelWorkers:2,artifactRequirementIds:['report']};
 expect(validateDevelopmentPlan(p,scope).evaluation[0].requirementIds).toEqual(['report']);
 for(const requirementIds of [undefined,['unknown'],['report','report']]){const changed={...p,evaluation:[{...p.evaluation[0],requirementIds}]};expect(()=>validateDevelopmentPlan(changed,scope)).toThrow('DSH_DEVELOPMENT_CONTRACT');}
 const {artifactRequirementIds:_ids,...oldScope}=scope;expect(()=>validateDevelopmentPlan(p,oldScope)).toThrow();
 const {requirementIds:_r,...oldCriterion}=p.evaluation[0];expect(validateDevelopmentPlan({...p,evaluation:[oldCriterion]},oldScope).evaluation[0]).not.toHaveProperty('requirementIds');
});
