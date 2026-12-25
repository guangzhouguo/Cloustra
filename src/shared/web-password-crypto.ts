import {passwordBinding,modelCommandBox,passwordBox,passwordWrap,websiteOrigin,type PasswordBinding,type PasswordBox,type WebPasswordOperation,type WebPasswordStatus,type WebPasswordRecord} from './web-passwords.js';

const utf8=new TextEncoder(),decode=new TextDecoder('utf-8',{fatal:true});
export const toBase64=(bytes:Uint8Array)=>btoa(String.fromCharCode(...bytes));
export const fromBase64=(value:string)=>Uint8Array.from(atob(value),c=>c.charCodeAt(0));
const context=(...values:string[])=>utf8.encode(JSON.stringify(['cloustra-website-passwords-v1',...values]));
export type PasswordTransport=(operation:WebPasswordOperation)=>Promise<unknown>;
export interface WebsiteLogin{username:string;password:string}
export interface SavedWebsiteLogin {id:string;revision:string;username:string;alias?:string;box:PasswordBox}
export function validateLogin(value:WebsiteLogin){
  if(!value||typeof value.username!=='string'||!value.username.trim()||utf8.encode(value.username).length>400||
    typeof value.password!=='string'||!value.password||utf8.encode(value.password).length>1024)throw Error('请输入网站账号和密码。');
  return {username:value.username,password:value.password};
}
export async function encryptBox(key:CryptoKey,bytes:Uint8Array<ArrayBuffer>,aad:Uint8Array<ArrayBuffer>):Promise<PasswordBox>{
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const encrypted=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad},key,bytes);
  return {iv:toBase64(iv),data:toBase64(new Uint8Array(encrypted))};
}
export async function decryptBox(key:CryptoKey,box:PasswordBox,aad:Uint8Array<ArrayBuffer>,scope?:'model-command'){
  (scope==='model-command'?modelCommandBox:passwordBox).parse(box);
  return new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:fromBase64(box.iv),additionalData:aad},key,fromBase64(box.data)));
}
async function phraseBytes(phrase:string,salt:string){
  const saltBytes=fromBase64(salt);
  if(saltBytes.length!==16)throw Error('主机密码库信息无效。');
  const encoded=utf8.encode(phrase);
  let material:CryptoKey;
  try{material=await crypto.subtle.importKey('raw',encoded,'PBKDF2',false,['deriveBits']);}finally{encoded.fill(0);}
  return new Uint8Array(await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',iterations:600000,salt:saltBytes},material,512));
}

async function importMaterial(bytes:Uint8Array<ArrayBuffer>,writeOnly=false){
  try{
    if(bytes.length!==64)throw Error('密码库密钥无效。');
    const aes=await crypto.subtle.importKey('raw',bytes.subarray(0,32),'AES-GCM',false,writeOnly?['encrypt']:['encrypt','decrypt']);
    const hmac=await crypto.subtle.importKey('raw',bytes.subarray(32),{name:'HMAC',hash:'SHA-256'},false,['sign']);
    return {aes,hmac};
  }finally{bytes.fill(0);}
}
// A single authenticated envelope uses the existing revision-checked ciphertext
// transport. The vault phrase, code and derived keys never enter the transport.
export type PersonalUnlock=string|{recoveryCode:string};
const digest=async(data:Uint8Array<ArrayBuffer>)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)),n=>n.toString(16).padStart(2,'0')).join('');

// Only upgraded vaults use a generation. Keep the original wire format when
// talking to a host which has never processed a password change.
function scopedTransport(status:WebPasswordStatus,send:PasswordTransport):PasswordTransport{
  if(!status.wrapped)return send;
  if(!status.check)throw expiredWriter();
  const generation=status.check.iv;
  return op=>send('site' in op?{...op,generation}:op);
}

