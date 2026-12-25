import {z} from 'zod';
const name=z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
export const executionPlanSchema=z.object({
 version:z.literal(1),title:z.string().trim().min(1).max(120),objective:z.string().trim().min(1).max(4000),
 target:z.discriminatedUnion('kind',[
  z.object({kind:z.literal('text'),expert:z.enum(['auto','deepseek','codex'])}).strict(),
  z.object({kind:z.literal('code'),profileId:name,profileDigest:z.string().regex(/^[a-f0-9]{64}$/)}).strict(),
 ]),
 steps:z.array(z.object({id:name,instruction:z.string().trim().min(1).max(700),dependsOn:z.array(name).max(8)}).strict()).min(1).max(8),
 acceptance:z.array(z.string().trim().min(1).max(300)).min(1).max(6),
}).strict().superRefine((p,ctx)=>{
 const seen=new Set<string>();for(const [index,s] of p.steps.entries()){if(seen.has(s.id))ctx.addIssue({code:'custom',path:['steps',index,'id'],message:'步骤编号必须唯一。'});if(new Set(s.dependsOn).size!==s.dependsOn.length||s.dependsOn.some(d=>!seen.has(d)))ctx.addIssue({code:'custom',path:['steps',index,'dependsOn'],message:'依赖不得重复，且只能指向前面的步骤。'});seen.add(s.id);}
 if(JSON.stringify(p).length>10000)ctx.addIssue({code:'custom',message:'计划过长。'});
});

export const minimumTextPlan={version:1,title:'比较方案',objective:'比较提供的两个方案',target:{kind:'text',expert:'auto'},steps:[{id:'compare',instruction:'根据提供的材料比较两个方案',dependsOn:[]}],acceptance:['说明结论和依据']};
export function planFieldPath(path:PropertyKey[]){return path.reduce<string>((text,part)=>typeof part==='number'?`${text}[${part}]`:`${text}${text?'.':''}${String(part)}`,'')||'plan';}
