import { createHash } from 'node:crypto';
import { z } from 'zod';
export const gatewayFault=(code:string)=>Object.assign(new Error(code),{code});
export const gatewayHash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
export interface ProviderCapabilities {
 id:string;version:1;roles:('main'|'worker')[];text:true;
 structuredOutput:'native-json-schema'|'json-object-host-validation';
 cancellation:'owned-turn-interrupt'|'transport-abort-only';
 remoteHistory:'owned-native-thread'|'not-supported-by-connector';
 unknownRecovery:'native-history'|'local-receipt-only';
 remoteIdempotency:false;tools:'scoped-mcp'|'host-code-proposal'|'none';files:'controlled-code'|'none';
 requestIdentity:'native-turn'|'local-request';usage:'observed';
}
/** Registry entries describe implemented connector guarantees, not every feature a vendor sells. */
export class ProviderRegistry {
 private readonly cards=new Map<string,ProviderCapabilities>();
 register(card:ProviderCapabilities){if(this.cards.has(card.id))throw gatewayFault('GATEWAY_DUPLICATE_PROVIDER');this.cards.set(card.id,JSON.parse(JSON.stringify(card)));return this;}
 get(id:string):ProviderCapabilities {const card=this.cards.get(id);if(!card)throw gatewayFault('GATEWAY_UNKNOWN_PROVIDER');return JSON.parse(JSON.stringify(card));}
 list(){return [...this.cards.keys()].sort().map(id=>this.get(id));}
 digest(){return gatewayHash(this.list());}
}
export const providerRegistry=new ProviderRegistry()
 .register({id:'codex-owned',version:1,roles:['main','worker'],text:true,structuredOutput:'native-json-schema',cancellation:'owned-turn-interrupt',remoteHistory:'owned-native-thread',unknownRecovery:'native-history',remoteIdempotency:false,tools:'scoped-mcp',files:'controlled-code',requestIdentity:'native-turn',usage:'observed'})
 .register({id:'deepseek-chat',version:1,roles:['worker'],text:true,structuredOutput:'json-object-host-validation',cancellation:'transport-abort-only',remoteHistory:'not-supported-by-connector',unknownRecovery:'local-receipt-only',remoteIdempotency:false,tools:'none',files:'none',requestIdentity:'local-request',usage:'observed'});
const legacyRegistrySha256=providerRegistry.digest();
providerRegistry.register({id:'deepseek-code',version:1,roles:['worker'],text:true,structuredOutput:'json-object-host-validation',cancellation:'transport-abort-only',remoteHistory:'not-supported-by-connector',unknownRecovery:'local-receipt-only',remoteIdempotency:false,tools:'host-code-proposal',files:'controlled-code',requestIdentity:'local-request',usage:'observed'});
const schema=z.object({version:z.literal(1),mainProvider:z.literal('codex-owned'),workerProvider:z.literal('deepseek-chat'),workerModel:z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/),maxOutputTokens:z.number().int().min(128).max(8192),timeoutMs:z.number().int().min(1000).max(180000),registrySha256:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
const codeSchema=schema.extend({version:z.literal(2),workerProvider:z.literal('deepseek-code'),codeProtocol:z.literal('bounded-proposal-v1')}).strict();
export type GatewayContract=z.infer<typeof schema>|z.infer<typeof codeSchema>;
export function validateGatewayContract(value:unknown):GatewayContract {const c=z.discriminatedUnion('version',[schema,codeSchema]).parse(value);if(c.registrySha256!==(c.version===1?legacyRegistrySha256:providerRegistry.digest()))throw gatewayFault('GATEWAY_CAPABILITY_MISMATCH');return c;}
export function defaultGatewayContract(model='deepseek-flash'):GatewayContract {return {version:1,mainProvider:'codex-owned',workerProvider:'deepseek-chat',workerModel:model,maxOutputTokens:2048,timeoutMs:60000,registrySha256:legacyRegistrySha256};}
export function defaultCodeGatewayContract(model='deepseek-flash'):GatewayContract {return {...defaultGatewayContract(model),version:2,workerProvider:'deepseek-code',codeProtocol:'bounded-proposal-v1',maxOutputTokens:8192,timeoutMs:90000,registrySha256:providerRegistry.digest()};}
export function requireProviderCapability(id:string,capability:'main'|'worker'|'files'|'tools'){
 const card=providerRegistry.get(id);if(capability==='files'||capability==='tools'){if(card[capability]==='none')throw gatewayFault('GATEWAY_CAPABILITY_UNSUPPORTED');}else if(!card.roles.includes(capability))throw gatewayFault('GATEWAY_CAPABILITY_UNSUPPORTED');return card;
}
