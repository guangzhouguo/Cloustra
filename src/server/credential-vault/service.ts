import {delegatedOperation} from '../../shared/credential-control.js';
import {passwordBinding,type PasswordBinding} from '../../shared/web-passwords.js';
import {createHash,generateKeyPairSync,privateDecrypt,constants,randomUUID,type KeyObject} from 'node:crypto';import {join} from 'node:path';import {z} from 'zod';
import {credentialMetadata,credentialSummary,credentialRecord,type CredentialSummary,type CredentialNative,type CredentialCatalog,type CredentialUse} from '../../shared/credential-vault.js';
import type {HostScreenService} from '../host-screen/service.js';import type {HostScreenChallenge} from '../../shared/host-screen.js';import {CredentialUsage} from './usage.js';import {SessionToolError} from '../session-mcp/service.js';
import {CredentialControl,CredentialControlError,type DirectOperation} from './control.js';
import {sudoRunInput} from './tools.js';
import {MacRequests,type MacRequestHost} from './mac-request.js';
import {PersonalLinkError} from './personal-links.js';
import {LinuxSecretError} from './linux-secret.js';
import type {DeviceSsh} from './device-ssh.js';
const encrypted=z.object({challengeId:z.string().uuid(),ciphertext:z.string().regex(/^[A-Za-z0-9+/]{342}==$/)}).strict();
const idSchema=z.string().uuid();const failure=(message:string)=>new SessionToolError(message);
const digest=(binding:string)=>createHash('sha256').update(binding).digest('hex');
export class CredentialClaimRequired extends CredentialControlError {
 constructor(readonly keeperDigest:string){
  super('请先在主机上确认接管 SSH 与工具凭据。原有终端需要重新批准。');
 }
}
export class CredentialVaultService {
 private usage:CredentialUsage;private challenges=new Map<string,{owner:string;expiresAt:number;record:CredentialSummary;privateKey:KeyObject}>();
 private controlService?:CredentialControl;private mutations=new Set<string>();
 private authorityEpoch=0;
 private macRequests?:MacRequests;
 constructor(private options:{requireKeeper:()=>Promise<string>;native:CredentialNative;hostScreen:HostScreenService;dataDir:string;now?:()=>number;macRequestHost?:MacRequestHost;resolveProject?:(sessionId:string)=>string|null;deviceSsh?:DeviceSsh}){this.usage=new CredentialUsage(join(options.dataDir,'credential-usage.sqlite'));}
 get control(){if(!this.controlService){this.controlService=new CredentialControl({dataDir:this.options.dataDir,vault:this,native:this.options.native,now:this.options.now,isChanging:id=>this.mutations.has(id)});if(this.options.resolveProject){this.controlService.resolveProject=this.options.resolveProject;this.controlService.validateScope=(p,s)=>this.options.resolveProject!(s)===p;}}return this.controlService;}
 // A device can keep its terminal identity after losing the account's head
 // role. In-flight password challenges and approvals must not survive that loss.
 private invalidateKeeper(){
  this.authorityEpoch++;
  this.challenges.clear();
  this.controlService?.invalidateAuthority();
 }
 private async checkedBinding(matchesKeeper?:(binding:string)=>boolean){
  const epoch=this.authorityEpoch;
  let binding:string;
  try{
   binding=await this.options.requireKeeper();
   if(typeof binding!=='string'||!binding)throw Error();
  }catch(error){
   this.invalidateKeeper();
   if((error as {status?:number})?.status===403)throw new CredentialControlError('请连接本账号的主机管理 SSH 和工具密钥。非主机或离线设备不能直接使用以前保存的副本。');
   throw new CredentialControlError('暂时无法核对主机身份。请确认主机在线并重新连接，旧副本已停用。',503);
  }
  if(this.authorityEpoch!==epoch)throw new CredentialControlError('主机身份已变化，请重新连接后操作。');
  if(matchesKeeper&&!matchesKeeper(binding))throw new CredentialControlError('请使用主机所属账号登录后重试。');
  return binding;
 }
 async claim(local:boolean,input:unknown,assertAuthorized:()=>void){
  if(!local)throw new CredentialControlError('请直接在主机上确认接管。');
  const {keeperDigest}=z.object({keeperDigest:z.string().regex(/^[a-f0-9]{64}$/)}).strict().parse(input);
  const binding=await this.checkedBinding();
  assertAuthorized();
  if(digest(binding)!==keeperDigest)throw new CredentialControlError('主机身份已变化，请刷新后重新确认。',409);
  this.control.claimKeeper(keeperDigest);
  this.invalidateKeeper();
  return {claimed:true};
 }
 async verifyKeeper(matchesKeeper?:(binding:string)=>boolean){
  const binding=await this.checkedBinding(matchesKeeper);
  const current=this.control.keeperDigest;
  if(current===null)throw new CredentialClaimRequired(digest(binding));
  if(current!==digest(binding)){
   this.invalidateKeeper();
   throw new CredentialControlError('现有凭据归属已变化，请切换回原账号和主机。未读取或覆盖原凭据。');
  }
  return binding;
 }
 private async mutateRecord<T>(id:string,work:()=>Promise<T>):Promise<T>{if(this.mutations.has(id))throw failure('此凭据正在修改，请核对结果后再操作。');this.mutations.add(id);for(const [challengeId,c] of this.challenges)if(c.record.id===id)this.challenges.delete(challengeId);this.controlService?.invalidateCredential(id);try{return await work();}finally{this.mutations.delete(id);}}
 private now(){return this.options.now?.()??Date.now();}
 async list(matchesKeeper?:(binding:string)=>boolean,personalOnly=false):Promise<CredentialCatalog & {keeperVerified:true}>{
  const binding=await this.verifyKeeper(matchesKeeper);
  const storage=this.options.native.storage??'host-keychain',windows=storage==='windows-dpapi',linux=storage==='linux-secret-service';
  const [legacy,state]=personalOnly?[[],null] as const:await Promise.all([this.options.native.list(),linux?null:this.options.hostScreen.status()]);
  const personal=this.control.personal.list(binding);
  const records=[...personal,...legacy];
  await this.verifyKeeper(matchesKeeper);
  return {keeperVerified:true,personalIds:personal.map(r=>r.id),records:z.array(credentialSummary).max(140).parse(records).map(r=>({...r,delegationOnly:true as const})),hostUnlock:{id:'mac-login',name:linux?'Linux 主机':windows?'Windows 主机控制':'当前主机解锁',purpose:linux?'在 Linux 本机解锁屏幕':windows?'锁屏和状态查询，解锁在 Windows 本机完成':'一键唤醒并解锁当前主机',configured:!!state?.quickUnlockConfigured,accessible:!!state?.accessibility,action:'butler_host_unlock'},usage:this.usage.list(),storage,note:'凭据仅由当前账号的主机保管。受控操作按项目、会话和具体用途审批。模型只看到名称、用途和可用操作。安装包不携带凭据或使用记录。'};
 }
 async challenge(owner:string,input:unknown):Promise<HostScreenChallenge>{
  await this.verifyKeeper();
  const metadata=credentialMetadata.parse(input),now=this.now();for(const [id,c] of this.challenges)if(c.expiresAt<=now||c.owner===owner)this.challenges.delete(id);if(this.challenges.size>=32)throw failure('设置请求较多，请稍后重试。');
  if(metadata.id){const existing=(await this.options.native.list()).find(r=>r.id===metadata.id);if(!existing)throw failure('凭据已删除，请重新打开目录。');await this.verifyKeeper();}
  metadata.delegationOnly=true;
  const pair=generateKeyPairSync('rsa',{modulusLength:2048}),publicKey=pair.publicKey.export({type:'spki',format:'pem'}).toString();
  const id=randomUUID(),expiresAt=now+60000,record:CredentialSummary={...metadata,id:metadata.id??randomUUID(),updatedAt:new Date(now).toISOString()};this.challenges.set(id,{owner,expiresAt,record,privateKey:pair.privateKey});return {id,expiresAt,publicKey};
 }
 async save(owner:string,input:unknown){
  await this.verifyKeeper();
  const body=encrypted.parse(input),c=this.challenges.get(body.challengeId);if(!c||c.owner!==owner||c.expiresAt<=this.now())throw failure('凭据设置授权已过期或不属于此设备，请重新保存。');this.challenges.delete(body.challengeId);
  let bytes:Buffer|undefined;
  try{bytes=privateDecrypt({key:c.privateKey,padding:constants.RSA_PKCS1_OAEP_PADDING,oaepHash:'sha256'},Buffer.from(body.ciphertext,'base64'));const record=credentialRecord.parse({...c.record,password:new TextDecoder('utf-8',{fatal:true}).decode(bytes)});await this.mutateRecord(record.id,()=>this.options.native.put(record));return {saved:true,id:c.record.id};}
  catch(error){if(error instanceof LinuxSecretError)throw error;throw failure('凭据未保存，请核对输入和本机系统凭据库访问。');}finally{bytes?.fill(0);}
 }
 async remove(input:unknown){await this.verifyKeeper();const id=idSchema.parse(input);await this.mutateRecord(id,()=>this.options.native.remove(id));return {removed:true};}
 async setEnabled(input:unknown){await this.verifyKeeper();const value=z.object({id:idSchema,agentEnabled:z.boolean()}).strict().parse(input);await this.mutateRecord(value.id,()=>this.options.native.setEnabled(value.id,value.agentEnabled));return {updated:true};}
 private audit(id:string,operation:CredentialUse['operation'],ok:boolean){try{this.usage.record(id,operation,ok?'success':'failed');return true;}catch{return false;}}
 // An existing personal vault signing identity is authoritative. A model
 // edit cannot enroll, replace or authorize an Agent signing identity.
 matchesModelSigner(owner:PasswordBinding,publicKey:string){
  const signer=this.control.access.ownerSigner;
  return signer===undefined||signer===publicKey&&this.control.keeperDigest===digest(JSON.stringify([owner.accountId,owner.brainId]));
 }
 async agentAccess(owner:PasswordBinding,sessionId:string,input:unknown,assertAuthorized:()=>void){
  const parsed=passwordBinding.parse(owner);
  const binding=JSON.stringify([parsed.accountId,parsed.brainId]);
  const session=idSchema.parse(sessionId);
  await this.verifyKeeper(value=>value===binding);
  const hostSupported=(this.options.native.storage??'host-keychain')==='host-keychain';
  // Connected consoles use the authenticated brain transport. Never
  // substitute the viewing computer's catalog, audit log or Mac status.
  const read=z.object({action:z.enum(['usage','host-details'])}).strict().safeParse(input);
  if(read.success){
   assertAuthorized();
   if(read.data.action==='usage')return {usage:this.usage.list()};
   if(!hostSupported)throw new CredentialControlError('主机不支持 Mac 解锁。',409);
   const state=await this.options.hostScreen.status();
   await this.verifyKeeper(value=>value===binding);
   assertAuthorized();
   return {configured:state.quickUnlockConfigured===true,user:state.user??null};
  }
  // Recheck the host configuration before approving any enable request.
  if(z.object({action:z.literal('challenge'),change:z.object({kind:z.literal('host'),enabled:z.literal(true)})}).safeParse(input).success){
   assertAuthorized();
   if(!hostSupported||!(await this.options.hostScreen.status()).quickUnlockConfigured)
    throw new CredentialControlError('请先在主机上设置一键解锁。',409);
   await this.verifyKeeper(value=>value===binding);
  }
  assertAuthorized();
  return this.control.access.manage(parsed,session,input,this.control.paused,hostSupported,assertAuthorized);
 }
 async hostUnlockCheck(){
  await this.verifyKeeper();
  const epoch=this.authorityEpoch,generation=this.control.access.generation;
  const check=()=>{
   if(epoch!==this.authorityEpoch||this.control.paused||this.control.access.generation!==generation||!this.control.access.hostEnabled)
    throw new CredentialControlError('请由本人在个人密码串中开启「允许 Agent 解锁本机」。');
  };
  check();return check;
 }
 async runPersonal(id:string,operation:DirectOperation,scope?:{projectId:string;sessionId:string}){
  const action=operation.kind==='ssh'?'ssh-run':operation.kind==='sudo'?'sudo-run':'api-read';
  try{
   const result=await this.control.directRun(id,operation,scope);
   return {...result,auditRecorded:this.audit(id,action,result.ok)};
  }catch(error){this.audit(id,action,false);throw error;}
 }
 macRequestLive(input:unknown){return this.macRequests?.live(input)===true;}
 async manageDeviceSsh(input:unknown,authorize:()=>void){
   const device=this.options.deviceSsh;
   if(!device?.applies)throw failure('请在同账号已登记的非主脑桌面上操作。');
   return device.manage(input,authorize,owner=>this.usage.list('device-ssh:'+digest(owner)));
 }
 async call(name:string,args:unknown):Promise<unknown>{
  try{
   if(this.control.paused)throw failure('主机已暂停凭据代用，请由本人在「更多设置」的使用记录中核对。');
   const device=this.options.deviceSsh;
   if((name==='butler_credentials_list'||name==='butler_ssh_run')&&device?.applies)
    return await device.call(name,args,()=>!this.control.paused,(owner,id,ok)=>{
      try{this.usage.record(id,'ssh-run',ok?'success':'failed','device-ssh:'+digest(owner));return true;}
      catch{return false;}
    });
   if(name==='butler_mac_request'||name==='butler_mac_status'){
    this.macRequests??=new MacRequests({callHost:this.options.macRequestHost,
     project:id=>this.options.resolveProject?.(id)??null,paused:()=>this.control.paused});
    return await this.macRequests.call(name,args);
   }
   if(name==='butler_credentials_list'){
    z.object({}).strict().parse(args);
    const binding=await this.verifyKeeper();
    await this.control.access.restore(binding);
    const grants=this.control.access.list(binding);
    if(this.control.paused)throw failure('主机已暂停凭据代用。');
    if(this.control.access.adopted)return {
     records:grants.map(({record:r,expiresAt})=>({id:r.id,name:r.name,purpose:r.purpose,agentEnabled:true,expiresAt,
      action:r.kind==='ssh'?'butler_ssh_run':r.kind==='sudo'?'butler_sudo_run':'butler_credential_request',
      operation:r.kind==='api'?{kind:'api',operation:r.provider==='github'?'github-issues':'deepseek-models'}:{kind:r.kind}})),
     ...(this.control.access.hostEnabled?{hostUnlock:{id:'mac-login',action:'butler_host_unlock',agentEnabled:true}}:{}),
     storage:'personal-keyring',note:'只可用于主人明确委托的任务。代用关闭后不能继续使用。'
    };
    const personalOnly=this.control.personal.adopted;const catalog=await this.list(undefined,personalOnly);
    if(this.control.access.adopted||personalOnly!==this.control.personal.adopted)throw failure('凭据目录已切换，请重新核对个人授权。');
    return {records:catalog.records.map(r=>({id:r.id,name:r.name,purpose:r.purpose,agentEnabled:r.agentEnabled,action:'butler_credential_request',operation:r.kind==='api'?{kind:'api',operation:r.provider==='github'?'github-issues':'deepseek-models'}:{kind:'ssh'}})),...(personalOnly||catalog.storage==='linux-secret-service'?{}:{hostUnlock:{...catalog.hostUnlock,agentEnabled:this.control.access.hostEnabled}}),storage:personalOnly?'personal-keyring':catalog.storage,note:personalOnly?'仅显示本人已授权的个人密码串记录，每次操作须本人审批。':catalog.note};
   }
   if(name==='butler_credential_request'||name==='butler_credential_execute')return await this.control.agentCall(name==='butler_credential_request'?'request':'execute',args);
   if(name==='butler_sudo_run'){
    if(this.options.native.storage!=='linux-secret-service')throw failure('请直接在 Linux 主机上使用 sudo。');
    const {id,...request}=sudoRunInput.parse(args);
    return await this.runPersonal(id,{kind:'sudo',request});
   }
   if(name==='butler_host_unlock'){
    if(this.options.native.storage==='linux-secret-service')throw failure('请在 Linux 主机上直接解锁屏幕。');
    z.object({}).strict().parse(args);
    const check=await this.hostUnlockCheck();
    try{const state=await this.options.hostScreen.quickUnlock(check);check();return {...state,auditRecorded:this.audit('mac-login','host-unlock',true)};}catch{this.audit('mac-login','host-unlock',false);throw failure('主机解锁未确认，请读取主机状态；不会自动重试密码。');}
   }
   if(name!=='butler_ssh_run')throw failure('凭据工具不存在；不提供读取密码原文的工具。');
   // Legacy flags never count as explicit, record-specific consent.
   const binding=await this.verifyKeeper();
   const {credentialId,command}=z.object({credentialId:idSchema,command:z.string().min(1).max(8192)}).strict().parse(args);
   await this.control.access.restore(binding);
   if(!this.control.access.list(binding).some(g=>g.record.id===credentialId&&g.record.kind==='ssh'))
    throw failure('SSH 需要主机审批。请由本人在个人密码串中点击「给 Agent 使用」。');
   return await this.runPersonal(credentialId,delegatedOperation.parse({kind:'ssh',command}));
  }catch(error){if(error instanceof SessionToolError)throw error;if(error instanceof CredentialControlError||error instanceof PersonalLinkError)throw failure(error.message);if(error instanceof z.ZodError)throw failure('凭据操作参数无效。');throw failure('主机凭据操作未完成，请在本机核对系统凭据库和已保存的目标。');}
 }
 close(){this.options.deviceSsh?.clear();this.invalidateKeeper();this.controlService?.close();this.usage.close();}
}
