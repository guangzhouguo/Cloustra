import {generateKeyPairSync,privateDecrypt,constants,randomUUID,type KeyObject} from 'node:crypto';
import {z} from 'zod';
import type {HostScreenChallenge,HostScreenEnvelope,HostScreenAction,HostScreenNative,HostScreenStatus,HostScreenPurpose} from '../../shared/host-screen.js';
const envelope=z.object({challengeId:z.string().uuid(),ciphertext:z.string().regex(/^[A-Za-z0-9+/]{342}==$/)}).strict();
const failed=(message:string,status=409)=>Object.assign(Error(message),{status});
export type HostPasswordChange=(work:()=>Promise<HostScreenStatus>)=>Promise<HostScreenStatus>;
export class HostScreenService {
 private challenges=new Map<string,{owner:string;expiresAt:number;purpose:HostScreenPurpose}>();
 private keys:{privateKey:KeyObject;publicKey:string}|undefined;
 private busy=false;
 private lastAttempt:number|undefined;
 private attempts:number[]=[];
 constructor(private options:{native:HostScreenNative;now?:()=>number}){}
 private now(){return (this.options.now??Date.now)();}
 status(){return this.options.native.inspect();}
 async challenge(owner:string,purpose:HostScreenPurpose='unlock'):Promise<HostScreenChallenge>{
  if(this.options.native.lockOnly)throw failed('请在主机系统登录界面解锁。');
  const now=this.now();for(const [id,c] of this.challenges)if(c.expiresAt<=now||c.owner===owner)this.challenges.delete(id);
  if(this.challenges.size>=32)throw failed('解锁请求较多，请稍后再试。',429);
  if(!this.keys){const pair=generateKeyPairSync('rsa',{modulusLength:2048});this.keys={privateKey:pair.privateKey,publicKey:pair.publicKey.export({type:'spki',format:'pem'}).toString()};}
  const id=randomUUID(),expiresAt=now+60000;this.challenges.set(id,{owner,expiresAt,purpose});return{id,publicKey:this.keys.publicKey,expiresAt};
 }
 async action(action:HostScreenAction,authorize:()=>void):Promise<HostScreenStatus>{
  if(this.options.native.lockOnly&&action!=='lock')throw failed('当前系统只允许锁定主机。');
  if(this.busy)throw failed('主机操作进行中，请先核对状态。');
  this.busy=true;
  try{
   authorize();const before=await this.status();authorize();
   if(action==='lock'&&before.state==='locked')return before;
   if(action==='lock'&&!before.canLock)throw failed(before.detail);
   let result:HostScreenStatus;try{result=await this.options.native.run(action);}catch{throw failed('主机操作未完成，请重新读取状态。');}
   authorize();if(action==='lock'&&result.state!=='locked')throw failed('尚未确认主机已锁屏，请刷新状态。');return result;
  }finally{this.busy=false;}
 }
 async unlock(owner:string,input:unknown,authorize:()=>void):Promise<HostScreenStatus>{
  return this.credential(owner,input,authorize,'unlock');
 }
 async remember(owner:string,input:unknown,authorize:()=>void,changePassword?:HostPasswordChange):Promise<HostScreenStatus>{
  return this.credential(owner,input,authorize,'remember',changePassword);
 }
 private beginAttempt(){
  if(this.busy)throw failed('主机操作进行中，请先核对状态。');
  const now=this.now();this.attempts=this.attempts.filter(at=>now-at<60000);
  if(this.lastAttempt!==undefined&&now-this.lastAttempt<5000||this.attempts.length>=3)throw failed('解锁尝试过于频繁，请稍后重试。',429);
  this.busy=true;this.lastAttempt=now;this.attempts.push(now);
 }
 private async confirmedUnlocked(result:HostScreenStatus,authorize:()=>void):Promise<HostScreenStatus>{
  authorize();
  // The login process can complete while its final snapshot still says locked.
  // Reconcile with one fresh process/read; never submit the password again.
  if(result.state!=='unlocked'){result=await this.status();authorize();}
  if(result.state!=='unlocked')throw failed('Mac 仍处于锁屏状态，请核对系统权限和保存的密码。');
  return result;
 }
 async quickUnlock(authorize:()=>void):Promise<HostScreenStatus>{
  if(this.options.native.lockOnly)throw failed('请在主机系统登录界面解锁。');
  this.beginAttempt();
  const wakeDeadline=this.now()+6000;
  const notReady=()=>failed('屏幕唤醒后，系统安全密码框仍未就绪。尚未提交密码，请重新核对主机状态。');
  try{
   authorize();const before=await this.status();authorize();
   if(before.state==='unlocked')return before;
   if(before.state!=='locked'||!before.accessibility)throw failed(before.detail);
   if(!before.quickUnlockConfigured)throw failed('请先在 Mac 本机保存一键解锁密码。');
   if(!before.canUnlock){
    let prepared=false;
    // The first non-text wake can be consumed by display sleep. Let the
    // presentation settle before another wake reveals the login field. Keep
    // the already-authorized native helper unchanged; never retry its password
    // action, and never use a stale/foreign session as a wake target.
    for(let wake=0;wake<3&&!prepared;wake++){
     authorize();if(this.now()>=wakeDeadline)throw notReady();
     try{await this.options.native.run('wake');}catch{throw failed('尚未唤醒登录界面，请重新核对主机状态。');}
     for(let poll=0;poll<3;poll++){
      authorize();const ready=await this.status();authorize();
      if(ready.state==='unlocked')return ready;
      if(ready.state!=='locked'||!ready.accessibility)throw failed(ready.detail);
      if(!ready.quickUnlockConfigured)throw failed('主机钥匙串凭据当前不可用，尚未提交密码。');
      if(this.now()>=wakeDeadline)throw notReady();
      if(ready.canUnlock){prepared=true;break;}
      await new Promise(resolve=>setTimeout(resolve,250));
     }
    }
    if(!prepared)throw notReady();
   }
   authorize();if(this.now()>=wakeDeadline)throw notReady();
   let result:HostScreenStatus;
   try{result=await this.options.native.run('quick-unlock');}catch{throw failed('一键解锁未完成。请检查 Mac 辅助功能、钥匙串访问及登录界面；不会自动重试密码。');}
   return await this.confirmedUnlocked(result,authorize);
  }finally{this.busy=false;}
 }
 private async credential(owner:string,input:unknown,authorize:()=>void,purpose:HostScreenPurpose,changePassword?:HostPasswordChange):Promise<HostScreenStatus>{
  const body=envelope.parse(input) as HostScreenEnvelope,c=this.challenges.get(body.challengeId);
  if(!c||c.owner!==owner||c.purpose!==purpose||c.expiresAt<=this.now())throw failed('密码操作授权已过期、用途不符或不属于此设备，请重新提交。');
  // Consume before any asynchronous work: a lost reply must not type twice.
  this.challenges.delete(body.challengeId);
  this.beginAttempt();let clear:Buffer|undefined;
  try{
   authorize();const before=await this.status();authorize();
   if(purpose==='unlock'?(before.state!=='locked'||!before.canUnlock):before.state!=='unlocked')throw failed(before.detail||'主机当前不能进行此密码操作。');
   try{clear=privateDecrypt({key:this.keys!.privateKey,padding:constants.RSA_PKCS1_OAEP_PADDING,oaepHash:'sha256'},Buffer.from(body.ciphertext,'base64'));}catch{throw failed('解锁请求无效，请重新提交。',400);}
   if(!clear.length||clear.length>128||/[\u0000-\u001f\u007f]/u.test(clear.toString('utf8'))||!Buffer.from(clear.toString('utf8')).equals(clear))throw failed('密码格式不支持，请使用 128 字节以内的 Mac 登录密码。',400);
   // An invalid challenge or malformed envelope must not revoke an existing
   // grant. Once the native save begins, even an uncertain result revokes it.
   authorize();
   const run=async()=>{
    try{return await this.options.native.run(purpose,clear!.toString('utf8'));}
    catch{throw failed(purpose==='remember'?'未确认密码保存结果。请核对当前 Mac 用户的密码及本机钥匙串访问。':'未完成解锁。请检查 Mac 密码、系统辅助功能权限及登录界面状态。');}
   };
   const result=await (changePassword?changePassword(run):run());
   if(purpose==='unlock')return await this.confirmedUnlocked(result,authorize);
   authorize();if(result.state!=='unlocked')throw failed('Mac 仍处于锁屏状态。请核对密码或登录界面后重试。');
   if(purpose==='remember'&&!result.quickUnlockConfigured)throw failed('尚未确认密码已保存到主机钥匙串。');
   return result;
  }finally{clear?.fill(0);this.busy=false;}
 }
}
