import {authenticatedInferenceBodyBytes,readInferenceEnvelope} from '../../shared/inference-request-body.js';
import {fuelAccount} from '../../shared/fuel-account.js';
import type {CodexAccountView} from '../../shared/codex-account.js';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {timingSafeEqual} from 'node:crypto';
import {z} from 'zod';
import {BrainWebPasswords} from './web-passwords.js';
import {archiveBatch} from '../../shared/account-inbox.js';
import {BrainMessageStore} from './store.js';
import {brainDeliverySchema,brainMessageSchema,brainUuid} from '../../shared/brain-messages.js';
import {isPublicRequest} from '../public-access.js';
const empty=z.object({}).strict(),seq=z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export class BrainMessages {
 private passwordStores=new Map<string,BrainWebPasswords>();
 private stores=new Map<string,BrainMessageStore>();
 constructor(private options:{dataDir:string;ownerSessions?:{dispatch:(accountId:string,hostId:string,operation:string,input:unknown)=>Promise<unknown>};gptAccount?:()=>Promise<CodexAccountView>;inference?:{dispatch:(accountId:string,brainId:string,operation:string,input:unknown)=>Promise<unknown>;close:()=>unknown};experts?:{dispatch:(accountId:string,brainId:string,operation:string,input:unknown)=>Promise<unknown>;close:()=>unknown}}){}
 async dispatch(accountId:string,brainId:string,operation:string,input:unknown):Promise<unknown>{
  brainUuid.parse(accountId);brainUuid.parse(brainId);
  if(operation==='website-passwords'){
   const id=accountId+':'+brainId;
   let store=this.passwordStores.get(id);
   if(!store){store=new BrainWebPasswords(this.options.dataDir,accountId,brainId);this.passwordStores.set(id,store);}
   return store.dispatch(input);
  }
  if(operation==='owner-session'){if(!this.options.ownerSessions)throw Object.assign(Error('触角 Session 控制尚未接入。'),{status:503});return this.options.ownerSessions.dispatch(accountId,brainId,operation,input);}
  if(operation.startsWith('inference-')){if(!this.options.inference)throw Object.assign(Error('主机推理尚未接入。'),{status:503});return this.options.inference.dispatch(accountId,brainId,operation,input);}
  if(operation==='fuel-gpt-account'){empty.parse(input);if(!this.options.gptAccount)throw Object.assign(Error('主机尚未接入 GPT 用量读取。'),{status:503});return fuelAccount(await this.options.gptAccount());}
  if(operation.startsWith('expert-')){if(!this.options.experts)throw Object.assign(Error('主机尚未接入专家功能。'),{status:503});return this.options.experts.dispatch(accountId,brainId,operation,input);}
  const schemas={
   'inbox-store':archiveBatch,'inbox-history':z.object({threadId:brainUuid,joinedSeq:seq,before:seq.positive()}).strict(),
   key:empty,receive:brainDeliverySchema,import:z.object({messages:z.array(brainMessageSchema).max(100)}).strict(),verify:z.object({messages:z.array(brainMessageSchema).max(100)}).strict(),history:z.object({threadId:brainUuid,before:seq.positive().optional(),limit:z.number().int().min(1).max(100).optional(),joinedSeq:seq}).strict(),summaries:z.object({threads:z.array(z.object({threadId:brainUuid,joinedSeq:seq,readSeq:seq}).strict()).max(1000)}).strict(),read:z.object({threadId:brainUuid,seq}).strict()};
  if(!Object.hasOwn(schemas,operation))throw Object.assign(Error('主机操作不支持。'),{status:400});
  const value=schemas[operation as keyof typeof schemas].parse(input) as any;
  const id=accountId+':'+brainId;let store=this.stores.get(id);if(!store){store=new BrainMessageStore({...this.options,accountId,brainId});this.stores.set(id,store);}
  switch(operation){
   case 'inbox-store':return store.archive(value.items);
   case 'inbox-history':return store.archiveHistory(value.threadId,value.joinedSeq,value.before);
   case 'key':return store.key();case 'receive':return store.receive(value);case 'import':return store.importHistory(value.messages);case 'verify':return store.verify(value.messages);case 'history':return store.history(value.threadId,value);case 'summaries':return store.summaries(value.threads);case 'read':return store.read(value.threadId,value.seq);}
 }
 async close(){for(const store of this.passwordStores.values())store.close();this.passwordStores.clear();await this.options.inference?.close();await this.options.experts?.close();for(const store of this.stores.values())store.close();this.stores.clear();}
}
export async function handleBrainMessageRpc(req:IncomingMessage,res:ServerResponse,o:{service:BrainMessages;publicAccess?:{origin:string;basePath:string};connector:()=>{origin:string;secret:string;basePath?:string}|null}){
 if((req.url??'').split('?')[0]!=='/api/account-brain')return false;
 const reply=(status:number,value:unknown)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(value));};
 try{
  const c=o.connector(),a=o.publicAccess,authorization=Buffer.from(req.headers.authorization??''),expected=Buffer.from('Bearer '+(c?.secret??''));
  if(!isPublicRequest(req)||!a||!c||c.origin!==a.origin||(c.basePath??'')!==a.basePath||req.method!=='POST'||req.headers.host!==new URL(c.origin).host||req.headers.origin!==c.origin||authorization.length!==expected.length||!timingSafeEqual(authorization,expected)){reply(403,{error:'主机连接器未授权。'});return true;}
  const {value}=await readInferenceEnvelope(req,['inference-submit'],authenticatedInferenceBodyBytes);
  const data=z.object({accountId:brainUuid,brainId:brainUuid,operation:z.string(),input:z.unknown()}).strict().parse(value);
  if(c.basePath!=='/computers/'+data.brainId){reply(403,{error:'主机身份不匹配。'});return true;}
  reply(200,await o.service.dispatch(data.accountId,data.brainId,data.operation,data.input));
 }catch(e){const status=e instanceof z.ZodError||e instanceof SyntaxError?400:(e as {status?:number}).status??503;reply(status,{error:status===413?'推理请求体过大。':status===400?'主机请求格式不正确。':status===409?'主机数据或密钥不一致，请核对迁移状态。':'主机服务暂不可用。'});}return true;
}
