import {z} from 'zod';
const common={id:z.string().uuid().optional(),name:z.string().trim().min(1).max(100),purpose:z.string().trim().max(200),agentEnabled:z.boolean(),delegationOnly:z.literal(true).optional(),projectIds:z.array(z.string().uuid()).max(32).optional()};
export const sshCredentialMetadata=z.object({...common,kind:z.literal('ssh'),host:z.string().min(1).max(253).regex(/^[A-Za-z0-9][A-Za-z0-9.:-]*$/),port:z.number().int().min(1).max(65535).default(22),account:z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/)}).strict();
// First-party read connectors only. Arbitrary URLs, redirects, headers and request
// bodies are deliberately absent from the credential-bearing transport.
export const apiCredentialMetadata=z.object({...common,kind:z.literal('api'),provider:z.enum(['github','deepseek']),resource:z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/).max(200).optional()}).strict().superRefine((v,c)=>{if(v.provider==='github'&&(!v.resource||v.resource.split('/').some(part=>part==='.'||part==='..')))c.addIssue({code:'custom',message:'GitHub requires a repository',path:['resource']});});
export const credentialMetadata=z.discriminatedUnion('kind',[sshCredentialMetadata,apiCredentialMetadata]);
const stored={id:z.string().uuid(),updatedAt:z.string().datetime()};
export const credentialSummary=z.discriminatedUnion('kind',[sshCredentialMetadata.extend(stored),apiCredentialMetadata.safeExtend(stored)]);
const secret={password:z.string().min(1).max(128).refine(s=>new TextEncoder().encode(s).length<=128&&!/[\u0000-\u001f\u007f]/u.test(s))};
export const credentialRecord=z.discriminatedUnion('kind',[sshCredentialMetadata.extend({...stored,...secret}),apiCredentialMetadata.safeExtend({...stored,...secret})]);
export type CredentialMetadata=z.input<typeof credentialMetadata>;
export type CredentialSummary=z.infer<typeof credentialSummary>;
export type CredentialRecord=z.infer<typeof credentialRecord>;
export type CredentialStorage='host-keychain'|'windows-dpapi'|'linux-secret-service';
export interface CredentialNative {storage?:CredentialStorage;list():Promise<CredentialSummary[]>;put(record:CredentialRecord):Promise<void>;remove(id:string):Promise<void>;setEnabled(id:string,enabled:boolean):Promise<void>;ssh(id:string,command:string):Promise<SshResult>;api?(id:string,operation:'github-issues'|'deepseek-models'):Promise<{ok:boolean;status:number;body:string}>}
export interface CredentialUse {id:string;at:string;credentialId:string;operation:'host-unlock'|'ssh-run'|'api-read'|'sudo-run';outcome:'success'|'failed';channel:'local-agent'}
export interface SshResult {ok:boolean;exitCode:number|null;stdout:string;stderr:string;truncated:boolean;uncertain:boolean}
export interface CredentialCatalog {personalIds?:string[];keeperVerified?:true;records:CredentialSummary[];hostUnlock:{id:'mac-login';name:string;purpose:string;configured:boolean;accessible:boolean;action:'butler_host_unlock'};usage:CredentialUse[];storage:CredentialStorage;note:string}