async function recoverySlot(binding:PasswordBinding,status:WebPasswordStatus,send:PasswordTransport){
  if(!status.check)throw Error('请先设置密码库口令。');
  const scope=['personal-recovery-v1',binding.accountId,binding.brainId,status.salt];
  const site=await digest(context(...scope,'site')),id=await digest(context(...scope,'id'));
  const {records}=await scopedTransport(status,send)({action:'list',site}) as {records:WebPasswordRecord[]};
  if(!Array.isArray(records)||records.length>1||records.length===1&&records[0].id!==id)throw Error('恢复信息不完整。');
  const existing=records[0] as WebPasswordRecord|undefined;
  return {existing,site,id,aad:(revision:string)=>context(...scope,id,revision)};
}
export async function hasRecoveryCode(binding:PasswordBinding,status:WebPasswordStatus,send:PasswordTransport){
  return !!status.check&&!!(await recoverySlot(binding,status,send)).existing;
}
async function recoveryKey(code:string){
  const text=code.trim().replaceAll('-','').toLowerCase();
  if(!/^[0-9a-f]{64}$/.test(text))throw Error('请核对恢复码。');
  const bytes=Uint8Array.from(text.match(/../g)!,v=>parseInt(v,16));
  try{return await crypto.subtle.importKey('raw',bytes,'AES-GCM',false,['decrypt','encrypt']);}
  finally{bytes.fill(0);}
}
async function recover(binding:PasswordBinding,status:WebPasswordStatus,code:string,send:PasswordTransport){
  const key=await recoveryKey(code),slot=await recoverySlot(binding,status,send);
  if(!slot.existing)throw Error('没有可用的恢复码。');
  const existing=slot.existing;
  const raw=await decryptBox(key,existing.box,slot.aad(existing.revision));
  const guarded:PasswordTransport=async op=>{
    const latest=(await recoverySlot(binding,status,send)).existing;
    if(latest?.revision!==existing.revision||latest.box.iv!==existing.box.iv||latest.box.data!==existing.box.data)
      throw Error('恢复码已变化，请重新解锁。');
    return send(op);
  };
  return {raw,guarded};
}

// Require the original phrase again before creating, replacing or revoking.
// Hold only the encrypted envelope between preparing a code and confirming it.
export async function prepareRecovery(binding:PasswordBinding,status:WebPasswordStatus,phrase:string,send:PasswordTransport){
  const slot=await recoverySlot(binding,status,send);
  const {raw:material}=await verifiedMaterial(binding,status,phrase,send);
  const write=scopedTransport(status,send);
  try{
    const random=crypto.getRandomValues(new Uint8Array(32));
    const code=Array.from(random,b=>b.toString(16).padStart(2,'0')).join('').match(/.{8}/g)!.join('-');
    random.fill(0);
    const next=crypto.randomUUID(),box=await encryptBox(await recoveryKey(code),material,slot.aad(next));
    const {site,id,existing}=slot;
    return {
      code,enabled:!!existing,
      async activate(){
        await write({action:'put',site,id,revision:existing?.revision??null,next,box});
        const saved=await recoverySlot(binding,status,send);
        if(saved.existing?.revision!==next||saved.existing.box.iv!==box.iv||saved.existing.box.data!==box.data)throw Error('恢复码尚未确认。');
      },
      async revoke(){
        if(!existing)throw Error('没有可撤销的恢复码。');
        await write({action:'remove',site,id,revision:existing.revision});
        if((await recoverySlot(binding,status,send)).existing)throw Error('恢复信息已变化。');
      },
    };
  }finally{material.fill(0);}
}

const signer=(hmac:CryptoKey,scope:string[])=>(...parts:string[])=>crypto.subtle.sign('HMAC',hmac,context(...scope,...parts))
  .then(bytes=>Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join(''));
const collectionPrefix=(kind:'origins'|'personal'|'agent-owner'|'model-keys')=>['personal-keyring-v1',kind];

type WriterProof=Readonly<{binding:PasswordBinding;salt:string;check:PasswordBox;wrapped?:WebPasswordStatus['wrapped']}>;
export type WebsiteWriter=WriterProof & Readonly<{aes:CryptoKey;hmac:CryptoKey}>;
const writers=new WeakSet<WebsiteWriter>();
const expiredWriter=()=>Error('账号、主机或密码库已变化，请重新授权快捷保存。');
const sameOwner=(a:PasswordBinding,b:PasswordBinding)=>a.accountId===b.accountId&&a.brainId===b.brainId;
function checkWriter(proof:WriterProof,binding:PasswordBinding,status:WebPasswordStatus){
  if(!sameOwner(proof.binding,binding)||!status?.check||proof.salt!==status.salt||
     proof.check.iv!==status.check.iv||proof.check.data!==status.check.data||
     proof.wrapped?.salt!==status.wrapped?.salt||proof.wrapped?.box.iv!==status.wrapped?.box.iv||
     proof.wrapped?.box.data!==status.wrapped?.box.data)throw expiredWriter();
}

