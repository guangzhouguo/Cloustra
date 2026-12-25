import type {CodeProductDetail} from '../../shared/code-product.js';
import type {DshDevelopmentTrace} from '../../shared/dsh-development.js';
import {sharedFileCriterionId} from './dsh-development.js';
import type {CodeTestSourceBundle} from './code-workspace.js';

/** No status promotion: execution facts and the model's coverage judgment remain separate. */
export function developmentTrace(detail:CodeProductDetail,receipts:{key:string;value:any}[],bundle:CodeTestSourceBundle,evidenceRefs:string[]):DshDevelopmentTrace {
 const final=detail.final,review=detail.leader?.developmentReview,plan=detail.leader?.developmentPlan;
 const allTests=receipts.filter(r=>r.key.startsWith('test:')),visible=allTests.slice(-24),known=new Set(evidenceRefs);
 if(final?.verified&&detail.leader?.reviewSourceEvidence?.reviewedDigest===final.digest){
  for(const [stage,refs] of Object.entries(detail.leader.reviewSourceEvidence.citableRefsByTest??{})){
   for(const ref of refs)if(known.has(stage)&&bundle.refsByTest[stage]?.includes(ref))known.add(ref);
  }
 }
 const testRefs=new Set(allTests.map(r=>'stage:'+r.key));
 return {version:1,...(final?.verified&&detail.revisionFiles?{revisionFiles:detail.revisionFiles}:{}),artifact:{digest:final?.digest??null,treeHash:final?.treeHash??null,verified:final?.verified===true},reviewCurrent:!!final?.verified&&review?.expertDigest===final.digest,
  criteria:(plan?.evaluation??[]).map(e=>{
   const check=review?.checks.find(c=>c.id===e.id),refs=check?.evidenceRefs??[];
   return {...e,reviewStatus:check?.status??null,explanation:check?.explanation.slice(0,500)??null,coverageSource:!check?'unreviewed':plan?.sharedFileRead==='each-executor'&&e.id===sharedFileCriterionId?'host-review':'model-review',evidenceRefs:refs,testRefs:refs.filter(ref=>testRefs.has(ref)),artifactRefs:refs.filter(ref=>known.has(ref)&&(ref.startsWith('diff:')||ref.startsWith('final:'))),missingRefs:refs.filter(ref=>!known.has(ref))};
  }),
  tests:visible.map(({key,value:v})=>({ref:'stage:'+key,state:typeof v.state==='string'?v.state:'unknown',passed:typeof v.passed==='boolean'?v.passed:null,exitCode:typeof v.exitCode==='number'?v.exitCode:null,treeHash:typeof v.treeHash==='string'?v.treeHash:null,finalTreeMatch:!!final?.verified&&v.treeHash===final.treeHash,finalMain:key.startsWith('test:main:')&&!!final?.verified&&v.treeHash===final.treeHash,sourceRefs:bundle.refsByTest['stage:'+key]??[]})),
  sources:bundle.sources.map(({text:_text,...metadata})=>metadata),limits:{testsOmitted:allTests.length-visible.length,sourcesOmitted:bundle.sourcesOmitted}};
}
