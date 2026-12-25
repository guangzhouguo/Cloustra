import {z} from 'zod';
import {workflowSteps,type WorkflowReuse,type WorkflowSource} from '../../shared/workflow-memory.js';
import {codeHash,type CodeContract} from './code-contract.js';
const hash=z.string().regex(/^[a-f0-9]{64}$/);
export const workflowSourceSchema=z.object({jobId:z.string().uuid(),revision:z.number().int().positive(),digest:hash}).strict();
export const workflowReuseSchema=z.object({version:z.literal(1),profileDigest:hash,contractHash:hash,
 steps:z.array(z.enum(['scope','main','delegate','inspect','review','integrate','test','report','accept'])).max(9),source:workflowSourceSchema.nullable()}).strict();
export function buildWorkflowReuse(contract:CodeContract,profileDigest:string,source:WorkflowSource|null):WorkflowReuse{
 return workflowReuseSchema.parse({version:1,profileDigest,contractHash:codeHash(contract),steps:workflowSteps(Object.keys(contract.workers).length),source});
}
export function validateWorkflowReuse(value:unknown,contract:CodeContract):WorkflowReuse{
 const parsed=workflowReuseSchema.parse(value);
 if(codeHash(parsed)!==codeHash(buildWorkflowReuse(contract,parsed.profileDigest,parsed.source)))throw Error('WORKFLOW_CONTRACT_MISMATCH');
 return parsed;
}
/** Retrieval uses the frozen contract, never goal text. Keep all recovery/evidence tools.
 * A contract with no Worker cannot use delegation, review or integration tools. */
export function selectWorkflowTools<T extends {name:string}>(tools:T[],contract:CodeContract){
 return Object.keys(contract.workers).length?tools:tools.filter(t=>!['delegate_task','review_task','code_inspect','code_integrate'].includes(t.name));
}