const marker='cloustra-website-passwords';
const newSalt=()=>toBase64(crypto.getRandomValues(new Uint8Array(16)));
const wrapContext=(binding:PasswordBinding,salt:string,phraseSalt:string)=>
  context(binding.accountId,binding.brainId,'wrap-v1',salt,phraseSalt);
function rootContext(proof:Pick<WriterProof,'binding'|'salt'|'wrapped'>){
  const {binding,salt,wrapped}=proof;
  return wrapped?context(binding.accountId,binding.brainId,'verifier-v2',salt,wrapped.salt,wrapped.box.iv,wrapped.box.data)
    :context(binding.accountId,binding.brainId,'verifier');
}
async function vaultKey(bytes:Uint8Array<ArrayBuffer>){
  return crypto.subtle.importKey('raw',bytes.subarray(0,32),'AES-GCM',false,['encrypt','decrypt']);
}
// v1 records used the original PBKDF salt to derive their website key. The
// authenticated check preserves that salt for both phrase and recovery unlocks.
async function verifyRoot(proof:WriterProof,raw:Uint8Array<ArrayBuffer>){
  if(raw.length!==64)throw expiredWriter();
  const bytes=await decryptBox(await vaultKey(raw),proof.check,rootContext(proof));
  try{
    if(proof.wrapped&&bytes.length===16)return toBase64(bytes);
    if(!proof.wrapped&&decode.decode(bytes)===marker)return proof.salt;
    throw expiredWriter();
  }finally{bytes.fill(0);}
}

// Neither an unverified phrase nor a stale initialization may issue a grant.
// Callers consume and wipe raw immediately, before returning to the UI.
async function verifiedMaterial(binding:PasswordBinding,status:WebPasswordStatus,phrase:string,send:PasswordTransport){
  const owner=Object.freeze(passwordBinding.parse(binding)),salt=status.salt;
  const initial=status.check===null?null:passwordBox.parse(status.check);
  if(typeof phrase!=='string'||phrase.length<(initial?1:12)||phrase.length>256)throw Error('请设置 12 到 256 个字符的密码库口令。');
  const wrapped=status.wrapped&&passwordWrap.parse(status.wrapped);
  if(wrapped&&!initial)throw expiredWriter();
  let raw=await phraseBytes(phrase,wrapped?.salt??salt);
  try{
    let check=initial;
    if(!check){
      const encryptedMarker=await encryptBox(await vaultKey(raw),utf8.encode(marker),rootContext({binding:owner,salt}));
      const before=await send({action:'status'}) as WebPasswordStatus;
      if(!sameOwner(owner,binding)||before?.salt!==salt||before.check!==null)throw expiredWriter();
      const created=await send({action:'initialize',check:encryptedMarker}) as WebPasswordStatus;
      if(created?.salt!==salt||!created.check)throw expiredWriter();
      check=passwordBox.parse(created.check);
    }
    const proof={binding:owner,salt,check:Object.freeze(check),...(wrapped?{wrapped}:{})};
    try{
      if(wrapped){
        const key=await vaultKey(raw);
        raw.fill(0);
        raw=await decryptBox(key,wrapped.box,wrapContext(owner,salt,wrapped.salt));
      }
      return {proof,raw,websiteSalt:await verifyRoot(proof,raw)};
    }catch{throw Error('密码库口令不正确，或主机密码库已变化。');}
  }catch(error){raw.fill(0);throw error;}
}

async function unlockedMaterial(binding:PasswordBinding,status:WebPasswordStatus,unlock:PersonalUnlock,send:PasswordTransport){
  if(typeof unlock==='string')return {...await verifiedMaterial(binding,status,unlock,send),send};
  if(!status.check)throw expiredWriter();
  const proof={...status,binding:passwordBinding.parse(binding),check:passwordBox.parse(status.check)};
  const {raw,guarded}=await recover(proof.binding,proof,unlock.recoveryCode,send);
  try{return {proof,raw,websiteSalt:await verifyRoot(proof,raw),send:guarded};}
  catch(error){raw.fill(0);throw error;}
}

