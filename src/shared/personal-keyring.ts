import {z} from 'zod';
import {modelCommandMessage,type ModelManagement,type SealedModelCommand} from './model-management.js';
import {modelEditMessage,type ModelEdit,type SealedModelEdit} from './model-setup.js';
import {accessMessage,sudoAccount} from './keyring-access.js';
import {credentialMetadata,type CredentialMetadata} from './credential-vault.js';
import {toBase64,fromBase64,openPasswordStore,type PasswordTransport,type PersonalUnlock} from './web-password-crypto.js';
import {websiteOrigin,type PasswordBinding,type WebPasswordStatus} from './web-passwords.js';

export const kinds={website:'网站',ssh:'SSH',api:'API',database:'数据库',other:'其他'} as const;
const text=(max:number)=>z.string().trim().max(max).regex(/^[^\u0000-\u001f\u007f]*$/u);
const personalEntry=z.object({
  kind:z.enum(['ssh','api','database','other']),name:text(100).min(1),
  target:text(512).min(1),username:text(200),port:z.number().int().min(1).max(65535).optional(),
  password:z.string().min(1).max(1024),
}).strict().refine(v=>v.kind!=='ssh'||(v.port&&/^[A-Za-z0-9][A-Za-z0-9.:-]{0,252}$/.test(v.target)&&
  /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/.test(v.username)));
export type PersonalEntry=z.infer<typeof personalEntry>;
type Summary=Omit<PersonalEntry,'password'>;
export type PersonalItem=({id:string;revision:string}&(Summary|{kind:'website';name:string;target:string;username:''}));
function parse(value:unknown){
  const result=personalEntry.safeParse(value);
  if(!result.success)throw Error('请检查名称、目标、账号和端口。');
  return result.data;
}
function summary({kind,name,target,username,port}:PersonalEntry):Summary{
  return {kind,name,target,username,...(port!==undefined?{port}:{})};
}

// Only the existing, fixed host connectors may be used. A typed API URL
// cannot provide an arbitrary destination, header, redirect or action.
export function agentTarget(row:PersonalItem):CredentialMetadata|null{
  const base={name:row.name,purpose:'个人密码串授权代用',agentEnabled:true};
  let candidate:unknown;
  if(row.kind==='ssh'){
    candidate={...base,kind:'ssh',account:row.username,host:row.target,port:row.port};
  }else if(row.kind==='api'){
    if(row.target==='https://api.deepseek.com')candidate={...base,kind:'api',provider:'deepseek'};
    const repo=/^https:\/\/api\.github\.com\/repos\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)$/.exec(row.target);
    if(repo&&!repo[1].split('/').some(v=>v==='.'||v==='..'))candidate={...base,kind:'api',provider:'github',resource:repo[1]};
  }
  const result=credentialMetadata.safeParse(candidate);
  return result.success?result.data:null;
}

