import {z} from 'zod';
import {managementOffer,managedResult,signedModelCommand} from './model-management.js';
import {modelIdSchema,modelServiceInput} from './model-service.js';
import {fillOffer,openFormBytes,sealFormBytes,type FillOffer} from './website-fill.js';
import {passwordBinding,passwordBox,type PasswordBinding} from './web-passwords.js';

export const setupModel=z.enum(['deepseek-flash','deepseek-v4-pro']);
export type SetupModel=z.infer<typeof setupModel>;
const initialInput=fillOffer.extend({model:setupModel,box:passwordBox}).strict();
const modelEdit=modelServiceInput.pick({baseUrl:true,model:true}).extend({
  activeId:z.string().uuid(),generation:z.string().uuid(),offer:fillOffer,
}).strict();
export type ModelEdit=z.infer<typeof modelEdit>;
const sealedEdit=fillOffer.extend({intent:z.literal('edit'),box:passwordBox}).strict();
export type SealedModelEdit=z.infer<typeof sealedEdit>;
const ownerProof=z.object({
  publicKey:z.string().regex(/^[A-Za-z0-9+/]{122}==$/),
  signature:z.string().regex(/^[A-Za-z0-9+/]{86}==$/),
}).strict();
const signedEdit=sealedEdit.extend({owner:ownerProof});
export const modelSetupInput=z.union([initialInput,signedEdit,signedModelCommand]);
export type ModelSetupInput=z.infer<typeof modelSetupInput>;
export const modelSetupBody=z.object({binding:passwordBinding,sessionId:z.string().uuid(),input:modelSetupInput}).strict();
export const modelSetupOperation=z.object({action:z.literal('model-setup'),input:modelSetupInput.nullable()}).strict();
export const modelSetupState=z.discriminatedUnion('configured',[
  z.object({configured:z.literal(false),offer:fillOffer,activeId:z.string().uuid().optional()}).strict(),
  z.object({configured:z.literal(true),edit:modelEdit.optional(),management:managementOffer.optional(),managed:managedResult.optional()})
   .strict().refine(r=>[r.edit,r.management,r.managed].filter(Boolean).length<=1),
]);
const context=(binding:PasswordBinding,ticket:string,model:SetupModel)=>new TextEncoder().encode(
  JSON.stringify(['cloustra-model-setup-v1',binding.accountId,binding.brainId,ticket,model]));
export async function sealModelSetup(binding:PasswordBinding,offer:FillOffer,model:SetupModel,apiKey:string){
  const bytes=new TextEncoder().encode(apiKey.trim());
  if(!bytes.length||bytes.length>4096){bytes.fill(0);throw Error('Invalid API key length');}
  return {model,...await sealFormBytes(offer,bytes,context(binding,offer.ticket,model))};
}
export async function openModelSetup(privateKey:CryptoKey,binding:PasswordBinding,input:z.infer<typeof initialInput>){
  const bytes=await openFormBytes(privateKey,input,context(binding,input.ticket,input.model));
  try{
    if(!bytes.length||bytes.length>4096)throw Error('Invalid API key length');
    return new TextDecoder('utf-8',{fatal:true}).decode(bytes);
  }finally{bytes.fill(0);}
}

// The one-use ticket is issued to a single authenticated session. The signed
// edit covers the current destination as well as both ephemeral keys and the
// sealed replacement. There is no field for redirecting an existing key.
function editContext(binding:PasswordBinding,edit:ModelEdit){
  const {accountId,brainId}=passwordBinding.parse(binding);
  const {activeId,generation,baseUrl,model,offer}=modelEdit.parse(edit);
  return JSON.stringify(['cloustra-model-edit-v1',accountId,brainId,activeId,generation,baseUrl,model,offer.ticket,offer.publicKey]);
}
export function modelEditMessage(binding:PasswordBinding,edit:ModelEdit,sealed:SealedModelEdit){
  const {ticket,publicKey,box}=sealedEdit.parse(sealed);
  if(ticket!==edit.offer.ticket)throw Error('Invalid edit ticket');
  return JSON.stringify([editContext(binding,edit),publicKey,box.iv,box.data]);
}
const replacement=z.object({
  model:modelIdSchema,
  apiKey:z.string().min(1).max(4096).regex(/^[^\s\u0000-\u001f\u007f]+$/u).refine(value=>{
    const bytes=new TextEncoder().encode(value);
    bytes.fill(0);return bytes.length<=4096;
  }),
}).strict();
type OwnerSigner={signModelEdit:(edit:ModelEdit,sealed:SealedModelEdit)=>Promise<z.infer<typeof ownerProof>>};
export async function sealModelEdit(binding:PasswordBinding,edit:ModelEdit,model:string,apiKey:string,signer:OwnerSigner){
  const value=replacement.safeParse({model,apiKey:apiKey.trim()});
  if(!value.success)throw Error('Invalid model edit');
  const aad=new TextEncoder().encode(editContext(binding,edit));
  const bytes=new TextEncoder().encode(JSON.stringify(value.data));
  // The existing 6144-character form envelope includes a 16-byte GCM tag.
  if(bytes.length>4592){bytes.fill(0);throw Error('Invalid model edit length');}
  const sealed:SealedModelEdit={intent:'edit',...await sealFormBytes(edit.offer,bytes,aad)};
  return {...sealed,owner:ownerProof.parse(await signer.signModelEdit(edit,sealed))};
}
export async function openModelEdit(privateKey:CryptoKey,binding:PasswordBinding,edit:ModelEdit,input:SealedModelEdit){
  const bytes=await openFormBytes(privateKey,input,new TextEncoder().encode(editContext(binding,edit)));
  try{
    const result=replacement.safeParse(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)));
    if(!result.success)throw Error('Invalid model edit');
    return result.data;
  }finally{bytes.fill(0);}
}