export async function changeVaultPassword(binding:PasswordBinding,status:WebPasswordStatus,current:PersonalUnlock,nextPhrase:string,send:PasswordTransport):Promise<WebPasswordStatus>{
  if(!status.check)throw Error('请先设置密码库口令。');
  if(typeof nextPhrase!=='string'||nextPhrase.length<12||nextPhrase.length>256)throw Error('请设置 12 到 256 个字符的密码库口令。');
  if(nextPhrase===current)throw Error('新口令不能与原口令相同。');
  const {proof,raw,websiteSalt,send:guarded}=await unlockedMaterial(binding,status,current,send);
  try{
    const {site,id,existing}=await recoverySlot(proof.binding,proof,guarded);
    // An active recovery envelope is bound to its existing lookup salt. The
    // new phrase always uses an independent, fresh KDF salt.
    const salt=existing?proof.salt:newSalt(),phraseSalt=newSalt();
    const derived=await phraseBytes(nextPhrase,phraseSalt);
    let key:CryptoKey;
    try{key=await vaultKey(derived);}finally{derived.fill(0);}
    const wrapped={salt:phraseSalt,box:await encryptBox(key,raw,wrapContext(proof.binding,salt,phraseSalt))};
    const check=await encryptBox(await vaultKey(raw),fromBase64(websiteSalt),rootContext({binding:proof.binding,salt,wrapped}));
    checkWriter(proof,binding,status);
    const result=await guarded({action:'change-password',previous:proof.check,salt,wrapped,check,
      recovery:{site,id,revision:existing?.revision??null}}) as WebPasswordStatus;
    checkWriter({binding:proof.binding,salt,wrapped,check},binding,result);
    return result;
  }finally{raw.fill(0);}
}

/** Only the startup verifier can use the temporary decrypt key. Never retain
 * the phrase, the derived bytes, an open vault or the transport in the grant. */
export async function createWebsiteWriter(binding:PasswordBinding,status:WebPasswordStatus,phrase:string,send:PasswordTransport):Promise<WebsiteWriter>{
  const {proof,raw}=await verifiedMaterial(binding,status,phrase,send);
  const writer=Object.freeze({...proof,...await importMaterial(raw,true)});
  checkWriter(writer,binding,await send({action:'status'}) as WebPasswordStatus);
  writers.add(writer);
  return writer;
}

// Website login boxes and their directory have a separate AES key. Keep the
// existing lookup tags so a new device cannot silently duplicate an old login.
async function websiteSecret(raw:Uint8Array<ArrayBuffer>,owner:PasswordBinding,salt:string){
  if(raw.length!==64)throw Error('密码库密钥无效。');
  const key=await crypto.subtle.importKey('raw',raw.subarray(0,32),'HKDF',false,['deriveBits']);
  const info=context('website-aes-v1',owner.accountId,owner.brainId);
  return new Uint8Array(await crypto.subtle.deriveBits({name:'HKDF',hash:'SHA-256',salt:fromBase64(salt),info},key,256));
}