export async function openPersonalKeyring(binding:PasswordBinding,status:WebPasswordStatus,phrase:PersonalUnlock,send:PasswordTransport){
  const {origins,personal,website,agentOwner,models}=await openPasswordStore(binding,status,phrase,send);
  // A dedicated encrypted slot, scoped to this owner's vault. A free-form
  // label on an unrelated SSH entry cannot select or overwrite this item.
  const tencentSshId=await personal.key('ssh:tencent-cloud:primary:v1');
  const sudoId=(account:string)=>personal.key('linux-sudo:v1:'+binding.brainId+':'+sudoAccount.parse(account));
  const list=async():Promise<PersonalItem[]>=>{
    const [sites,items]=await Promise.all([origins.list(),personal.list()]);
    const bookmarks=sites.map(async row=>{
      const target=await origins.read(row);
      if(typeof target!=='string'||websiteOrigin(target)!==target||await origins.key(target)!==row.id)throw Error('网站目录校验失败。');
      return {kind:'website' as const,id:row.id,revision:row.revision,username:'' as const,name:new URL(target).host,target};
    });
    const entries=items.map(async row=>({id:row.id,revision:row.revision,...summary(parse(await personal.read(row)))}));
    return (await Promise.all([...bookmarks,...entries])).sort((a,b)=>a.name.localeCompare(b.name));
  };
  const readPersonal=async(row:Pick<PersonalItem,'id'|'revision'>)=>{
    const match=(await personal.list()).find(v=>v.id===row.id&&v.revision===row.revision);
    if(!match)throw Error('凭据已变化，请刷新后核对。');
    return parse(await personal.read(match));
  };
  const current=async(row:PersonalItem)=>{
    if(row.kind==='website')throw Error('请从网站入口管理此记录。');
    const value=await readPersonal(row);
    if(value.kind!==row.kind||value.target!==row.target||value.name!==row.name||
       value.username!==row.username||value.port!==row.port)throw Error('凭据与目标不匹配。');
    return value;
  };
  // A single signing identity is shared by the owner's unlocked clients.
  // It occupies a separate encrypted collection, never the website token
  // scope or a user-visible record. A concurrent first writer must refresh.
  const signOwner=async(message:string)=>{
    const id=await agentOwner.key('signing-v1');
    const row=(await agentOwner.list()).find(entry=>entry.id===id);
    const algorithm={name:'ECDSA',namedCurve:'P-256'};
    let privateKey:CryptoKey,publicKey:string;
    if(!row){
      const pair=await crypto.subtle.generateKey(algorithm,true,['sign','verify']);
      privateKey=pair.privateKey;
      publicKey=toBase64(new Uint8Array(await crypto.subtle.exportKey('spki',pair.publicKey)));
      const bytes=new Uint8Array(await crypto.subtle.exportKey('pkcs8',privateKey));
      try{await agentOwner.put(id,{publicKey,signer:toBase64(bytes)});}
      finally{bytes.fill(0);}
    }else{
      const stored=z.object({publicKey:z.string(),signer:z.string()}).strict().parse(await agentOwner.read(row));
      publicKey=stored.publicKey;
      const bytes=fromBase64(stored.signer);
      try{privateKey=await crypto.subtle.importKey('pkcs8',bytes,algorithm,false,['sign']);}
      finally{bytes.fill(0);}
    }
    const signature=await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},privateKey,new TextEncoder().encode(message));
    return {publicKey,signature:toBase64(new Uint8Array(signature))};
  };
  return {
    list,website,tencentSshId,sudoId,models,
    async addSudo(account:string,password:string){
      const id=await sudoId(account);
      const value=parse({kind:'other',name:'Linux sudo',target:'Linux · sudo',username:account,password});
      await personal.put(id,value,null);
    },
    signAccess(challenge:unknown,change:unknown,ciphertext:string){
      return signOwner(accessMessage(challenge,change,ciphertext));
    },
    signModelCommand(management:ModelManagement,sealed:SealedModelCommand){
      return signOwner(modelCommandMessage(binding,management,sealed));
    },
    signModelEdit(edit:ModelEdit,sealed:SealedModelEdit){
      return signOwner(modelEditMessage(binding,edit,sealed));
    },
    async addTencentSsh(input:Pick<PersonalEntry,'target'|'port'|'username'|'password'>){
      const value=parse({...input,kind:'ssh',name:'腾讯云 SSH'});
      await personal.put(tencentSshId,value,null);
    },
    async describe({id,revision}:Pick<PersonalItem,'id'|'revision'>):Promise<PersonalItem>{
      return {id,revision,...summary(await readPersonal({id,revision}))};
    },
    async rename(row:PersonalItem,name:string){
      const value=parse({...await current(row),name});
      await personal.put(row.id,value,row.revision);
    },
    async save(input:PersonalEntry,previous?:PersonalItem){
      const value=parse(input);
      if(previous&&previous.kind!==value.kind)throw Error('请重新核对凭据类型。');
      await personal.put(previous?.id??await personal.key(crypto.randomUUID()),value,previous?.revision??null);
    },
    async remove(row:PersonalItem){
      if(row.kind==='website')await origins.remove(row);
      else await personal.remove(row);
    },
    async reveal(row:PersonalItem){
      return (await current(row)).password;
    },
  };
}
export type PersonalKeyring=Awaited<ReturnType<typeof openPersonalKeyring>>;
