import {z} from 'zod';
import {connectionLabel,modelAssignment,modelConnectionChange,modelConnectionProbe,modelReminder,modelServiceInput} from './model-service.js';
import {fillOffer,openFormBytes,sealFormBytes} from './website-fill.js';
import {passwordBinding,modelCommandBox,type PasswordBinding} from './web-passwords.js';

export const managementOffer=z.object({generation:z.string().uuid(),offer:fillOffer}).strict();
export type ModelManagement=z.infer<typeof managementOffer>;
const command=z.discriminatedUnion('kind',[
 z.object({kind:z.literal('catalog')}).strict(),
 z.object({kind:z.literal('targets')}).strict(),
 z.object({kind:z.literal('test'),probe:modelConnectionProbe}).strict(),
 z.object({kind:z.literal('change'),change:modelConnectionChange}).strict(),
]);
export type ModelCommand=z.infer<typeof command>;
const account=modelServiceInput.pick({baseUrl:true,model:true}).extend({
 id:z.string().uuid(),name:connectionLabel,configured:z.boolean(),disabled:z.boolean().optional(),
 turns:z.number().int().nonnegative(),monthlyReminder:modelReminder,lastUsedAt:z.number().nullable(),
}).strict();
const catalog=z.object({
 custody:z.literal('brain'),keeperDigest:z.string().regex(/^[a-f0-9]{64}$/),legacyPending:z.boolean().optional(),
 generation:z.string().uuid(),activeId:z.string().uuid(),connections:z.array(account).min(1).max(40),
 assignments:z.array(modelAssignment).max(1000),storage:z.enum(['external','legacy-file','keychain','secret-service','dpapi']),
}).strict().refine(c=>c.connections.some(row=>row.id===c.activeId));
const target=z.object({id:z.string().min(1).max(200),name:z.string()}).strict();
const targets=z.object({projects:z.array(target),sessions:z.array(target.extend({projectId:z.string()}))}).strict();
export const managedResult=z.discriminatedUnion('kind',[
 z.object({kind:z.literal('catalog'),catalog,changed:z.literal(true).optional()}).strict(),
 z.object({kind:z.literal('targets'),targets}).strict(),
 z.object({kind:z.literal('test'),result:z.object({ok:z.boolean(),message:z.string().max(512)}).strict()}).strict(),
]);
const sealedCommand=fillOffer.extend({intent:z.literal('manage'),box:modelCommandBox}).strict();
export type SealedModelCommand=z.infer<typeof sealedCommand>;
const proof=z.object({publicKey:z.string().regex(/^[A-Za-z0-9+/]{122}==$/),signature:z.string().regex(/^[A-Za-z0-9+/]{86}==$/)}).strict();
export const signedModelCommand=sealedCommand.extend({owner:proof});
type Signer={signModelCommand:(management:ModelManagement,sealed:SealedModelCommand)=>Promise<z.infer<typeof proof>>};

// Bind the whole command and the one-use host ticket to the unlocked
// account. Setup and single-key edit signatures cannot authorize this path.
function context(binding:PasswordBinding,management:ModelManagement){
 const {accountId,brainId}=passwordBinding.parse(binding);
 const {generation,offer}=managementOffer.parse(management);
 return JSON.stringify(['cloustra-model-management-v1',accountId,brainId,generation,offer.ticket,offer.publicKey]);
}
export function modelCommandMessage(binding:PasswordBinding,management:ModelManagement,sealed:SealedModelCommand){
 const {ticket,publicKey,box}=sealedCommand.parse(sealed);
 if(ticket!==management.offer.ticket)throw Error('Invalid management ticket');
 return JSON.stringify([context(binding,management),publicKey,box.iv,box.data]);
}
function validate(management:ModelManagement,input:unknown){
 const parsed=command.safeParse(input);
 if(!parsed.success)throw Error('MODEL_MANAGE_INVALID');
 const value=parsed.data;
 if(value.kind==='change'&&value.change.generation!==management.generation||
    value.kind==='test'&&value.probe.generation!==management.generation)throw Error('MODEL_CHANGED');
 return value;
}
export async function sealModelCommand(binding:PasswordBinding,management:ModelManagement,input:ModelCommand,signer:Signer){
 const value=validate(management,input);
 const aad=new TextEncoder().encode(context(binding,management));
 const bytes=new TextEncoder().encode(JSON.stringify(value));
 if(bytes.length>12272){bytes.fill(0);throw Error('MODEL_MANAGE_INVALID');}
 const sealed:SealedModelCommand={intent:'manage',...await sealFormBytes(management.offer,bytes,aad)};
 return {...sealed,owner:proof.parse(await signer.signModelCommand(management,sealed))};
}
export async function openModelCommand(privateKey:CryptoKey,binding:PasswordBinding,management:ModelManagement,sealed:SealedModelCommand){
 if(sealed.ticket!==management.offer.ticket)throw Error('Invalid management ticket');
 const bytes=await openFormBytes(privateKey,sealed,new TextEncoder().encode(context(binding,management)),'model-command');
 try{return validate(management,JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)));}
 finally{bytes.fill(0);}
}
