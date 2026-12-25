import {createCipheriv,createDecipheriv,createPrivateKey,randomBytes,type KeyObject} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {z} from 'zod';
import {credentialSummary} from '../../shared/credential-vault.js';
import {personalReference} from '../../shared/credential-control.js';
import {sudoAccount} from '../../shared/keyring-access.js';
import {systemKeys,type ModelKeyStore} from '../model-service-storage.js';
import {PersonalLinkError} from './personal-links.js';

const recordSchema=z.union([credentialSummary,z.object({kind:z.literal('sudo'),id:z.string().uuid(),
  name:z.string(),purpose:z.string(),account:sudoAccount}).strict()]);
const saved=z.object({reference:personalReference,hash:z.string().length(64),record:recordSchema,
  ciphertext:z.string().length(344),key:z.string().max(4096)}).strict();
export type SavedGrant=Omit<z.infer<typeof saved>,'key'>&{privateKey:KeyObject};
const failure=()=>new PersonalLinkError('无法访问主机的代用密钥。请检查系统密钥库，已保存的记录不会被替换。');

// The vault password and master key never leave the owner's client. Protect
// only separately signed envelopes, under a dedicated OS-protected random key.
// Removing a decision and its envelope uses the same SQLite transaction.
export class StandingGrants {
  private key?:Buffer;
  private loading?:Promise<void>;
  private generation=0;
  constructor(private db:DatabaseSync,root:string,private keys:ModelKeyStore=systemKeys(root)){}
  clear(){this.generation++;this.key?.fill(0);this.key=undefined;}
  remove(id:string){this.db.prepare("DELETE FROM objects WHERE kind='standing-grant' AND id=?").run(id);}
  private async loadKey(create:boolean){
    const epoch=this.generation;
    const stored=this.db.prepare("SELECT data FROM objects WHERE kind='keyring-access' AND id='sealing-key'").get();
    const exists=this.db.prepare("SELECT 1 FROM objects WHERE kind='standing-grant' LIMIT 1").get();
    if(!exists&&!create)return;
    if(!stored&&exists)throw failure();
    const fresh=stored?undefined:randomBytes(32);
    let key:Buffer|undefined;
    try{
      const id=stored?String(stored.data):await this.keys.create(fresh!.toString('base64'));
      key=Buffer.from(await this.keys.read(id)??'','base64');
      if(key.length!==32||fresh&&!key.equals(fresh)||epoch!==this.generation)throw failure();
      if(!stored)this.db.prepare("INSERT INTO objects VALUES('keyring-access','sealing-key',?)").run(id);
      this.key=key;key=undefined;
    }catch{throw failure();}
    finally{key?.fill(0);fresh?.fill(0);}
  }
  async ready(create=false){
    if(this.key)return;
    if(this.loading)await this.loading;
    if(this.key)return;
    this.loading??=this.loadKey(create).finally(()=>{this.loading=undefined;});
    await this.loading;
    if(create&&!this.key)throw failure();
  }
  private context(owner:string,id:string){return Buffer.from(JSON.stringify(['cloustra-agent-grant-v1',owner,id]));}
  save(owner:string,grant:SavedGrant){
    if(!this.key)throw failure();
    const id=grant.record.id,iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',this.key,iv);
    cipher.setAAD(this.context(owner,id));
    const {privateKey,...fields}=grant;
    const der=privateKey.export({format:'der',type:'pkcs8'});
    try{
      const clear=Buffer.from(JSON.stringify({...fields,key:der.toString('base64')}));
      try{
        const data=Buffer.concat([iv,cipher.update(clear),cipher.final(),cipher.getAuthTag()]);
        this.db.prepare("INSERT INTO objects VALUES('standing-grant',?,?)").run(id,data.toString('base64'));
      }finally{clear.fill(0);}
    }finally{der.fill(0);}
  }
  read(owner:string){
    return this.db.prepare("SELECT id,data FROM objects WHERE kind='standing-grant' LIMIT 41").all().map(row=>{
      if(!this.key)throw failure();
      const data=Buffer.from(String(row.data),'base64');
      let bytes:Buffer|undefined,der:Buffer|undefined;
      try{
        const decipher=createDecipheriv('aes-256-gcm',this.key,data.subarray(0,12));
        decipher.setAAD(this.context(owner,String(row.id)));
        decipher.setAuthTag(data.subarray(-16));
        bytes=Buffer.concat([decipher.update(data.subarray(12,-16)),decipher.final()]);
        const {key,...fields}=saved.parse(JSON.parse(bytes.toString()));
        if(fields.record.id!==row.id)throw failure();
        der=Buffer.from(key,'base64');
        return {...fields,privateKey:createPrivateKey({key:der,format:'der',type:'pkcs8'})};
      }catch{throw failure();}
      finally{bytes?.fill(0);der?.fill(0);}
    });
  }
}