// The OS-protected credential store is the trust boundary. This MAC binds its
// 64-byte payload to one account, brain and vault without a new host record.
async function grantAuthenticator(bytes:Uint8Array<ArrayBuffer>,proof:WriterProof){
  const material=await crypto.subtle.importKey('raw',bytes.subarray(0,64),'HKDF',false,['deriveKey']);
  const key=await crypto.subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt:fromBase64(proof.salt),
    info:context('website-device-auth-v1')},material,{name:'HMAC',hash:'SHA-256',length:256},false,['sign','verify']);
  const data=context('website-device-grant-v1',proof.binding.accountId,proof.binding.brainId,proof.salt,proof.check.iv,proof.check.data);
  return {key,data};
}
export async function authorizeWebsiteDevice(binding:PasswordBinding,status:WebPasswordStatus,phrase:string,send:PasswordTransport)
:Promise<{token:string;status:WebPasswordStatus}>{
  const {proof,raw,websiteSalt}=await verifiedMaterial(binding,status,phrase,send);
  const bytes=new Uint8Array(96);
  try{
    const secret=await websiteSecret(raw,proof.binding,websiteSalt);
    bytes.set(secret);secret.fill(0);
    bytes.set(raw.subarray(32),32);raw.fill(0);
    const {key,data}=await grantAuthenticator(bytes,proof);
    bytes.set(new Uint8Array(await crypto.subtle.sign('HMAC',key,data)),64);
    checkWriter(proof,binding,await send({action:'status'}) as WebPasswordStatus);
    return {token:toBase64(bytes),status:{salt:proof.salt,check:proof.check,...(proof.wrapped?{wrapped:proof.wrapped}:{})}};
  }finally{raw.fill(0);bytes.fill(0);}
}

async function websiteDeviceKeys(binding:PasswordBinding,origin:string,status:WebPasswordStatus,token:string){
  if(!origin||origin!==websiteOrigin(origin))throw Error('请打开使用 HTTPS 的网站登录页。');
  if(!status?.check||typeof token!=='string'||!/^[a-zA-Z0-9+/]{128}$/.test(token))throw expiredWriter();
  const proof={binding:passwordBinding.parse(binding),salt:status.salt,check:passwordBox.parse(status.check),
    ...(status.wrapped?{wrapped:passwordWrap.parse(status.wrapped)}:{})};
  const bytes=fromBase64(token);
  let keys:Awaited<ReturnType<typeof importMaterial>>;
  try{
    const {key,data}=await grantAuthenticator(bytes,proof);
    if(!await crypto.subtle.verify('HMAC',key,bytes.subarray(64),data))throw expiredWriter();
    keys=await importMaterial(bytes.subarray(0,64));
  }finally{bytes.fill(0);}
  return {proof,keys};
}

/** A session's previous verifier is only a hint for deriving the site tag.
 * Both listing and selecting require a fresh authenticated read. No writes,
 * personal collections, or offline reads are available through this path. */
export async function openWebsiteSuggestions(binding:PasswordBinding,origin:string,hint:WebPasswordStatus,token:string,send:PasswordTransport){
  const {proof,keys}=await websiteDeviceKeys(binding,origin,hint,token);
  let hasRecords=false;
  const read:PasswordTransport=async op=>{
    if(op.action!=='list')throw expiredWriter();
    checkWriter(proof,binding,hint);
    const result=await send(op) as {records:WebPasswordRecord[];status?:WebPasswordStatus};
    // An older brain does not include a verifier in its list reply. Fail
    // closed on a mismatched or malformed verifier, even for an empty site.
    const current=Object.hasOwn(result,'status')?result.status:await send({action:'status'});
    checkWriter(proof,binding,current as WebPasswordStatus);
    checkWriter(proof,binding,hint);
    hasRecords=!!result.records?.length;
    return result;
  };
  const site=await (await collections(proof.binding,scopedTransport(proof,read),keys)).website(origin);
  const rows=await site.list({skipLegacy:true});
  return {rows,hasRecords,readCurrent:site.readCurrent};
}

/** Use only with a grant restored by the trusted browser. No master AES key,
 * recovery capability, personal collection or arbitrary origin is exposed. */
export async function openDeviceWebsite(binding:PasswordBinding,origin:string,status:WebPasswordStatus,token:string,send:PasswordTransport){
  const {proof,keys}=await websiteDeviceKeys(binding,origin,status,token);
  const verify=async()=>{
    checkWriter(proof,binding,await send({action:'status'}) as WebPasswordStatus);
    checkWriter(proof,binding,status);
  };
  await verify();
  const guarded:PasswordTransport=async op=>{
    checkWriter(proof,binding,status);
    if(op.action!=='list')await verify();
    const result=await send(op);
    checkWriter(proof,binding,status);
    if(op.action==='put'&&(result as {saved?:boolean})?.saved!==true)throw Error('主机尚未确认保存，请重新打开核对。');
    return result;
  };
  return (await collections(proof.binding,scopedTransport(proof,guarded),keys)).website(origin);
}

