import {createHash,createPublicKey,generateKeyPairSync,privateDecrypt,randomUUID,verify,type KeyObject} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {z} from 'zod';
import {accessChange,accessOrigin,accessDuration,accessMessage,sudoAccount,type AccessStatus} from '../../shared/keyring-access.js';
import type {PasswordBinding} from '../../shared/web-passwords.js';
import {credentialRecord,credentialSummary,type CredentialSummary} from '../../shared/credential-vault.js';
import {StandingGrants} from './standing-grants.js';
import type {ModelKeyStore} from '../model-service-storage.js';
import {personalReference,type PersonalReference} from '../../shared/credential-control.js';
import {fingerprints,PersonalLinkError} from './personal-links.js';
import {executeLinuxSudo,type LinuxSudoRequest} from './linux-sudo.js';

const reject=():never=>{throw new PersonalLinkError('请核对主机和密码串中的授权，操作未确认。');};
const request=z.discriminatedUnion('action',[
  z.object({action:z.literal('websites'),origin:accessOrigin,references:z.array(personalReference).max(40)}).strict(),
  z.object({action:z.literal('website'),origin:accessOrigin,reference:personalReference}).strict(),
  z.object({action:z.literal('status'),sudo:z.literal(true).optional(),continuous:z.literal(true).optional()}).strict(),
  z.object({action:z.literal('challenge'),change:accessChange}).strict(),
  z.object({action:z.literal('apply'),id:z.string().uuid(),ciphertext:z.union([z.literal(''),z.string().regex(/^[A-Za-z0-9+/]{342}==$/)]),
    publicKey:z.string().max(160),signature:z.string().length(88),sudo:z.literal(true).optional(),continuous:z.literal(true).optional()}).strict(),
]);
type Pending={
  challenge:{binding:PasswordBinding;id:string;expiresAt:number;publicKey:string};
  change:z.output<typeof accessChange>;privateKey?:KeyObject;hash?:string;
};
// Sudo is never a native vault credential or a target of a remote terminal.
type SudoSummary={kind:'sudo';id:string;account:string;name:string;purpose:string};
type Grant={binding:string;reference:PersonalReference;record:CredentialSummary|SudoSummary;hash:string;
  expiresAt:number|null;privateKey:KeyObject;ciphertext:string;timer?:NodeJS.Timeout};

