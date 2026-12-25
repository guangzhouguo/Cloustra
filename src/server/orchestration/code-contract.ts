import { z } from 'zod';
import {sameHostPath,withinHostPath} from './host-path.js';
import {artifactRequirementsSchema,validateArtifactRequirements} from './dsh-planning-contract.js';
import {assessmentPolicySchema} from './code-assessment-schema.js';
import {validateCodeAssessmentPolicy} from './code-assessment-criteria.js';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';

export function codeFault(code:string):never {throw Object.assign(new Error(code),{code});}
export const codeHash = (value:unknown) => createHash('sha256').update(typeof value==='string'||Buffer.isBuffer(value)?value:JSON.stringify(value)).digest('hex');
const file=z.string().min(1).max(200).refine(p=>!p.startsWith('/')&&p.split('/').every(s=>/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(s)&&!['node_modules','.git'].includes(s)&&!s.endsWith('.')&&!/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(s))&&!/(^|\/)(?:\.env|credentials|id_rsa)/i.test(p));
const scope=z.union([file,z.literal('**'),z.string().refine(p=>p.endsWith('/**')&&file.safeParse(p.slice(0,-3)).success)]);
const slot=z.object({goal:z.string().min(1).max(4000),writeFiles:z.array(scope).min(1).max(16),testFiles:z.array(file).max(8),requiredOutputFields:z.array(z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,40}$/)).min(1).max(12)}).strict();
const project=z.object({version:z.literal(1),kind:z.literal('node-typescript'),followHead:z.literal(true),instructions:z.string().min(1).max(24000)}).strict();
const schema=z.object({version:z.literal(1),dispatchReviewVersion:z.literal(1).optional(),sharedFileReadVersion:z.literal(1).optional(),artifactRequirements:artifactRequirementsSchema.optional(),project:project.optional(),sourceRepo:z.string(),baseline:z.string().regex(/^[a-f0-9]{40}$/),workspaceRoot:z.string(),readFiles:z.array(scope).min(1).max(64),testFiles:z.array(file).max(8),main:slot,assessmentPolicy:assessmentPolicySchema.optional(),repair:z.object({maxRounds:z.number().int().min(2).max(4)}).strict().optional(),workers:z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,60}$/),slot)}).strict();
export type CodeContract=z.infer<typeof schema>;
export type CodeSlot=CodeContract['main'];
export function safeCodeDirectory(path:string,existing=false):string {
  if(!isAbsolute(path)||resolve(path)!==path)codeFault('CODE_INVALID_DIRECTORY');
  for(let p=path;;p=dirname(p)){
    try{if(lstatSync(p).isSymbolicLink())codeFault('CODE_SYMLINK');}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
    if(p===dirname(p))break;
  }
  if(existing&&(!existsSync(path)||!lstatSync(path).isDirectory()||!sameHostPath(realpathSync(path),path)))codeFault('CODE_INVALID_DIRECTORY');
  return path;
}
export function validateCodeContract(value:unknown):CodeContract {
  const c=schema.parse(value);
  if(c.assessmentPolicy)c.assessmentPolicy=validateCodeAssessmentPolicy(c.assessmentPolicy);
  safeCodeDirectory(c.sourceRepo,true);safeCodeDirectory(c.workspaceRoot);
  if(withinHostPath(c.workspaceRoot,c.sourceRepo)||withinHostPath(c.sourceRepo,c.workspaceRoot))codeFault('CODE_OVERLAPPING_DIRECTORY');
  const slots=[c.main,...Object.values(c.workers)],all=slots.flatMap(s=>s.writeFiles);
  if(Object.keys(c.workers).some(k=>['main','constructor','prototype','__proto__'].includes(k))||Object.keys(c.workers).length>4||new Set(c.readFiles).size!==c.readFiles.length||slots.some(s=>new Set(s.writeFiles).size!==s.writeFiles.length||new Set(s.requiredOutputFields).size!==s.requiredOutputFields.length))codeFault('CODE_INVALID_CONTRACT');
  if(c.project){
    // Project access is enrolled locally, never supplied by HTTP. The first
    // project adapter uses one Codex executor; old worker contracts stay exact.
    if(Object.keys(c.workers).length||c.repair||c.assessmentPolicy||c.testFiles.length||c.main.testFiles.length||JSON.stringify(c.readFiles)!=='["**"]')codeFault('CODE_INVALID_PROJECT_CONTRACT');
  }else if(!c.testFiles.length||slots.some(s=>!s.testFiles.length||s.testFiles.some(f=>!c.testFiles.includes(f)))||[...c.readFiles,...all].some(f=>!file.safeParse(f).success)||all.some(f=>!c.readFiles.includes(f))||c.testFiles.some(f=>!c.readFiles.includes(f)||all.includes(f)||!f.endsWith('.test.mjs')))codeFault('CODE_INVALID_CONTRACT');
  validateArtifactRequirements(c);
  return c;
}
export function codeSlot(c:CodeContract,key:string):CodeSlot {
  return key==='main'?c.main:(Object.hasOwn(c.workers,key)?c.workers[key]:undefined)??codeFault('CODE_TASK_SCOPE');
}

export function requiredWorkerSlots(contract:Pick<CodeContract,'artifactRequirements'>):string[] {
 return [...new Set(contract.artifactRequirements?.artifacts.map(a=>a.writer).filter(w=>w!=='main')??[])];
}

/** Use named writers only for artifacts explicitly bound to them. */
export function assignedSlot(contract:CodeContract,key:string):CodeSlot {
 const slot=codeSlot(contract,key);
 if(!contract.dispatchReviewVersion||!contract.artifactRequirements)return slot;
 const reserved=new Set(contract.artifactRequirements.artifacts.filter(a=>a.writer!==key).map(a=>a.path));
 return {...slot,writeFiles:slot.writeFiles.filter(path=>!reserved.has(path))};
}

/** Unassigned files in the approved team scope fall to the integrator. */
export function integrationSlot(contract:CodeContract,assigned:string[]):CodeSlot {
 const reserved=new Set(assigned.flatMap(key=>assignedSlot(contract,key).writeFiles));
 const fixed=new Set(contract.artifactRequirements?.artifacts.filter(a=>a.writer!=='main').map(a=>a.path));
 const available=[contract.main,...Object.values(contract.workers)].flatMap(slot=>slot.writeFiles);
 return {...contract.main,testFiles:[...contract.testFiles],writeFiles:[...new Set(available)].filter(path=>!reserved.has(path)&&!fixed.has(path))};
}