type Insert=Extract<WebPasswordOperation,{action:'put'}>;
async function encryptedInsert(key:CryptoKey,site:string,id:string,prefix:string[],value:WebsiteLogin|string):Promise<Insert>{
  const next=crypto.randomUUID(),bytes=utf8.encode(JSON.stringify(value));
  try{
    if(bytes.length>4592)throw Error('网站账号内容太长，请缩短后保存。');
    const box=await encryptBox(key,bytes,context(...prefix,id,next));
    return {action:'put',site,id,revision:null,next,box};
  }finally{bytes.fill(0);}
}

// Retain only ciphertext and the public proof while waiting for the click.
// Null revisions are insert-only, including when another device wins a race.
function confirmInsert(proof:WriterProof,binding:PasswordBinding,inserts:Insert[],send:PasswordTransport){
  let used=false;
  return async()=>{
    if(used)throw Error('本次保存已处理，请重新核对。');
    used=true;
    for(const insert of inserts){
      checkWriter(proof,binding,await send({action:'status'}) as WebPasswordStatus);
      const result=await send(insert) as {saved?:boolean};
      if(result?.saved!==true)throw Error('主机尚未确认保存，请重新打开核对。');
    }
  };
}

export async function prepareWebsiteSave(writer:WebsiteWriter,binding:PasswordBinding,origin:string,status:WebPasswordStatus,login:WebsiteLogin,send:PasswordTransport)
:Promise<{action:'save'|'unlock';commit:()=>Promise<void>}>{
  if(!writers.has(writer))throw expiredWriter();
  checkWriter(writer,binding,status);
  send=scopedTransport(writer,send);
  if(!origin||origin!==websiteOrigin(origin))throw Error('请打开使用 HTTPS 的网站登录页。');
  const value=validateLogin(login),scope=[writer.binding.accountId,writer.binding.brainId],sign=signer(writer.hmac,scope);
  const site=await sign(origin,'site'),id=await sign(origin,'user',value.username);
  async function lookup(site:string,id:string){
    const {records}=await send({action:'list',site}) as {records:WebPasswordRecord[]};
    if(!Array.isArray(records)||records.length>40||records.some(r=>!r||typeof r.id!=='string'||!/^[0-9a-f]{64}$/.test(r.id)))
      throw Error('主机密码目录无效。');
    return {exists:records.some(r=>r.id===id),full:records.length===40};
  }
  const existing=await lookup(site,id);
  // Aliases live inside login ciphertext. An update must reopen the full picker
  // to verify the current revision and keep the alias the owner chose.
  if(existing.exists)return {action:'unlock',async commit(){throw Error('此账号已经存在，请解锁后核对并确认更新。');}};
  if(existing.full)throw Error('本站账号已满，请先移除一个账号。');
  const prefix=collectionPrefix('origins'),directory=await sign(...prefix,'site'),bookmark=await sign(...prefix,'id',origin);
  const index=await lookup(directory,bookmark),inserts:Insert[]=[];
  if(!index.exists&&!index.full)inserts.push(await encryptedInsert(writer.aes,directory,bookmark,[...scope,...prefix],origin));
  inserts.push(await encryptedInsert(writer.aes,site,id,[...scope,origin,'login'],value));
  const {binding:owner,salt,check,wrapped}=writer;
  checkWriter(writer,binding,status);
  return {action:'save',commit:confirmInsert({binding:owner,salt,check,wrapped},binding,inserts,send)};
}

export async function openPasswordStore(binding:PasswordBinding,status:WebPasswordStatus,phrase:PersonalUnlock,send:PasswordTransport){
  const {proof,raw,websiteSalt,send:guarded}=await unlockedMaterial(binding,status,phrase,send);
  let keys:Awaited<ReturnType<typeof importMaterial>>,web:CryptoKey;
  try{
    const secret=await websiteSecret(raw,proof.binding,websiteSalt);
    try{web=await crypto.subtle.importKey('raw',secret,'AES-GCM',false,['encrypt','decrypt']);}
    finally{secret.fill(0);}
    keys=await importMaterial(raw);
  }finally{raw.fill(0);}
  checkWriter(proof,binding,await guarded({action:'status'}) as WebPasswordStatus);
  const {website,origins,personal,agentOwner,models}=await collections(proof.binding,scopedTransport(proof,guarded),{aes:web,hmac:keys.hmac},keys.aes);
  return {website,origins,personal:await personal(),agentOwner:await agentOwner(),models:await models()};
}

