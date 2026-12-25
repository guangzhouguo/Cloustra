import {createHash,createPublicKey,generateKeyPairSync,randomUUID,sign,verify} from 'node:crypto';
import {chmodSync,lstatSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {privatePath,secureDirectory} from '../../shared/private-files.mjs';
import {z} from 'zod';
import {challengeMessage,controlAction,delegationRequest,type ControlAction,type ControlCatalog,type ControlChallenge,type ControlDevice,type ControlProof,type ControlRequest} from '../../shared/credential-control.js';
import {credentialMetadata,type CredentialNative} from '../../shared/credential-vault.js';
import {PersonalGrants,PersonalLinks,linkBody,personalEnvelope,PersonalLinkError} from './personal-links.js';
import {KeyringAccess} from './keyring-access.js';
import {getLinuxSudoUsername,type LinuxSudoRequest} from './linux-sudo.js';
import {executePersonal} from './personal-executor.js';
import type {CredentialVaultService} from './service.js';
export class CredentialControlError extends Error {constructor(message:string,readonly status=403){super(message);}}
const fail=(message='凭据终端未授权或请求已失效。',status=403):never=>{throw new CredentialControlError(message,status);};
const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
const uuid=z.string().uuid();
const deviceSchema=z.object({id:uuid,name:z.string().trim().min(1).max(80),role:z.enum(['manager','executor']).default('manager'),publicKey:z.string().min(100).max(1024),fingerprint:z.string(),principal:z.string(),status:z.enum(['pending','trusted','revoked']),createdAt:z.string()}).strict();
type Device=z.infer<typeof deviceSchema>;
type Request=ControlRequest&{operationHash:string;approverId?:string};
// Local MCP only. The paired terminal request protocol stays SSH/API-only.
export type DirectOperation=Request['operation']|{kind:'sudo';request:LinuxSudoRequest};
const proofSchema=z.object({challenge:z.object({nonce:uuid,deviceId:uuid,action:controlAction,digest:z.string().regex(/^[a-f0-9]{64}$/),expiresAt:z.number(),hostId:uuid,signature:z.string().max(200)}).strict(),signature:z.string().max(200)}).strict();
const publicDevice=({id,name,role,fingerprint,status,createdAt}:Device):ControlDevice=>({id,name,role,fingerprint,status,createdAt});
export class CredentialControl {
 readonly personal:PersonalLinks;
 readonly access:KeyringAccess;
 private tickets=new Map<string,{expiresAt:number;request:z.output<typeof delegationRequest>}>();
 private grants=new PersonalGrants();
 private db:DatabaseSync;private identity:{id:string;publicKey:string;privateKey:string};
 private nonces=new Map<string,{challenge:ControlChallenge;principal:string}>();
 validateScope:(projectId:string,sessionId:string)=>boolean=()=>false;
 resolveProject:(sessionId:string)=>string|null=()=>null;
 invalidateCredential(id:string){for(const r of this.requests.values())if(r.credentialId===id){r.status='revoked';this.grants.drop(r.id);}}
 private requests=new Map<string,Request>();private busy=new Set<string>();private lastUse=new Map<string,number>();
 constructor(private options:{dataDir:string;vault:CredentialVaultService;native:CredentialNative;now?:()=>number;isChanging?:(id:string)=>boolean}){
  secureDirectory(options.dataDir);const path=join(options.dataDir,'credential-control.sqlite');
  try{const s=lstatSync(path);if(!s.isFile()||s.nlink!==1||!privatePath(path,s))throw Error('Unsafe credential control store');}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
  this.db=new DatabaseSync(path);chmodSync(path,0o600);this.db.exec('PRAGMA journal_mode=DELETE; CREATE TABLE IF NOT EXISTS objects(kind TEXT,id TEXT,data TEXT,PRIMARY KEY(kind,id)); CREATE TABLE IF NOT EXISTS audit(id TEXT PRIMARY KEY,at TEXT,deviceId TEXT,credentialId TEXT,action TEXT,outcome TEXT,projectId TEXT,sessionId TEXT)');
  this.access=new KeyringAccess(this.db,options.dataDir,()=>this.now(),
   options.native.storage==='linux-secret-service'?getLinuxSudoUsername:undefined);
  this.personal=new PersonalLinks(this.db,options.dataDir,id=>this.invalidateCredential(id));
  const stored=this.db.prepare("SELECT data FROM objects WHERE kind='identity'").get() as {data:string}|undefined;
  if(stored)this.identity=z.object({id:uuid,publicKey:z.string(),privateKey:z.string()}).strict().parse(JSON.parse(stored.data));
  else{const pair=generateKeyPairSync('ec',{namedCurve:'prime256v1'});this.identity={id:randomUUID(),publicKey:pair.publicKey.export({format:'pem',type:'spki'}).toString(),privateKey:pair.privateKey.export({format:'pem',type:'pkcs8'}).toString()};this.write('identity',this.identity.id,this.identity);}
 }
 get keeperDigest(){
  const row=this.db.prepare("SELECT data FROM objects WHERE kind='policy' AND id='keeper'").get();
  return row?String(row.data):null;
 }
 // Old native vaults may outlive both SQLite files. Only an explicit local
 // claim may bind a vault. Preserve device identities but require fresh trust.
 claimKeeper(digest:string){
  this.db.exec('BEGIN IMMEDIATE');
  try{
   if(this.keeperDigest!==null)return fail('此凭据库已绑定主机。请刷新状态。',409);
   for(const d of this.devices())if(d.status==='trusted')this.write('device',d.id,{...d,status:'pending'});
   this.db.prepare("INSERT INTO objects VALUES('policy','keeper',?)").run(digest);
   this.audit('local','claim','success');
   this.db.exec('COMMIT');
  }catch(error){this.db.exec('ROLLBACK');throw error;}
  this.invalidateAuthority();
 }
 invalidateAuthority(){
  this.access.clear();this.tickets.clear();
  this.nonces.clear();this.grants.clear();
  for(const request of this.requests.values())if(request.status==='pending'||request.status==='approved')request.status='revoked';
 }
 private now(){return this.options.now?.()??Date.now();}
 private write(kind:string,id:string,data:unknown){this.db.prepare('INSERT OR REPLACE INTO objects VALUES(?,?,?)').run(kind,id,JSON.stringify(data));}
 private devices():Device[]{return (this.db.prepare("SELECT data FROM objects WHERE kind='device'").all() as {data:string}[]).map(v=>deviceSchema.parse(JSON.parse(v.data)));}
 private device(id:string,principal:string){const d=this.devices().find(v=>v.id===id&&v.principal===hash(principal)&&v.status==='trusted');return d??fail();}
 private audit(deviceId:string,action:string,outcome:string,request?:ControlRequest){this.db.prepare('INSERT INTO audit VALUES(?,?,?,?,?,?,?,?)').run(randomUUID(),new Date(this.now()).toISOString(),deviceId,request?.credentialId??null,action,outcome,request?.projectId??null,request?.sessionId??null);this.db.exec('DELETE FROM audit WHERE rowid NOT IN (SELECT rowid FROM audit ORDER BY rowid DESC LIMIT 1000)');}
 get paused(){
  const stored=this.db.prepare("SELECT data FROM objects WHERE kind='policy' AND id='paused'").get();
  return !!stored&&stored.data!=='false';
 }
 private changePause(actor:string,input:unknown){
  const {paused}=z.object({paused:z.boolean()}).strict().parse(input);
  this.write('policy','paused',paused);
  if(paused)this.invalidateAuthority();
  this.audit(actor,paused?'pause':'resume','success');
  return {paused};
 }
 pauseLocal(local:boolean,input:unknown){
  if(!local)return fail();
  return this.changePause('local',input);
 }
 private signed(value:unknown){return sign('sha256',Buffer.from(JSON.stringify(value)),{key:this.identity.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64');}
 private clean(){const now=this.now();for(const [id,n] of this.nonces)if(n.challenge.expiresAt<=now)this.nonces.delete(id);for(const [id,r] of this.requests){if((r.status==='pending'&&r.expiresAt<=now)||(r.status==='approved'&&(r.grantExpiresAt??0)<=now))r.status='expired';if(r.expiresAt<now-3600000)this.requests.delete(id);}}
 catalog(principal:string,local:boolean,deviceId?:string,binding?:string):ControlCatalog{
  if(binding&&[...this.requests.values()].some(r=>r.personal&&(r.status==='pending'||r.status==='approved')))this.personal.list(binding);
  this.clean();const devices=this.devices(),device=devices.find(d=>d.id===deviceId&&d.principal===hash(principal));const manager=local||device?.status==='trusted'&&device.role==='manager';
  return {version:1,personalDelegation:true,paused:this.paused,hostId:this.identity.id,hostPublicKey:this.identity.publicKey,hostFingerprint:hash(this.identity.publicKey),local,device:device?publicDevice(device):null,devices:manager?devices.map(publicDevice):[],requests:[...this.requests.values()].filter(r=>manager||device?.id===r.deviceId).map(({operationHash,approverId,...r})=>({...r})),audit:manager?this.db.prepare('SELECT * FROM audit ORDER BY rowid DESC LIMIT 50').all() as unknown as ControlCatalog['audit']:[]};
 }
 enroll(principal:string,input:unknown){
  const v=z.object({name:z.string().trim().min(1).max(80),role:z.enum(['manager','executor']).default('manager'),publicKey:z.string().min(100).max(1024)}).strict().parse(input);
  let key;try{key=createPublicKey(v.publicKey);}catch{return fail('终端公钥无效。',400);}
  if(key.asymmetricKeyType!=='ec'||key.asymmetricKeyDetails?.namedCurve!=='prime256v1')return fail('终端必须使用 P-256 签名密钥。',400);
  const publicKey=key.export({format:'pem',type:'spki'}).toString(),fingerprint=hash(publicKey),devices=this.devices();
  const previous=devices.find(d=>d.fingerprint===fingerprint&&d.principal===hash(principal)&&d.status!=='revoked');if(previous)return publicDevice(previous);
  if(devices.filter(d=>d.principal===hash(principal)&&d.status==='pending').length>=2)return fail('此连接有待批准终端，请先处理登记。',429);
  if(devices.filter(d=>d.status!=='revoked').length>=32||devices.length>=128)return fail('凭据终端已达上限。',429);
  const d:Device={id:randomUUID(),...v,publicKey,fingerprint,principal:hash(principal),status:'pending',createdAt:new Date(this.now()).toISOString()};this.write('device',d.id,d);this.audit(d.id,'enroll','pending');return publicDevice(d);
 }
 approveLocal(principal:string,local:boolean,input:unknown){if(!local)return fail();const {deviceId}=z.object({deviceId:uuid}).strict().parse(input);return this.setDevice(deviceId,'trusted','local');}
 private setDevice(id:string,status:'trusted'|'revoked',actor:string){const d=this.devices().find(v=>v.id===id);if(!d||d.status==='revoked')return fail();d.status=status;this.write('device',id,d);if(status==='revoked'){for(const r of this.requests.values())if(r.deviceId===id||r.approverId===id){r.status='revoked';this.grants.drop(r.id);}}this.audit(actor,status==='trusted'?'approve-device':'revoke-device','success');return {updated:true};}
 challenge(principal:string,input:unknown){
  this.clean();const v=z.object({deviceId:uuid,action:controlAction,digest:z.string().regex(/^[a-f0-9]{64}$/)}).strict().parse(input);this.device(v.deviceId,principal);
  if(this.nonces.size>=256)return fail('凭据请求较多，请稍后重试。',429);
  const unsigned={nonce:randomUUID(),...v,expiresAt:this.now()+60000,hostId:this.identity.id};const challenge={...unsigned,signature:this.signed(JSON.parse(challengeMessage(unsigned)))};this.nonces.set(challenge.nonce,{challenge,principal:hash(principal)});return challenge;
 }
 private authorize(principal:string,action:ControlAction,body:unknown,proof:ControlProof){
  const p=proofSchema.parse(proof),c=p.challenge,n=this.nonces.get(c.nonce);this.nonces.delete(c.nonce);
  if(!n||n.principal!==hash(principal)||JSON.stringify(n.challenge)!==JSON.stringify(c)||c.action!==action||c.expiresAt<=this.now()||c.digest!==hash(JSON.stringify(body)))return fail();
  const d=this.device(c.deviceId,principal);let valid=false;try{valid=verify('sha256',Buffer.from(challengeMessage(c)),{key:d.publicKey,dsaEncoding:'ieee-p1363'},Buffer.from(p.signature,'base64'));}catch{}
  if(!valid){this.audit(d.id,action,'denied');return fail();}return d;
 }
 async mutate(principal:string,action:ControlAction,body:unknown,proof:ControlProof,assertAuthorized:()=>void=()=>{},matchesKeeper?:(binding:string)=>boolean){
  const binding=await this.options.vault.verifyKeeper(matchesKeeper);
  try{return await this.perform(binding,principal,action,body,proof,assertAuthorized,matchesKeeper);}catch(error){const device=this.devices().find(d=>d.id===proof?.challenge?.deviceId&&d.principal===hash(principal));if(device)this.audit(device.id,action,'denied');if(error instanceof PersonalLinkError)return fail(error.message,409);throw error;}
 }
 private async perform(binding:string,principal:string,action:ControlAction,body:unknown,proof:ControlProof,assertAuthorized:()=>void,matchesKeeper?:(binding:string)=>boolean){
  assertAuthorized();const d=this.authorize(principal,action,body,proof);this.clean();if(d.role!=='manager'&&action!=='request'&&action!=='execute')return fail('此终端只允许申请和执行，不能管理凭据或审批。');
  if(action==='pause')return this.changePause(d.id,body);
  if((action==='request'||action==='execute'||action==='decide'||action==='personal-challenge'||action==='personal-link')&&this.paused)return fail('主机已暂停凭据代用。');
  if(action==='approve-device'||action==='revoke-device'){const {deviceId}=z.object({deviceId:uuid}).strict().parse(body);return this.setDevice(deviceId,action==='approve-device'?'trusted':'revoked',d.id);}
  if(action==='personal-link'){
   const switching=!this.personal.adopted;
   const id=this.personal.link(binding,body,this.now());
   if(switching){
    const agents=new Set(this.devices().filter(v=>v.principal===hash('local-agent')).map(v=>v.id));
    for(const r of this.requests.values())if(!r.personal&&agents.has(r.deviceId))r.status='revoked';
   }
   this.audit(d.id,action,'success');return {saved:true,id};
  }
  if(action==='personal-unlink'){
   const {id}=z.object({id:uuid}).strict().parse(body);
   this.personal.remove(id);this.invalidateCredential(id);
   this.audit(d.id,action,'success');return {removed:true};
  }
  if(action==='personal-challenge'){
   const v=linkBody.extend({requestId:uuid,request:delegationRequest}).parse(body);
   const r=this.requests.get(v.requestId);
   if(!r?.personal||r.status!=='pending'||r.expiresAt<=this.now()||r.operationHash!==hash(JSON.stringify(v.request))||
      !this.validateScope(r.projectId,r.sessionId))return fail();
   const link=this.personal.find(binding,r.credentialId);
   if(!link)return fail();
   this.personal.check(link,v);
   const consent={hostId:this.identity.id,requestId:r.id,deviceId:d.id,digest:hash(JSON.stringify(body)),...this.grants.issue(r.id,d.id,this.now())};
   return {...consent,signature:this.signed(consent)};
  }
  if(action==='provision-challenge'){
   const metadata=credentialMetadata.parse(body);metadata.delegationOnly=true;const challenge=await this.options.vault.challenge('control:'+d.id,metadata);assertAuthorized();this.device(d.id,principal);
   return {...challenge,hostId:this.identity.id,signature:this.signed({hostId:this.identity.id,...challenge})};
  }
  if(action==='provision-save'){const result=await this.options.vault.save('control:'+d.id,body);assertAuthorized();this.audit(d.id,action,'success');return result;}
  if(action==='remove'||action==='agent'){
   const {id}=z.object({id:uuid,agentEnabled:z.boolean().optional()}).strict().parse(body);
   if(action==='remove')await this.options.vault.remove(id);else await this.options.vault.setEnabled(body);
   for(const r of this.requests.values())if(r.credentialId===id){r.status='revoked';this.grants.drop(r.id);}this.audit(d.id,action,'success');return {updated:true};
  }
  if(action==='request'){
   if(this.requests.size>=200)return fail('待处理凭据请求较多。',429);
   const v=delegationRequest.parse(body);if(!this.validateScope(v.projectId,v.sessionId))return fail('项目与会话未匹配或已归档。');const link=this.personal.find(binding,v.credentialId);
   if(!link&&principal==='local-agent'&&this.personal.adopted)return fail('请使用本人授权的个人密码串条目。');
   const record=link?.record??(await this.options.native.list()).find(r=>r.id===v.credentialId);
   await this.options.vault.verifyKeeper(matchesKeeper);assertAuthorized();this.device(d.id,principal);
   if(link&&!this.personal.find(binding,v.credentialId))return fail();
   if(!link&&principal==='local-agent'&&this.personal.adopted)return fail();
   if(this.paused||this.options.isChanging?.(v.credentialId)||!record?.agentEnabled||record.kind!==v.operation.kind||record.projectIds?.length&&!record.projectIds.includes(v.projectId))return fail('凭据未启用、项目不匹配或操作类型不符。');
   if(record.kind==='api'&&v.operation.kind==='api'&&v.operation.operation!==(record.provider==='github'?'github-issues':'deepseek-models'))return fail();
   const r:Request={...v,...(link?{personal:link.reference}:{}),id:randomUUID(),deviceId:d.id,deviceName:d.name,credentialName:record.name,status:'pending',createdAt:new Date(this.now()).toISOString(),expiresAt:this.now()+600000,grantExpiresAt:null,remaining:null,operationHash:hash(JSON.stringify(v))};this.requests.set(r.id,r);this.audit(d.id,'request','pending',r);return {requestId:r.id};
  }
  const input=z.object({requestId:uuid,decision:z.enum(['once','session','deny']).optional(),minutes:z.number().int().min(1).max(30).optional(),request:delegationRequest.optional(),envelope:personalEnvelope.optional()}).strict().parse(body),r=this.requests.get(input.requestId);if(!r)return fail('使用请求不存在或主机已重启。',404);
  if(action==='decide'){
   if(r.status!=='pending'||r.expiresAt<=this.now())return fail('使用请求已处理或过期。',409);
   if(!input.decision)return fail('请选择授权范围。',400);
   let grantEnd:number|undefined;
   if(r.personal&&input.decision!=='deny'){
    if(input.decision!=='once'||!input.envelope||!this.validateScope(r.projectId,r.sessionId)||!this.personal.find(binding,r.credentialId))return fail('个人密码串需要本人逐次解锁审批。');
    grantEnd=this.grants.approve(r.id,d.id,this.now(),input.envelope);
   }else if(input.envelope)return fail();
   if(input.decision==='deny')this.grants.drop(r.id);
   r.approverId=d.id;r.status=input.decision==='deny'?'denied':'approved';r.remaining=input.decision==='once'?1:input.decision==='session'?100:null;r.grantExpiresAt=input.decision==='deny'?null:grantEnd??this.now()+(input.decision==='once'?60000:(input.minutes??10)*60000);this.audit(d.id,'decide',input.decision,r);return {updated:true};
  }
  if(action==='revoke'){this.grants.drop(r.id);r.status='revoked';this.audit(d.id,'revoke','success',r);return {updated:true};}
  if(action!=='execute'||r.deviceId!==d.id||r.status!=='approved'||!r.remaining||(r.grantExpiresAt??0)<=this.now()||!input.request||hash(JSON.stringify(delegationRequest.parse(input.request)))!==r.operationHash)return fail('授权已失效、操作被修改或设备不匹配。');
  if(principal==='local-agent'&&(this.access.adopted||(!r.personal&&this.personal.adopted)))return fail();
  const legacy=r.personal?null:(await this.options.native.list()).find(v=>v.id===r.credentialId);
  await this.options.vault.verifyKeeper(matchesKeeper);assertAuthorized();this.device(d.id,principal);
  if(principal==='local-agent'&&(this.access.adopted||(!r.personal&&this.personal.adopted)))return fail();
  const record=r.personal?this.personal.find(binding,r.credentialId)?.record:legacy;
  if(this.paused||this.options.isChanging?.(r.credentialId)||!this.validateScope(r.projectId,r.sessionId)||!record?.agentEnabled||record.kind!==r.operation.kind||record.projectIds?.length&&!record.projectIds.includes(r.projectId))return fail();
  // Recheck after the asynchronous inventory read. Revocations and concurrent
  // requests cannot reuse a single-use grant or occupy another operation slot.
  if(r.status!=='approved'||!r.remaining||(r.grantExpiresAt??0)<=this.now()||this.busy.has(r.credentialId)||this.busy.size>=2||(this.lastUse.has(r.credentialId)&&this.now()-this.lastUse.get(r.credentialId)!<5000))return fail('授权已失效或操作过于频繁。',409);
  r.remaining--;if(!r.remaining)r.status='expired';this.busy.add(r.credentialId);this.lastUse.set(r.credentialId,this.now());this.audit(d.id,'execute','started',r);
  try{
   const result=r.personal?await executePersonal(this.grants.consume(r.id,record,this.now()),r.operation):r.operation.kind==='ssh'?await this.options.native.ssh(r.credentialId,r.operation.command):this.options.native.api?await this.options.native.api(r.credentialId,r.operation.operation):fail('主机尚不支持此 API 连接器。',503);
   await this.options.vault.verifyKeeper(matchesKeeper);assertAuthorized();this.device(d.id,principal);this.audit(d.id,'execute',result.ok?'success':'failed',r);return result;
  }catch{this.audit(d.id,'execute','uncertain',r);return fail('代用结果未确认，请核对使用记录；不会自动重试。',502);}finally{this.busy.delete(r.credentialId);}
 }
 async directRun(id:string,operation:DirectOperation,scope?:{projectId:string;sessionId:string}){
  const binding=await this.options.vault.verifyKeeper();
  await this.access.restore(binding);
  const validScope=()=>!scope||this.validateScope(scope.projectId,scope.sessionId);
  const permitted=()=>{
   if(!validScope()||this.paused||!this.access.list(binding).some(g=>g.record.id===id&&g.record.kind===operation.kind))
    return fail('代用已收回或过期，请在个人密码串中核对。');
  };
  permitted();
  // Re-granting changes the ID, but the local sudo account is the same.
  const slot=operation.kind==='sudo'?'linux-sudo':id;
  if(this.busy.has(slot)||this.busy.size>=2||(this.lastUse.has(slot)&&this.now()-this.lastUse.get(slot)!<5000))
   return fail('此凭据正在使用或操作过于频繁。',409);
  let keepSudo=false;
  this.busy.add(slot);this.lastUse.set(slot,this.now());
  try{
   if(operation.kind==='sudo'){
    // The password prompt may arrive well after spawn. Recheck the owner,
    // local grant and encrypted record before writing, then again on exit.
    const authorize=async()=>{await this.options.vault.verifyKeeper();permitted();};
    const result=await this.access.runSudo(binding,id,operation.request,authorize);
    await authorize();
    // An inactive or unknown unit is a valid query response. On any
    // other failure, require a fresh owner decision before resubmitting.
    keepSudo=result.ok||(operation.request.operation!=='restart'&&result.reason==='failed'&&
     (result.exitCode===3||result.exitCode===4));
    return result;
   }
   const record=this.access.open(binding,id);
   let result;
   try{result=await executePersonal(record,operation);}
   finally{record.password='';}
   await this.options.vault.verifyKeeper();
   permitted();
   return result;
  }catch{return fail('代用结果未确认，请核对使用记录。不会自动重试。',502);}
  finally{
   if(operation.kind==='sudo'&&!keepSudo)this.access.revokeSudo(id);
   this.busy.delete(slot);for(const [key,at] of this.lastUse)if(this.now()-at>=5000)this.lastUse.delete(key);
  }
 }
 async agentCall(action:'request'|'execute',input:unknown){
  const binding=await this.options.vault.verifyKeeper();
  await this.access.restore(binding);
  if(this.paused)return fail('主机已暂停凭据代用。');
  for(const [id,ticket] of this.tickets)if(ticket.expiresAt<=this.now())this.tickets.delete(id);
  if(action==='request'){
   const v=delegationRequest.omit({projectId:true}).parse(input);
   const grant=this.access.list(binding).find(g=>g.record.id===v.credentialId);
   if(grant){
    const projectId=this.resolveProject(v.sessionId),record=grant.record;
    if(!projectId||!this.validateScope(projectId,v.sessionId)||this.tickets.size>=32||record.kind!==v.operation.kind||
     (record.kind==='api'&&v.operation.kind==='api'&&v.operation.operation!==(record.provider==='github'?'github-issues':'deepseek-models')))return fail();
    const requestId=randomUUID(),expiresAt=Math.min(this.now()+60000,grant.expiresAt??Infinity);
    this.tickets.set(requestId,{request:{...v,projectId},expiresAt});
    return {requestId,state:'approved',expiresAt,note:'仅限本会话和本次操作。使用 butler_credential_execute 执行一次。'};
   }
  }else{
   const v=z.object({requestId:uuid,sessionId:uuid}).strict().parse(input),ticket=this.tickets.get(v.requestId);
   if(ticket){
    if(ticket.request.sessionId!==v.sessionId)return fail();
    this.tickets.delete(v.requestId);
    const {credentialId,operation}=ticket.request;
    return this.options.vault.runPersonal(credentialId,operation,ticket.request);
   }
  }
  if(this.access.adopted)return fail('此代用已失效，请重新查询已开启的记录。');
  // The existing local MCP bridge supplies the process identity. Never accept a
  // device name, key or project binding from model arguments.
  const device=this.enroll('local-agent',{name:'当前主机 Agent',role:'executor',publicKey:this.identity.publicKey});
  if(device.status!=='trusted')return {state:'terminal-pending',deviceId:device.id,note:'请在个人密码串中找到对应记录，点击「给 Agent 使用」并重新查询目录。'};
  let body:unknown;
  if(action==='request'){
   const v=delegationRequest.omit({projectId:true}).parse(input),projectId=this.resolveProject(v.sessionId);if(!projectId)return fail('请使用当前主机已登记且未归档的 App 会话。');body={...v,projectId};
  }else{
   const v=z.object({requestId:uuid,sessionId:uuid}).strict().parse(input),r=this.requests.get(v.requestId);if(!r||r.deviceId!==device.id||r.sessionId!==v.sessionId)return fail();body={requestId:r.id,request:{credentialId:r.credentialId,projectId:r.projectId,sessionId:r.sessionId,operation:r.operation}};
  }
  const challenge=this.challenge('local-agent',{deviceId:device.id,action,digest:hash(JSON.stringify(body))});
  const signature=sign('sha256',Buffer.from(challengeMessage(challenge)),{key:this.identity.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64');
  const result=await this.mutate('local-agent',action,body,{challenge,signature});return action==='request'?{...result as object,state:'awaiting-approval',note:'等待管理终端批准后，再使用返回的请求编号执行；不会自动调用服务。'}:result;
 }
 close(){this.invalidateAuthority();this.nonces.clear();this.requests.clear();this.db.close();}
}