// Only the account-bound password host can enroll a signer. The first explicit
// decision pins it. Neither a paired device, a legacy terminal nor a local
// agent can create or replace this pin through the credential control API.
export class KeyringAccess{
  private pending=new Map<string,Pending>();
  private grants=new Map<string,Grant>();
  private store:StandingGrants;
  private loaded?:string;
  constructor(private db:DatabaseSync,private root:string,private now:()=>number,private linuxAccount?:()=>string,keys?:ModelKeyStore){
    this.store=new StandingGrants(db,root,keys);
  }
  async restore(binding:string,create=false){
    if(this.loaded===binding&&!create)return;
    const epoch=this.epoch,owner=JSON.stringify([binding,this.policy('signer')]);
    await this.store.ready(create);
    if(epoch!==this.epoch||this.loaded&&this.loaded!==binding)return reject();
    if(this.loaded===binding)return;
    for(const grant of this.store.read(owner)){
      this.grants.set(grant.record.id,{...grant,binding,expiresAt:null});
    }
    this.loaded=binding;
  }
  private disabled(id:string){return this.policy('off:'+id)==='off';}
  private preference(id:string,enabled:boolean){
    if(enabled)this.db.prepare("DELETE FROM objects WHERE kind='keyring-access' AND id=?").run('off:'+id);
    else this.db.prepare("INSERT OR REPLACE INTO objects VALUES('keyring-access',?,'off')").run('off:'+id);
  }
  private websiteHash(binding:string,origin:string,hash:string){
    return createHash('sha256').update(JSON.stringify([binding,origin,hash])).digest('hex');
  }
  private website(reference:PersonalReference){
    const entry=this.db.prepare("SELECT data FROM objects WHERE kind='website-grant' AND id=?").get(reference.id);
    if(!entry)return;
    const row=JSON.parse(String(entry.data));
    return row.reference.revision===reference.revision?row:undefined;
  }
  private sudoUser(){
    if(!this.linuxAccount)return;
    try{return sudoAccount.parse(this.linuxAccount());}catch{return;}
  }
  private canGrant(change:Extract<Pending['change'],{kind:'grant'|'sudo'}>){
    if(change.mode==='default'&&this.disabled(change.reference.id))return false;
    if(this.grants.size>=40)return false;
    if(change.kind==='sudo'&&change.account!==this.sudoUser())return false;
    for(const grant of this.grants.values()){
      if(grant.reference.id===change.reference.id||(change.kind==='sudo'&&grant.record.kind==='sudo'))return false;
    }
    return true;
  }
  private policy(id:string){
    return this.db.prepare("SELECT data FROM objects WHERE kind='keyring-access' AND id=?").get(id)?.data;
  }
  get ownerSigner(){return this.policy('signer');}
  get adopted(){return this.policy('directory')==='personal';}
  private epoch=0;
  get generation(){return this.epoch;}
  disableHost(){
    this.epoch++;
    this.pending.clear();
    this.db.prepare("DELETE FROM objects WHERE kind='keyring-access' AND id='screen' AND data='on'").run();
  }
  get hostEnabled(){return this.policy('screen')==='on';}
  private drop(id:string){
    clearTimeout(this.grants.get(id)?.timer);
    if(this.grants.get(id)?.expiresAt===null)this.store.remove(id);
    this.grants.delete(id);
  }
  clear(){
    this.epoch++;
    this.pending.clear();
    for(const grant of this.grants.values())clearTimeout(grant.timer);
    this.grants.clear();
    this.loaded=undefined;this.store.clear();
  }
  private purge(binding:string){
    const now=this.now();
    for(const [session,slot] of this.pending)if(slot.challenge.expiresAt<=now)this.pending.delete(session);
    for(const [id,grant] of this.grants)if((grant.expiresAt!==null&&grant.expiresAt<=now)||grant.binding!==binding||
      (grant.record.kind==='sudo'&&grant.record.account!==this.sudoUser()))this.drop(id);
    const live=[...this.grants.values()];
    if(!live.length)return;
    try{
      const hashes=fingerprints(this.root,binding,live.map(g=>g.reference));
      live.forEach((g,i)=>{if(hashes[i]!==g.hash)this.drop(g.record.id);});
    }catch{this.clear();reject();}
  }
  list(binding:string){
    this.purge(binding);
    return [...this.grants.values()].map(({record,expiresAt})=>({record,expiresAt}));
  }
  private status(paused:boolean,hostSupported:boolean,includeSudo?:boolean,continuous?:boolean):AccessStatus{
    const account=includeSudo?this.sudoUser():undefined;
    const grants:AccessStatus['grants']=[...this.grants.values()].map(g=>({
      reference:g.reference,grantId:g.record.id,expiresAt:g.expiresAt,
    }));
    if(!continuous&&grants.some(g=>g.expiresAt===null))return reject();
    if(continuous){
      const sites=this.db.prepare("SELECT data FROM objects WHERE kind='website-grant'").all()
        .map(row=>JSON.parse(String(row.data)) as {reference:PersonalReference;grantId:string});
      // Website rows are versioned independently of the site bookmark.
      // Discard obsolete decisions, retaining the owner's separate off switch.
      const hashes=fingerprints(this.root,this.loaded!,sites.map(site=>site.reference));
      sites.forEach(({reference,grantId},i)=>{
        if(hashes[i])grants.push({reference,grantId,expiresAt:null});
        else this.db.prepare("DELETE FROM objects WHERE kind='website-grant' AND id=?").run(reference.id);
      });
    }
    const disabled=continuous?this.db.prepare("SELECT id FROM objects WHERE kind='keyring-access' AND id LIKE 'off:%'").all().map(row=>String(row.id).slice(4)):undefined;
    return {paused,hostSupported,hostEnabled:this.hostEnabled,...(account?{sudoAccount:account}:{}),
      ...(continuous?{continuous,disabled,hostDefault:this.policy('screen')===undefined}:{}),grants};
  }
  async manage(owner:PasswordBinding,session:string,input:unknown,paused:boolean,hostSupported:boolean,check=()=>{}){
    const value=request.parse(input),binding=JSON.stringify([owner.accountId,owner.brainId]);
    if(value.action==='website'||value.action==='websites'){
      const references=value.action==='website'?[value.reference]:value.references;
      const hashes=paused?[]:fingerprints(this.root,binding,references);
      const allowed=references.map((reference,index)=>{
        const hash=hashes[index];
        if(!hash||this.disabled(reference.id))return false;
        return this.website(reference)?.hash===this.websiteHash(binding,value.origin,hash);
      });
      return {allowed:value.action==='website'?allowed[0]:allowed};
    }
    const create=value.action==='challenge'&&(value.change.kind==='grant'||value.change.kind==='sudo')&&!!value.change.mode;
    if(paused&&create)return reject();
    await this.restore(binding,create);
    check();
    this.purge(binding);
    if(value.action==='status')return this.status(paused,hostSupported,value.sudo,value.continuous);
    const now=this.now();
    if(value.action==='challenge'){
      const {change}=value;
      this.pending.delete(session);
      if(this.pending.size>=16)return reject();
      const challenge={id:randomUUID(),publicKey:'',binding:owner,expiresAt:now+60000};
      const slot:Pending={challenge,change};
      if(change.kind==='grant'||change.kind==='sudo'){
        if(paused||!this.canGrant(change))return reject();
        if(change.kind==='grant'){
          const m=change.metadata;
          if(m.id||m.projectIds||!m.agentEnabled||m.delegationOnly!==undefined)return reject();
        }
        const hash=fingerprints(this.root,binding,[change.reference])[0];
        if(!hash)return reject();
        const pair=generateKeyPairSync('rsa',{modulusLength:2048});
        slot.privateKey=pair.privateKey;slot.hash=hash;
        challenge.publicKey=pair.publicKey.export({format:'pem',type:'spki'}).toString();
      }else if(change.kind==='website'){
        if(paused||change.mode==='default'&&this.disabled(change.reference.id)||this.website(change.reference))return reject();
        const hash=fingerprints(this.root,binding,[change.reference])[0];
        if(!hash)return reject();
        slot.hash=hash;
      }else if(change.kind==='host'&&change.enabled&&(!hostSupported||paused||change.mode==='default'&&this.policy('screen')!==undefined))return reject();
      this.pending.set(session,slot);
      return challenge;
    }
    const slot=this.pending.get(session);
    this.pending.delete(session);
    if(!slot||slot.challenge.id!==value.id||slot.challenge.binding.accountId!==owner.accountId||
      slot.challenge.binding.brainId!==owner.brainId)return reject();
    const {change,challenge}=slot,pinned=this.policy('signer');
    if((pinned!==undefined&&pinned!==value.publicKey)||!!value.ciphertext!==(change.kind==='grant'||change.kind==='sudo'))return reject();
    const key=createPublicKey({key:Buffer.from(value.publicKey,'base64'),format:'der',type:'spki'});
    if(key.asymmetricKeyType!=='ec'||key.asymmetricKeyDetails?.namedCurve!=='prime256v1'||
       !verify('sha256',Buffer.from(accessMessage(challenge,change,value.ciphertext)),{key,dsaEncoding:'ieee-p1363'},Buffer.from(value.signature,'base64')))return reject();
    if(change.kind==='grant'||change.kind==='sudo'){
      const {reference}=change;
      if(paused||!slot.privateKey||!slot.hash||!this.canGrant(change)||
         fingerprints(this.root,binding,[reference])[0]!==slot.hash)return reject();
      const record:Grant['record']=change.kind==='sudo'?
        {id:randomUUID(),kind:'sudo',name:'Linux sudo',purpose:'主机 systemd 服务管理',account:change.account}:
        credentialSummary.parse({...change.metadata,id:randomUUID(),updatedAt:new Date(now).toISOString()});
      const envelope={reference,record,hash:slot.hash,privateKey:slot.privateKey,ciphertext:value.ciphertext};
      this.db.exec('BEGIN IMMEDIATE');
      try{
        if(!pinned)this.pin(value.publicKey);
        this.db.prepare("INSERT OR IGNORE INTO objects VALUES('keyring-access','directory','personal')").run();
        if(change.mode)this.store.save(JSON.stringify([binding,value.publicKey]),envelope);
        this.preference(reference.id,true);
        this.db.exec('COMMIT');
      }catch(error){this.db.exec('ROLLBACK');throw error;}
      const timer=change.mode?undefined:setTimeout(()=>this.drop(record.id),accessDuration);
      timer?.unref();
      this.grants.set(record.id,{binding,...envelope,expiresAt:change.mode?null:now+accessDuration,timer});
    }else if(change.kind==='website'){
      const {reference,origin}=change;
      if(paused||!slot.hash||change.mode==='default'&&this.disabled(reference.id)||this.website(reference)||
         fingerprints(this.root,binding,[reference])[0]!==slot.hash)return reject();
      if(!pinned)this.pin(value.publicKey);
      const hash=this.websiteHash(binding,origin,slot.hash);
      this.db.prepare("INSERT OR REPLACE INTO objects VALUES('website-grant',?,?)")
        .run(reference.id,JSON.stringify({reference,hash,grantId:randomUUID()}));
      this.preference(reference.id,true);
    }else if(change.kind==='withdraw'){
      const grant=this.grants.get(change.grantId),{reference}=change;
      const website=this.website(reference);
      if(!grant&&website?.grantId!==change.grantId)return reject();
      if(grant&&(grant.reference.id!==reference.id||grant.reference.revision!==reference.revision))return reject();
      this.db.exec('BEGIN IMMEDIATE');
      try{
        this.preference(reference.id,false);
        if(grant)this.drop(change.grantId);
        else this.db.prepare("DELETE FROM objects WHERE kind='website-grant' AND id=?").run(reference.id);
        this.db.exec('COMMIT');
      }catch(error){this.db.exec('ROLLBACK');throw error;}
    }else{
      if(change.enabled&&(paused||!hostSupported||change.mode==='default'&&this.policy('screen')!==undefined))return reject();
      if(!pinned)this.pin(value.publicKey);
      this.epoch++;
      this.db.prepare("INSERT OR REPLACE INTO objects VALUES('keyring-access','screen',?)").run(change.enabled?'on':'off');
    }
    // A previously issued challenge cannot resurrect consent after withdrawal.
    this.pending.clear();
    return this.status(paused,hostSupported,value.sudo,value.continuous);
  }
  private pin(publicKey:string){
    this.db.prepare("INSERT INTO objects VALUES('keyring-access','signer',?)").run(publicKey);
  }
  // Never look up a legacy secret on a miss. Recheck the encrypted record
  // immediately before decrypting the short-lived envelope for the executor.
  open(binding:string,id:string){
    this.purge(binding);
    const grant=this.grants.get(id);
    if(!grant||grant.record.kind==='sudo')return reject();
    const bytes=privateDecrypt({key:grant.privateKey,oaepHash:'sha256'},Buffer.from(grant.ciphertext,'base64'));
    try{return credentialRecord.parse({...grant.record,password:new TextDecoder('utf8',{fatal:true}).decode(bytes)});}
    finally{bytes.fill(0);}
  }
  async runSudo(binding:string,id:string,request:LinuxSudoRequest,authorize:()=>Promise<void>){
    this.purge(binding);
    const grant=this.grants.get(id);
    if(!grant||grant.record.kind!=='sudo')return reject();
    const bytes=privateDecrypt({key:grant.privateKey,oaepHash:'sha256'},Buffer.from(grant.ciphertext,'base64'));
    try{
      // Never forward subprocess output or diagnostics through the Agent API.
      const {ok,exitCode,reason}=await executeLinuxSudo(request,bytes,grant.record.account,authorize);
      return {ok,exitCode,...(reason?{reason}:{})};
    }
    finally{bytes.fill(0);}
  }
  revokeSudo(id:string){
    const grant=this.grants.get(id);
    if(grant?.record.kind==='sudo'){
      this.preference(grant.reference.id,false);
      this.drop(id);
    }
  }
}