class LegacyLoginError extends Error{
  readonly code='legacy';
  constructor(){super('请用密码库口令核对此账号。');}
}
async function collections(binding:PasswordBinding,send:PasswordTransport,web:{aes:CryptoKey;hmac:CryptoKey},master?:CryptoKey){
  const scope=[binding.accountId,binding.brainId],sign=signer(web.hmac,scope);
  async function decryptWebsite(box:PasswordBox,aad:Uint8Array<ArrayBuffer>){
    try{return {bytes:await decryptBox(web.aes,box,aad),legacy:false};}
    catch{
      // No version bit exists in the legacy wire format. If a website key
      // cannot authenticate the record, only a full unlock can distinguish a
      // legacy record from a damaged one. Never treat it as a missing login.
      if(!master)throw new LegacyLoginError();
      return {bytes:await decryptBox(master,box,aad),legacy:true};
    }
  }

  // These collections cannot be addressed by an HTTPS origin. Their keys and
  // revisions are authenticated separately from the original login boxes.
  async function collection(kind:'origins'|'personal'|'agent-owner'|'model-keys'){
    const aes=kind==='origins'?web.aes:master;
    if(!aes)throw expiredWriter();
    const prefix=collectionPrefix(kind),site=await sign(...prefix,'site');
    const key=(value:string)=>sign(...prefix,'id',value);
    const aad=(id:string,revision:string)=>context(...scope,...prefix,id,revision);
    return {
      key,
      async list(){
        const {records}=await send({action:'list',site}) as {records:WebPasswordRecord[]};
        if(!Array.isArray(records)||records.length>40)throw Error('个人目录无效。');
        return records;
      },
      async read(row:WebPasswordRecord):Promise<unknown>{
        const data=aad(row.id,row.revision);
        const bytes=kind==='origins'?(await decryptWebsite(row.box,data)).bytes:await decryptBox(aes,row.box,data);
        try{return JSON.parse(decode.decode(bytes));}finally{bytes.fill(0);}
      },
      async put(id:string,value:unknown,revision:string|null=null){
        const next=crypto.randomUUID(),bytes=utf8.encode(JSON.stringify(value));
        try{
          if(bytes.length>4592)throw Error('条目太长，请缩短后保存。');
          const box=await encryptBox(aes,bytes,aad(id,next));
          await send({action:'put',site,id,revision,next,box});
        }finally{bytes.fill(0);}
      },
      async remove({id,revision}:Pick<WebPasswordRecord,'id'|'revision'>){
        await send({action:'remove',site,id,revision});
      },
    };
  }
  const origins=await collection('origins');
  async function website(origin:string){
    if(origin!==websiteOrigin(origin))throw Error('请打开使用 HTTPS 的网站登录页。');
    const tag=(...parts:string[])=>sign(origin,...parts);
    const bookmark=await origins.key(origin);
    let index:WebPasswordRecord[]|undefined;
    async function remember(required=true){
      index??=await origins.list();
      if(index.some(r=>r.id===bookmark))return;
      // A full directory must never block an existing web login.
      if(index.length>=40){
        if(required)throw Error('网站目录已满，请先移除一个网站。');
        return;
      }
      await origins.put(bookmark,origin);
      index=undefined;
    }
    const site=await tag('site'),recordContext=(id:string,revision:string)=>context(...scope,origin,'login',id,revision);
    function aliasName(value:unknown):string|undefined{
      if(value===undefined)return;
      if(typeof value!=='string'||value.length>48||/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(value))throw Error('网站账号别名最多 48 个字符，不能包含控制字符。');
      return value.trim()||undefined;
    }
    async function records(){
      const {records}=await send({action:'list',site}) as {records:WebPasswordRecord[]};
      if(!Array.isArray(records)||records.length>40)throw Error('主机密码目录无效。');
      return records;
    }
    // The optional alias lives only inside the existing authenticated login box.
    // It never changes the username index or enters the browser fill payload.
    async function entry(record:WebPasswordRecord){
      const {bytes,legacy}=await decryptWebsite(record.box,recordContext(record.id,record.revision));
      try{
        const value=JSON.parse(decode.decode(bytes)),login=validateLogin(value);
        if(await tag('user',login.username)!==record.id)throw Error('网站账号不匹配。');
        return {login,alias:aliasName(value.alias),legacy};
      }finally{bytes.fill(0);}
    }
    async function summary(r:WebPasswordRecord):Promise<SavedWebsiteLogin>{
      const {login,alias}=await entry(r);
      return {id:r.id,revision:r.revision,box:r.box,username:login.username,...(alias?{alias}:{})};
    }
    const current=async({id,revision}:WebPasswordRecord)=>(await records()).find(r=>r.id===id&&r.revision===revision);
    async function confirmed(record:WebPasswordRecord){
      const row=await current(record);
      if(!row)throw Object.assign(Error('密码库记录已更新，请刷新。'),{status:409});
      return row;
    }
    // Device operations authenticate the actual revision, even if the caller
    // supplied a different box alongside a valid record ID and revision.
    const read=async(record:WebPasswordRecord):Promise<WebsiteLogin>=>(await entry(master?record:await confirmed(record))).login;
    async function save(input:WebsiteLogin,previous:SavedWebsiteLogin[],alias?:string){
      const login=validateLogin(input),id=await tag('user',login.username),previousRow=previous.find(r=>r.id===id);
      const old=previousRow&&!master?await summary(await confirmed(previousRow)):previousRow;
      const name=aliasName(alias??old?.alias),next=crypto.randomUUID();
      await remember(false);
      const bytes=utf8.encode(JSON.stringify({...login,alias:name}));let box:PasswordBox;
      try{
        if(bytes.length>4592)throw Error('网站账号内容太长，请缩短后保存。');
        box=await encryptBox(web.aes,bytes,recordContext(id,next));
      }finally{bytes.fill(0);}
      await send({action:'put',site,id,revision:old?.revision??null,next,box});
    }
    return {
      async list(options?:{skipLegacy?:boolean;skipIndex?:boolean}):Promise<SavedWebsiteLogin[]>{
        const rows=await records();
        if(master&&!options?.skipIndex)index=await origins.list();
        const values=(await Promise.all(rows.map(async r=>{
          try{return await summary(r);}
          catch(error){if(options?.skipLegacy&&error instanceof LegacyLoginError)return;throw error;}
        }))).filter(row=>row!==undefined);
        return values.sort((a,b)=>(a.alias||a.username).localeCompare(b.alias||b.username)||a.username.localeCompare(b.username));
      },
      async match(username:string):Promise<SavedWebsiteLogin|undefined>{
        const id=await tag('user',username),row=(await records()).find(r=>r.id===id);
        return row?summary(row):undefined;
      },
      read,remember,save,
      async readCurrent(record:SavedWebsiteLogin):Promise<WebsiteLogin|null>{
        const match=await current(record);
        return match?(await entry(match)).login:null;
      },
      // Caller requests this only after the owner approves a migration.
      async upgrade(record:SavedWebsiteLogin){
        if(!master)throw new LegacyLoginError();
        const match=await confirmed(record);
        const {login,alias,legacy}=await entry(match);
        if(legacy)await save(login,[{...match,username:login.username,alias}]);
      },
      async rename(record:SavedWebsiteLogin,alias:string){
        await save(await read(record),[record],alias);
      },
      async remove(record:SavedWebsiteLogin){
        const row=master?record:await summary(await confirmed(record));
        await send({action:'remove',site,id:row.id,revision:row.revision});
      },
    };
  }
  return {website,origins,personal:()=>collection('personal'),agentOwner:()=>collection('agent-owner'),models:()=>collection('model-keys')};
}

export async function openWebsitePasswords(binding:PasswordBinding,origin:string,status:WebPasswordStatus,phrase:string,send:PasswordTransport){
  if(origin!==websiteOrigin(origin))throw Error('请打开使用 HTTPS 的网站登录页。');
  return (await openPasswordStore(binding,status,phrase,send)).website(origin);
}
