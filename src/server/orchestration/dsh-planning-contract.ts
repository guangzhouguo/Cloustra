import {z} from 'zod';
import {createHash} from 'node:crypto';
import type {CodeContract} from './code-contract.js';
import type {DshPlanningContract} from '../../shared/dsh-planning-contract.js';
const id=z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,60}$/),key=z.string().min(1).max(120);
const path=z.string().min(1).max(200).refine(p=>!p.startsWith('/')&&p.split('/').every(s=>/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(s)&&!['node_modules','.git'].includes(s)));
export const artifactRequirementsSchema=z.object({version:z.literal(1),
 subjects:z.array(z.object({id,kind:z.enum(['git-commit','sha256']),value:z.string().regex(/^[a-f0-9]{40}([a-f0-9]{24})?$/)}).strict()).max(16),
 artifacts:z.array(z.object({id,path,writer:id,requiredKeys:z.array(key).max(64),allowedKeys:z.array(key).max(64),identityFields:z.array(z.object({field:key,subjectId:id}).strict()).max(16)}).strict()).max(32),
 tests:z.array(z.object({path,role:z.enum(['entry','helper','unknown']),artifactIds:z.array(id).max(32)}).strict()).max(8),
}).strict();
export function validateArtifactRequirements(c:CodeContract){
 const r=c.artifactRequirements;if(!r)return;
 const invalid=()=>{throw Object.assign(Error('CODE_ARTIFACT_REQUIREMENTS_INVALID'),{code:'CODE_ARTIFACT_REQUIREMENTS_INVALID'});};
 const unique=(v:string[])=>new Set(v).size===v.length;
 if(c.project||!unique(r.subjects.map(s=>s.id))||!unique(r.artifacts.map(a=>a.id))||!unique(r.artifacts.map(a=>a.path))||!unique(r.tests.map(t=>t.path)))invalid();
 if(r.subjects.some(s=>s.value.length!==(s.kind==='git-commit'?40:64)))invalid();
 for(const a of r.artifacts){
  const slot=a.writer==='main'?c.main:c.workers[a.writer];
  if(!slot||!slot.writeFiles.includes(a.path)||!c.readFiles.includes(a.path)||!unique(a.requiredKeys)||!unique(a.allowedKeys)||a.requiredKeys.some(k=>!a.allowedKeys.includes(k))||!unique(a.identityFields.map(f=>f.field))||a.identityFields.some(f=>!a.requiredKeys.includes(f.field)||!r.subjects.some(s=>s.id===f.subjectId)))invalid();
 }
 if(r.tests.some(t=>!c.testFiles.includes(t.path)||!unique(t.artifactIds)||t.artifactIds.some(id=>!r.artifacts.some(a=>a.id===id))))invalid();
}
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
/** Called only while creating a new preview. Existing rounds retain their saved snapshot. */
export function planningContract(c:CodeContract):DshPlanningContract {
 const r=c.artifactRequirements,slots=[['main',c.main],...Object.entries(c.workers)] as const;
 const value={version:1 as const,contractHash:hash(c),workspaceBaseline:c.baseline,subjects:r?.subjects??[],
  executorOutputs:slots.map(([slot,s])=>({slot,operation:slot==='main'?'finalize' as const:'publish' as const,exactStringKeys:[...s.requiredOutputFields]})),
  artifacts:[...new Set(slots.flatMap(([,s])=>s.writeFiles))].map(path=>{const declaration=r?.artifacts.find(a=>a.path===path);
   const enrolled=slots.filter(([,slot])=>slot.writeFiles.includes(path)).map(([key])=>key);
   const writers=c.dispatchReviewVersion?(declaration?[declaration.writer]:[...new Set(['main',...enrolled])]):enrolled;
   return {path,writers,expectedShape:declaration?{state:'declared' as const,declarationDigest:hash(declaration),...declaration}:{state:'unknown' as const}};}),
  tests:c.testFiles.map(path=>r?.tests.find(t=>t.path===path)??{path,role:'unknown' as const,artifactIds:[]}),
 };
 return structuredClone({...value,snapshotDigest:hash(value)});
}
