import {generateKeyPairSync,privateDecrypt,randomUUID,type KeyObject} from 'node:crypto';
import {z} from 'zod';
import {credentialRecord,sshCredentialMetadata} from '../../shared/credential-vault.js';
import {delegatedOperation,personalReference} from '../../shared/credential-control.js';
import {SessionToolError} from '../session-mcp/service.js';
import {executePersonal} from './personal-executor.js';

type Identity={accountId:string;brainId:string;hostId:string};
const uuid=z.string().uuid();
const identity=z.object({accountId:uuid,brainId:uuid,hostId:uuid}).strict();
const metadata=sshCredentialMetadata.omit({id:true,projectIds:true,delegationOnly:true}).extend({agentEnabled:z.literal(true)}).strict();
const target=z.object({reference:personalReference,grantId:uuid}).strict();
const manage=z.discriminatedUnion('action',[
  z.object({action:z.literal('begin'),identity,target,metadata}).strict(),
  z.object({action:z.literal('save'),identity,challengeId:uuid,ciphertext:z.string().regex(/^[A-Za-z0-9+/]{342}==$/)}).strict(),
  z.object({action:z.literal('remove'),identity,lease:uuid}).strict(),
  z.object({action:z.literal('usage'),identity}).strict(),
  z.object({action:z.literal('status'),identity,leases:z.array(uuid).max(40)}).strict(),
]);
type Pending={owner:string;target:z.output<typeof target>;metadata:z.output<typeof metadata>;key:KeyObject;until:number};
type Entry=Pending&{lease:string;ciphertext:string;id:string};
const failure=()=>new SessionToolError('本机 SSH 授权不可用，请在本机「账号与密钥」核对账号、主脑在线状态和该记录的本机代用授权。');
const ownerKey=(i:Identity)=>JSON.stringify([i.accountId,i.brainId,i.hostId]);

/** Only the unlocked local workbench can retain the matching lease in the
 * authenticated desktop. The server keeps no grant or password on disk. */
export class DeviceSsh {
  private pending=new Map<string,Pending>();
  private entries=new Map<string,Entry>();
  private busy=new Set<string>();
  private last=new Map<string,number>();
  private generation=0;
  constructor(private o:{
    secondary:()=>Identity|null;verifiedSecondary:()=>Promise<Identity>;
    check:(command:Record<string,unknown>)=>Promise<unknown>;
    execute?:typeof executePersonal;now?:()=>number;
  }){}
  get applies(){return !!this.o.secondary();}
  private now(){return this.o.now?.()??Date.now();}
  clear(){this.generation++;this.pending.clear();this.entries.clear();this.last.clear();}
  private async verify(){
    const generation=this.generation;
    const current=await this.o.verifiedSecondary().catch(()=>null);
    if(!current||current.hostId===current.brainId||generation!==this.generation)throw failure();
    return current;
  }
  async manage(input:unknown,authorized:()=>void,usage:(owner:string)=>unknown){
    const v=manage.parse(input),owner=ownerKey(await this.verify()),now=this.now();
    authorized();
    if(owner!==ownerKey(v.identity))throw failure();
    for(const [id,p] of this.pending)if(p.until<=now||p.owner!==owner)this.pending.delete(id);
    if(v.action==='remove'){
      const e=this.entries.get(v.lease);
      if(e?.owner===owner)this.entries.delete(v.lease);
      return {removed:true};
    }
    if(v.action==='usage')return {usage:usage(owner)};
    if(v.action==='status')return {leases:v.leases.filter(k=>this.entries.get(k)?.owner===owner)};
    if(v.action==='begin'){
      if(this.pending.size>=8)throw failure();
      const id=randomUUID(),pair=generateKeyPairSync('rsa',{modulusLength:2048});
      this.pending.set(id,{owner,target:v.target,metadata:v.metadata,key:pair.privateKey,until:now+60000});
      return {id,expiresAt:now+60000,publicKey:pair.publicKey.export({type:'spki',format:'pem'}).toString()};
    }
    const p=this.pending.get(v.challengeId);
    if(!p||p.owner!==owner)throw failure();
    this.pending.delete(v.challengeId);
    const e={...p,id:randomUUID(),lease:randomUUID(),ciphertext:v.ciphertext};
    this.open(e).password='';
    for(const [k,row] of this.entries)if(row.owner!==owner||row.target.reference.id===p.target.reference.id)this.entries.delete(k);
    if(this.entries.size>=40)throw failure();
    this.entries.set(e.lease,e);
    return {lease:e.lease};
  }
  private open(e:Entry){
    const bytes=privateDecrypt({key:e.key,oaepHash:'sha256'},Buffer.from(e.ciphertext,'base64'));
    try{return credentialRecord.parse({...e.metadata,id:e.id,updatedAt:new Date(this.now()).toISOString(),
      password:new TextDecoder('utf8',{fatal:true}).decode(bytes)});}
    finally{bytes.fill(0);}
  }
  private async current(id?:string){
    const who=await this.verify(),owner=ownerKey(who),generation=this.generation;
    const rows=[...this.entries.values()].filter(e=>e.owner===owner&&(!id||e.id===id));
    if(!rows.length)return [];
    // The desktop checks live account membership, pause, grant and revision.
    // Neither the command nor its output is sent to the desktop or the brain.
    const reply=await this.o.check({type:'device-ssh-check',identity:who,entries:rows.map(({lease,target})=>({lease,target}))});
    const valid=new Set(z.array(uuid).max(40).parse(reply));
    const local=this.o.secondary();
    if(!local||owner!==ownerKey(local)||generation!==this.generation)throw failure();
    for(const e of rows)if(!valid.has(e.lease))this.entries.delete(e.lease);
    return rows.filter(e=>this.entries.get(e.lease)===e);
  }
  async call(name:string,input:unknown,allowed:()=>boolean,audit:(owner:string,id:string,ok:boolean)=>boolean){
    if(name==='butler_credentials_list'){
      z.object({}).strict().parse(input);
      const rows=await this.current().catch(()=>{throw failure();});
      if(!allowed())throw failure();
      return {records:rows.map(({id,metadata:m})=>({id,name:m.name,purpose:m.purpose,agentEnabled:true,
        action:'butler_ssh_run',operation:{kind:'ssh'}})),storage:'device-session',
        note:'仅列出本次桌面登录期间已允许在本机代用的 SSH 记录。请在本机「账号与密钥」中开启。'};
    }
    if(name!=='butler_ssh_run')throw failure();
    const {credentialId:id,command}=z.object({credentialId:uuid,command:z.string().min(1).max(8192)}).strict().parse(input);
    const operation=delegatedOperation.parse({kind:'ssh',command});
    const [e]=await this.current(id).catch(()=>{throw failure();});
    if(!e||!allowed())throw failure();
    const slot=e.target.reference.id,now=this.now();
    for(const [key,at] of this.last)if(now-at>=5000)this.last.delete(key);
    if(this.busy.has(slot)||this.busy.size>=2||this.last.has(slot))throw new SessionToolError('此凭据正在使用或操作过于频繁。');
    this.busy.add(slot);this.last.set(slot,now);
    try{
      const record=this.open(e);
      let result;
      try{result=await (this.o.execute??executePersonal)(record,operation);}
      finally{record.password='';}
      if((await this.current(id))[0]!==e||!allowed())throw failure();
      return {...result,auditRecorded:audit(e.owner,id,result.ok)};
    }catch{
      audit(e.owner,id,false);
      throw new SessionToolError('本机 SSH 代用结果未确认，请核对本机使用记录。不会自动重试。');
    }finally{this.busy.delete(slot);}
  }
}
