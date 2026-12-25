import {z} from 'zod';
import {websiteOrigin} from './web-passwords.js';
const uuid=z.string().uuid();
const website=z.string().max(2048).refine(value=>websiteOrigin(value)===value);
export const agentBrowserCommandSchema=z.discriminatedUnion('kind',[
 z.object({kind:z.literal('websiteLogin'),sessionId:uuid,origin:website}).strict(),
 z.object({kind:z.literal('read')}).strict(),z.object({kind:z.literal('navigate'),url:z.string().url().max(8192)}).strict(),
 z.object({kind:z.literal('click'),selector:z.string().min(1).max(1000)}).strict(),
 z.object({kind:z.literal('fill'),selector:z.string().min(1).max(1000),text:z.string().max(4096)}).strict(),
 z.object({kind:z.literal('key'),key:z.enum(['Enter','Tab','Escape','Backspace','ArrowDown','ArrowUp'])}).strict(),
]);
export type AgentBrowserCommand=z.infer<typeof agentBrowserCommandSchema>;
export interface HumanPageInfo {pageId:string;epoch:string;origin:string;pages:Array<{id:string;origin:string}>}
export interface SessionPage {id:string;sessionId:string;label:string;promptId?:string}
export type NativeJob={id:string;taskId:string}&(
 {kind:'open';url:string}|{kind:'command';command:AgentBrowserCommand}|{kind:'close'}
);
const info=z.object({pageId:uuid,epoch:uuid,origin:z.string().max(2048),pages:z.array(z.object({id:uuid,origin:z.string().max(2048)}).strict()).max(50)}).strict();
const verifyLogin=z.object({jobId:uuid,taskId:uuid,sessionId:uuid,pageId:uuid,origin:website}).strict();
export const nativeExchangeSchema=z.object({clientId:uuid,label:z.string().min(1).max(80),lostTasks:z.array(uuid).max(500).optional(),
 verifyLogin:verifyLogin.optional(),
 result:z.object({id:uuid,ok:z.boolean(),info:info.optional(),value:z.unknown().optional(),error:z.string().max(500).optional(),lost:z.boolean().optional()}).strict().optional()}).strict();
export type NativeExchange=z.infer<typeof nativeExchangeSchema>;
export interface HumanRuntime {
 readonly clientId:string;alive():boolean;info():HumanPageInfo;
 read():Promise<unknown>;act(command:Exclude<AgentBrowserCommand,{kind:'read'}>):Promise<void>;
 close():Promise<void>;
}
export type HumanRuntimeFactory=(input:{taskId:string;url:string;clientId?:string})=>Promise<HumanRuntime>;
