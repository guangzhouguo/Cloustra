import {brainCanonical,type BrainRoster} from '../../shared/brain-messages';
import {sealBrainMessage} from '../../shared/brain-message-crypto';
import {socialFetch,socialPath,SocialError} from './client';

/** Memory only. A network retry reuses the exact ciphertext and author message ID. */
export class EncryptedSocialSender {
 private pending=new Map<string,{fingerprint:string;packet:Promise<unknown>}>();
 private keys=new Map<string,string>();
 constructor(private accountId:string){}
 async send(threadId:string,message:{id:string;text:string},csrf:string){
  const fingerprint=brainCanonical(message);let pending=this.pending.get(threadId);
  if(!pending||pending.fingerprint!==fingerprint){
   const packet=socialFetch<BrainRoster>(socialPath+'/threads/'+threadId+'/recipients').then(async roster=>{
    if(roster.threadId!==threadId||!roster.keys.some(k=>k.accountId===this.accountId))throw Error('加密投递账号不匹配，请重新打开消息。');
    for(const key of roster.keys){const identity=brainCanonical(key),old=this.keys.get(key.accountId);if(old&&old!==identity)throw Error('好友的主机密钥已变化，请先核验，消息未发送。');this.keys.set(key.accountId,identity);}
    return {id:message.id,roster:roster.roster,envelopes:await Promise.all(roster.keys.map(key=>sealBrainMessage({...message,authorId:this.accountId,threadId},key,roster.roster)))};
   });pending={fingerprint,packet};this.pending.set(threadId,pending);
   // A failure before an envelope exists has nothing to retry; keep the UI draft.
   void packet.catch(()=>{if(this.pending.get(threadId)===pending)this.pending.delete(threadId);});
  }
  try{const result=await socialFetch(socialPath+'/threads/'+threadId+'/envelopes',{body:await pending.packet,csrf});this.pending.delete(threadId);return result;}
  catch(e){if(e instanceof SocialError&&e.code==='BRAIN_ROSTER_CHANGED')this.pending.delete(threadId);throw e;}
 }
}
