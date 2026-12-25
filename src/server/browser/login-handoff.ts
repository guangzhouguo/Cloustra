import {randomUUID} from 'node:crypto';
import {mkdir,readFile,writeFile,rename} from 'node:fs/promises';
import {join} from 'node:path';
import {z} from 'zod';
const record=z.object({id:z.string().uuid(),provider:z.literal('github'),sessionId:z.string().uuid().optional(),state:z.enum(['opening','waiting','claimed','verifying','done','cancelled','lost']),epoch:z.string().uuid().optional(),pageId:z.string().min(1).max(200).optional(),owner:z.string().optional(),clientId:z.string().uuid().optional(),lease:z.string().uuid().optional(),expires:z.number().optional(),error:z.string().optional()}).strict();
type RecordEntry=z.infer<typeof record>;
type Scope={id:string;clientId:string;lease:string};
const fail=(message:string):never=>{throw Object.assign(Error(message),{status:409});};
export class LoginHandoffService {
 private entries=new Map<string,RecordEntry>();private tail:Promise<unknown>=Promise.resolve();
 constructor(private options:{directory:string;callHost:(command:Record<string,unknown>)=>Promise<unknown>}){}
 async init(){await mkdir(this.options.directory,{recursive:true,mode:0o700});try{const values=z.array(record).max(500).parse(JSON.parse(await readFile(join(this.options.directory,'requests.json'),'utf8')));for(const value of values){if(value.state==='verifying')value.state='claimed';this.entries.set(value.id,value);}}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw Error('登录交接记录不可读，请检查主机存储。');}}
 private run<T>(work:()=>Promise<T>):Promise<T>{const next=this.tail.catch(()=>{}).then(work);this.tail=next;return next;}
 private async save(){const file=join(this.options.directory,'requests.json');await writeFile(file+'.tmp',JSON.stringify([...this.entries.values()]),{mode:0o600});await rename(file+'.tmp',file);}
 private get(id:string){const value=this.entries.get(id);if(!value)fail('登录请求不存在');return value!;}
 private view(value:RecordEntry,owner?:string){return {id:value.id,provider:value.provider,profile:'daily' as const,state:value.state,sessionId:value.sessionId,pageId:value.pageId,error:value.error??'',mine:!!owner&&value.owner===owner,url:'https://github.com/login'};}
 status(id:string){return this.run(async()=>{const value=this.get(id);if(['waiting','claimed'].includes(value.state))try{await this.check(value);}catch(error){if(value.state!=='lost')return {...this.view(value),error:'主机连接暂不可用，尚未确认登录完成。'};}return this.view(value);});}
 observeCatalogue(epoch:string,pageIds:Set<string>){return this.run(async()=>{let changed=false;for(const value of this.entries.values())if(['waiting','claimed'].includes(value.state)&&(value.epoch!==epoch||!pageIds.has(value.pageId!))){value.state='lost';value.error='主机原登录页已结束，请重新发起登录请求。';changed=true;}if(changed)await this.save();});}
 list(owner:string){return [...this.entries.values()].filter(value=>!['done','cancelled'].includes(value.state)).map(value=>this.view(value,owner));}
 private async check(value:RecordEntry){if(!value.epoch||!value.pageId)fail('主机登录页尚未就绪，请稍后重试。');const result=z.object({available:z.boolean()}).strict().parse(await this.options.callHost({kind:'login-check',requestId:value.id,epoch:value.epoch,pageId:value.pageId}));if(result.available===false){value.state='lost';value.error='主机原登录页已结束，请重新发起登录请求。';await this.save();fail(value.error);}}
 request(input:{requestId:string;provider:'github';sessionId?:string}){return this.run(async()=>{
  let value=this.entries.get(input.requestId);if(value&&(value.provider!==input.provider||value.sessionId!==input.sessionId))fail('请求编号已用于另一项登录');
  if(value&&value.state!=='opening')return this.view(value);
  const host=z.object({epoch:z.string().uuid()}).parse(await this.options.callHost({kind:'pages'}));
  if(value?.epoch&&value.epoch!==host.epoch){value.state='lost';value.error='原主机浏览器已重新启动，请重新发起登录请求。';await this.save();return this.view(value);}
  if(!value){if([...this.entries.values()].some(item=>!['done','cancelled','lost'].includes(item.state)))fail('主机已有待完成的 GitHub 登录，请先处理后台网页中的请求。');if(this.entries.size>=500)fail('登录交接记录已满，请联系维护者。');value={id:input.requestId,provider:'github',sessionId:input.sessionId,state:'opening',epoch:host.epoch};this.entries.set(value.id,value);await this.save();}
  const result=z.object({epoch:z.string().uuid(),pageId:z.string().min(1).max(200),available:z.boolean().optional()}).strict().parse(await this.options.callHost({kind:'login-open',requestId:value.id,epoch:value.epoch}));if(result.epoch!==value.epoch)fail('主机浏览器已变化');Object.assign(value,{epoch:result.epoch,pageId:result.pageId,state:result.available===false?'lost':'waiting',error:result.available===false?'主机原登录页已关闭，请重新发起请求。':''});await this.save();return this.view(value);
 });}
 claim(owner:string,input:{id:string;clientId:string},guard=()=>{}){return this.run(async()=>{
  guard();const value=this.get(input.id);if(!['waiting','claimed'].includes(value.state))fail('此登录请求不可接管');
  if(value.state==='claimed'&&(value.owner!==owner||value.clientId!==input.clientId)&&(value.expires??0)>Date.now())fail('另一设备正在处理此登录，请等待交还。');
  await this.check(value);guard();const same=value.owner===owner&&value.clientId===input.clientId;
  Object.assign(value,{state:'claimed',owner,clientId:input.clientId,lease:same&&value.lease?value.lease:randomUUID(),expires:Date.now()+30*60*1000,error:''});await this.save();return {...this.view(value,owner),lease:value.lease!};
 });}
 private owned(owner:string,input:Scope){const value=this.get(input.id);if(value.owner!==owner||value.clientId!==input.clientId||value.lease!==input.lease)fail('登录交接权限已变化，请重新接管。');if(value.state!=='done'&&(value.expires??0)<Date.now())fail('登录交接已超时，请重新接管。');return value;}
 complete(owner:string,input:Scope,guard=()=>{}){return this.run(async()=>{
  guard();const value=this.owned(owner,input);if(value.state==='done')return this.view(value,owner);if(value.state!=='claimed')fail('登录请求不可完成');await this.check(value);guard();value.state='verifying';await this.save();
  try{const result=z.object({authenticated:z.boolean()}).strict().parse(await this.options.callHost({kind:'login-verify',requestId:value.id,epoch:value.epoch,pageId:value.pageId}));guard();await this.check(value);guard();
   if(result.authenticated){await this.options.callHost({kind:'login-release',requestId:value.id,epoch:value.epoch,pageId:value.pageId});guard();value.state='done';value.error='';}
   else{value.state='claimed';value.error='主机尚未确认 GitHub 登录，请完成登录后再试。';}
  }catch(error){if(this.get(value.id).state!=='lost'){value.state='claimed';value.error='主机核对未完成，请恢复连接后重试。';}await this.save();throw error;}
  await this.save();return this.view(value,owner);
 });}
 detach(owner:string,input:Scope,guard=()=>{}){return this.run(async()=>{guard();const value=this.owned(owner,input);if(value.state!=='claimed')fail('登录请求不可交回');value.state='waiting';delete value.owner;delete value.clientId;delete value.lease;delete value.expires;await this.save();return this.view(value);});}
 cancel(owner:string,input:Scope,guard=()=>{}){return this.run(async()=>{guard();const value=this.owned(owner,input);if(value.state==='cancelled')return this.view(value);if(value.state!=='claimed')fail('登录请求不可取消');await this.options.callHost({kind:'login-release',requestId:value.id,epoch:value.epoch,pageId:value.pageId});guard();value.state='cancelled';await this.save();return this.view(value);});}
}
