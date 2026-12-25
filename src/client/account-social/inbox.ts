import {uiText} from '../language';
import type {SocialHistory,SocialMessage,SocialSnapshot} from '../../shared/account-social';
import {archivePage} from '../../shared/account-inbox';
import type {InboxJob,InboxPage,InboxPost,InboxReceipt,InboxRoster} from '../../shared/account-inbox';
import {decryptPost,encryptPost,wrapFor,wrapDevice} from '../../shared/inbox-crypto';
import {InboxVault} from './inbox-vault';
import {SocialError,socialFetch,socialPath} from './client';

export class InboxClient{
 readonly vault:InboxVault;
 private key?:CryptoKey;
 private running?:Promise<void>;
 private again=false;
 private closed=false;
 private csrf='';
 private keyId='';
 private extra=false;
 get secondary(){return this.extra;}
 private copies?:Promise<void>;
 constructor(readonly account:string){this.vault=new InboxVault(account);}
 close(){this.closed=true;this.vault.close();}
 private call<T>(path:string,body?:unknown){
  if(this.closed)throw Error('账号已切换。');
  return socialFetch<T>(socialPath+'/inbox/'+path+(path.includes('?')?'&':'?')+'account='+this.account,{body,csrf:this.csrf});
 }
 private async prepare(registered:string|null,device?:string|null){
  if(this.key&&!this.extra&&(!registered||registered===this.keyId))return;
  if(registered&&device!==undefined&&!(await this.vault.hasPrimary(registered))){
   if(this.extra&&device===this.keyId)return;
   const endpoint=await this.vault.identity(null,true);
   if(device!==endpoint.publicKey.keyId)await this.call('device',endpoint.publicKey);
   this.key=endpoint.privateKey;this.keyId=endpoint.publicKey.keyId;
   this.extra=true;this.vault.useDevice(this.keyId);
   return;
  }
  const id=await this.vault.identity(registered);
  if(!registered){
   try{await this.call('key',id.publicKey);}
   catch(e){
    if(device===undefined||!(e instanceof SocialError&&e.status===409))throw e;
    // Concurrent first sign-ins: keep the winner as the account's original identity.
    const fresh=await socialFetch<SocialSnapshot>(socialPath+'/state?inbox=2');
    if(fresh.me.id!==this.account||!fresh.inbox?.keyId)throw e;
    await this.prepare(fresh.inbox.keyId,fresh.inbox.deviceKeyId);return;
   }
  }
  this.extra=false;this.vault.useDevice('');
  this.key=id.privateKey;this.keyId=id.publicKey.keyId;
 }
 private selector(prefix='?'){return this.extra?prefix+'device='+this.keyId:'';}
 private async rewrap(){
  const key=this.key!,keyId=this.keyId;
  for(let batch=0;batch<4&&!this.closed&&key===this.key;batch++){
   const rows=await this.call<Array<InboxJob&{event:number}>>('device-jobs'+this.selector());
   const ready=[];
   for(const {event,item,key:target} of rows){
    if(item.wrap.keyId!==keyId||item.wrap.recipientId!==this.account)continue;
    try{ready.push({event,wrap:await wrapDevice(item,key,target)});}catch{/* Damaged items cannot block new messages. */}
   }
   if(!ready.length)return;
   await this.call('device-wraps',ready);
   if(rows.length<20)return;
  }
 }
 private async completeDeferred(){
  const jobs=await this.call<InboxJob[]>('deferred'+this.selector());
  for(const job of jobs){
   if(job.item.message.authorId!==this.account||job.item.wrap.recipientId!==this.account||
      job.item.wrap.keyId!==this.keyId)continue;
   try{await this.call('complete',{seq:job.item.message.seq,wrap:await wrapFor(job.item,this.key!,job.key)});}
   catch(e){if(!(e instanceof SocialError&&e.status===409))throw e;}
  }
  return jobs.length;
 }
 async start(hint:string,csrf:string){
  this.csrf=csrf;
  await this.prepare(hint==='enroll'?null:hint);
  if(hint==='enroll')return;
  for(let batch=0;batch<4&&!this.closed;batch++){
   if(await this.completeDeferred()<20)break;
  }
 }
 async sync(state:SocialSnapshot,csrf:string){
  if(state.me.id!==this.account||!state.inbox)throw Error('账号已改变。');
  this.csrf=csrf;
  const {keyId:registered,deviceKeyId,deviceJobs}=state.inbox;
  if(this.running){this.again=true;return this.running;}
  this.running=(async()=>{
   await this.prepare(registered,deviceKeyId);
   do{
    this.again=false;
    let cp=await this.vault.checkpoint();
    while(!this.closed){
     if(cp.events.length){
      try{await this.call('ack',{events:cp.events});}
      catch(e){if(!(e instanceof SocialError&&e.status===403))throw e;}
      cp={...cp,events:[]};await this.vault.save([],cp);
     }
     const page=await this.call<InboxPage>('sync?after='+cp.cursor+this.selector('&'));
     if(!page.items.length&&cp.cursor===page.cursor)break;
     const valid=[],gaps=new Set([...cp.gaps,...page.gaps]);
     for(const item of page.items){
      try{
       if(item.wrap.recipientId!==this.account||item.wrap.keyId!==this.keyId)throw Error();
       await decryptPost(item,this.key!);valid.push(item);
      }catch{gaps.add(item.message.threadId);}
     }
     cp={cursor:page.cursor,events:valid.map(i=>i.event),gaps:[...gaps]};
     await this.vault.save(valid,cp);
     if(!page.more){
      if(cp.events.length){await this.call('ack',{events:cp.events});await this.vault.save([],{...cp,events:[]});}
      break;
     }
    }
    await this.completeDeferred();
    // Replay runs outside the send/receive path. A committed copy invalidates the
    // existing social snapshot via the same account socket.
    if(deviceJobs&&!this.copies)this.copies=this.rewrap().catch(()=>{}).finally(()=>{this.copies=undefined;});
   }while(this.again&&!this.closed);
  })().finally(()=>{this.running=undefined;});
  return this.running;
 }
 async send(thread:string,message:{id:string;text:string}){
  if(!this.key)throw Error('请先启用账号收信。');
  const name='send:'+thread+':'+message.id;
  let packet=await this.vault.get<InboxPost>(name);
  if(!packet){
   const roster=await this.call<InboxRoster>(thread+'/roster?multi=1');
   if(!roster.keys.some(k=>k.accountId!==this.account)&&!roster.canQueue)throw Error('对方尚未启用账号收信，请对方打开新版邻里会馆。草稿已保留。');
   if(roster.missing.length&&!roster.canQueue&&!window.confirm(roster.missing.length===1?uiText('有 1 位成员尚未启用加密。先发给其他成员，在 3 天内由你的在线设备补发？'):uiText('有 {0} 位成员尚未启用加密。先发给其他成员，在 3 天内由你的在线设备补发？',roster.missing.length)))throw Error(uiText('未发送，草稿已保留。'));
   if(!roster.keys.some(k=>k.accountId===this.account&&k.keyId===this.keyId))throw Error('账号密钥不匹配。');
   packet=await encryptPost({...message,threadId:thread,authorId:this.account},roster);
   await this.vault.put(name,packet);
  }
  let receipt:InboxReceipt;
  try{receipt=await this.call<InboxReceipt>(thread+'/envelopes',packet);}
  catch(e){
   if(e instanceof SocialError&&e.status<500){
    if(e.code==='INBOX_ROSTER_CHANGED')await this.vault.put(name,undefined);
    throw e;
   }
   try{receipt=await this.call<InboxReceipt>(thread+'/receipt/'+message.id);}
   catch{throw Error('发送结果尚未确认，重试将使用同一消息编号。');}
  }
  await this.vault.put(name,undefined);
  return receipt;
 }
 receipts(thread:string,from:number){return this.call<InboxReceipt[]>(thread+'/receipts?from='+from);}
 async loadArchive(thread:string,joined:number,before:number){
  if(!this.key)throw Error('请先从可信设备导入收信备份。');
  const page=archivePage.parse(await this.call(thread+'/history?before='+before));
  const messages:SocialMessage[]=[];
  for(const row of page.items){
   if(row.wrap.recipientId!==this.account||row.wrap.keyId!==this.keyId||row.message.threadId!==thread||
      row.message.seq<joined||row.message.seq>=before)throw Error('归档消息身份不匹配。');
   messages.push(await decryptPost(row,this.key));
  }
  if(this.closed)throw Error('账号已改变。');
  await this.vault.saveArchive(page.items);
  return {messages,more:page.more};
 }
 async history(thread:string,joined:number,before=Number.MAX_SAFE_INTEGER):Promise<SocialHistory>{
  if(!this.key)throw Error('请先从可信设备导入收信备份。');
  const rows=await this.vault.page(thread,joined,before);
  const messages:SocialMessage[]=await Promise.all(rows.slice(0,50).reverse().map(row=>decryptPost(row,this.key!)));
  return {messages,hasMore:rows.length>50};
 }
}
