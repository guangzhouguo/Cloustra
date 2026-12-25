import type {DshReviewSourceEvidence} from '../../shared/dsh-lead.js';
/** Allocate new source excerpts against the serialized whole request, including JSON escaping. */
export function dshReviewContext(prefix:string,payload:any,limit=60000,sourceReceipts?:Record<string,string[]>):{prompt:string;reviewSourceEvidence?:DshReviewSourceEvidence} {
 if(!Array.isArray(payload.expert?.testSources))return {prompt:prefix+JSON.stringify(payload)};
 const context=structuredClone(payload),expert=context.expert,original=expert.testSources as any[],originalTests=structuredClone(expert.testEvidence??[]);
 const priorOmitted=Number(expert.testSourcesOmitted)||0;
 let retained=[...original],omitBindings=false;
 let citableRefsByTest:Record<string,string[]>={};
 const setSources=(budget:number)=>{
  expert.testSources=retained.map(source=>{
   if(typeof source.text!=='string')return {...source};
   const text=source.text.slice(0,budget);budget-=text.length;
   return {...source,text,startLine:text?source.startLine:0,endLine:text?source.startLine+text.split('\n').length-1-(text.endsWith('\n')?1:0):0,truncated:source.truncated||text.length<source.text.length};
  });
  expert.testSourcesOmitted=priorOmitted+original.length-retained.length;
  const refs=new Set(retained.map(s=>s.ref));
  expert.testEvidence=originalTests.map((test:any)=>{const copy={...test,sourceRefs:(test.sourceRefs??[]).filter((ref:string)=>refs.has(ref))};if(omitBindings){delete copy.sourceRefs;delete copy.finalMain;delete copy.finalTreeMatch;}return copy;});
  if(sourceReceipts){
   const visible=new Set(expert.testSources.filter((s:any)=>s.available&&s.sha256&&s.text?.length).map((s:any)=>s.ref));
   citableRefsByTest={};
   for(const test of expert.testEvidence){
    if(!test.finalMain||!test.finalTreeMatch||!test.passed||!payload.evidenceRefs?.includes(test.ref))continue;
    const bound=(test.sourceRefs??[]).filter((ref:string)=>visible.has(ref)&&sourceReceipts[test.ref]?.includes(ref));
    if(bound.length)citableRefsByTest[test.ref]=bound;
   }
   context.evidenceRefs=[...new Set([...(payload.evidenceRefs??[]),...Object.values(citableRefsByTest).flat()])];
   expert.evidenceRefs=context.evidenceRefs;
  }
 };
 const render=()=>prefix+JSON.stringify(context);
 setSources(original.reduce((n,s)=>n+(s.text?.length??0),0));
 if(render().length>limit){
  setSources(0);
  while(render().length>limit&&retained.length){retained.pop();setSources(0);}
  if(render().length>limit){omitBindings=true;setSources(0);}
  // The pre-existing report remains explicitly truncated if even metadata exhausts the envelope.
  if(render().length>limit&&typeof expert.report==='string'){
   const report=expert.report;expert.truncated=true;
   let lo=0,hi=report.length;
   while(lo<hi){const mid=Math.ceil((lo+hi)/2);expert.report=report.slice(0,mid);if(render().length<=limit)lo=mid;else hi=mid-1;}
   expert.report=report.slice(0,lo);
  }
  let lo=0,hi=retained.reduce((n,s)=>n+(s.text?.length??0),0);
  while(lo<hi){const mid=Math.ceil((lo+hi)/2);setSources(mid);if(render().length<=limit)lo=mid;else hi=mid-1;}
  setSources(lo);
 }
 const sources=expert.testSources.map(({text:_text,...metadata}:any)=>metadata);
 const refsByTest=Object.fromEntries(expert.testEvidence.filter((t:any)=>t.sourceRefs?.length).map((t:any)=>[t.ref,t.sourceRefs]));
 return {prompt:render(),reviewSourceEvidence:{reviewedDigest:context.expertDigest,sources,refsByTest,...(sourceReceipts?{citableRefsByTest}:{}),sourcesOmitted:expert.testSourcesOmitted}};
}
