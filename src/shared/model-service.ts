import {z} from 'zod';
import type {ButlerSettings} from './types.js';

export const DEFAULT_MODEL_BASE_URL='https://api.deepseek.com/anthropic';
export const modelIdSchema=z.string().trim().min(1).max(200).regex(/^[^\s\u0000-\u001f\u007f]+$/u);
export function validModelBaseUrl(value:string):boolean {
 if(/[\s\u0000-\u001f\u007f]/u.test(value))return false;
 try {const url=new URL(value);return !url.username&&!url.password&&!url.search&&!url.hash&&(url.protocol==='https:'||url.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(url.hostname));}catch{return false;}
}
export const modelServiceInput=z.object({baseUrl:z.string().trim().max(2048).refine(validModelBaseUrl),model:modelIdSchema,apiKey:z.string().max(8192).optional()}).strict();
export type ModelServiceInput=z.infer<typeof modelServiceInput>;
/** In-process only; never serialize this object to a client or task store. */
export interface ModelConnection {readonly baseUrl:string;readonly model:string;readonly apiKey:string;readonly revision:string;readonly protocol?:'responses';readonly accountRelay?:true;readonly officialDeepSeek?:true}
export interface ModelChoice {id:string;label:string}
export interface ModelServiceCapability {version:1;canConfigure:boolean;models:ModelChoice[];credentialSource?:'application'|'legacy'|'unavailable';configurationError?:boolean;connectionManager?:true;custody?:'brain'|'required'|'managed'|'account'}
export const legacyModelChoices:ModelChoice[]=[{id:'deepseek-v4-flash',label:'DeepSeek V4 Flash'},{id:'deepseek-v4-pro',label:'DeepSeek V4 Pro'}];
export function modelChoices(settings:Pick<ButlerSettings,'model'> & {modelService?:ModelServiceCapability}):ModelChoice[]{return settings.modelService?.models??legacyModelChoices;}
export function officialModelBase(baseUrl:string){return baseUrl.replace(/\/+$/u,'')===DEFAULT_MODEL_BASE_URL;}
export function wireModel(model:string,baseUrl:string):string{return officialModelBase(baseUrl)&&model==='deepseek-v4-flash'?'deepseek-flash':model;}

export interface ModelAccount {
 id:string;
 name:string;
 model:string;
 baseUrl:string;
 configured:boolean;
 disabled?:boolean;
 /** Local task admissions, not billed requests, tokens, or balance. */
 turns:number;
 monthlyReminder?:number;
 lastUsedAt:number|null;
}
export interface ModelAssignment {
 scope:'project'|'session';
 targetId:string;
 connectionId:string;
 model?:string;
}
export const brainModelNotice='请在「设置 → 云舱模型」中解锁个人密码串并配置 API 密钥。同一账号无需重复填写。';
export interface ModelCatalog {
 custody:'brain';
 keeperDigest:string;
 legacyPending?:boolean;
 generation:string;
 activeId:string;
 connections:ModelAccount[];
 assignments:ModelAssignment[];
 storage:'external'|'legacy-file'|'keychain'|'secret-service'|'dpapi';
}
export interface ModelTargets {
 projects:{id:string;name:string}[];
 sessions:{id:string;projectId:string;name:string}[];
}
export const modelAssignment=z.object({
 scope:z.enum(['project','session']),
 targetId:z.string().min(1).max(200),
 model:modelIdSchema.optional(),
 connectionId:z.string().uuid(),
}).strict();
export const modelReminder=z.number().int().positive().max(1000000).optional();
export const connectionLabel=z.string().trim().min(1).max(80).regex(/^[^\u0000-\u001f\u007f]+$/u);
const generation=z.string().uuid();
const connectionId=z.string().uuid();
export const modelConnectionChange=z.discriminatedUnion('action',[
 modelServiceInput.extend({generation,action:z.literal('save'),connectionId:connectionId.nullable(),name:connectionLabel,monthlyReminder:modelReminder}),
 z.object({generation,action:z.literal('activate'),connectionId}).strict(),
 z.object({generation,action:z.literal('availability'),connectionId,disabled:z.boolean()}).strict(),
 z.object({generation,action:z.literal('remove'),connectionId}).strict(),
 modelAssignment.extend({generation,action:z.literal('assign'),connectionId:connectionId.nullable()}),
]);
export type ModelConnectionChange=z.infer<typeof modelConnectionChange>;
export const modelConnectionProbe=modelServiceInput.extend({generation,connectionId:connectionId.nullable()});
export const cleanModelBase=(value:string)=>value.trim().replace(/\/+$/u,'');
