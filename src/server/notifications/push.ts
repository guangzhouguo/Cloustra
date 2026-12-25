import webpush from 'web-push';
import {ECDH} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync,chmodSync,openSync,closeSync} from 'node:fs';
import {join} from 'node:path';
import {z} from 'zod';
import {pushSubscriptionSchema,type PhonePushSubscription,type NotificationPayload} from '../../shared/notifications.js';
export function parsePushSubscription(input:unknown):PhonePushSubscription {
 const value=pushSubscriptionSchema.parse(input),url=new URL(value.endpoint);
 const allowed=url.hostname==='web.push.apple.com'||url.hostname==='fcm.googleapis.com'||url.hostname==='updates.push.services.mozilla.com';
 if(!allowed||url.protocol!=='https:'||url.username||url.password||url.port||url.hash||value.expirationTime!==null&&value.expirationTime<=Date.now())throw Object.assign(Error('通知订阅地址无效或已经过期，请重新开启通知。'),{status:400});
 for(const [key,size] of [['p256dh',65],['auth',16]] as const){const bytes=Buffer.from(value.keys[key],'base64url');if(bytes.length!==size||bytes.toString('base64url')!==value.keys[key])throw Object.assign(Error('通知加密参数无效。'),{status:400});}
 try{ECDH.convertKey(Buffer.from(value.keys.p256dh,'base64url'),'prime256v1');}catch{throw Object.assign(Error('通知加密参数无效。'),{status:400});}
 return value;
}
export type PushSender=(subscription:PhonePushSubscription,payload:NotificationPayload,topic:string)=>Promise<void>;
export function createPushSender(dataDir:string):{publicKey:string;send:PushSender}{
 const dir=join(dataDir,'notifications'),path=join(dir,'vapid.json');mkdirSync(dir,{recursive:true,mode:0o700});chmodSync(dir,0o700);
 const schema=z.object({publicKey:z.string().min(80).max(100),privateKey:z.string().min(40).max(50)}).strict();
 let keys:z.infer<typeof schema>;
 try{keys=schema.parse(JSON.parse(readFileSync(path,'utf8')));}catch(error){
  if((error as NodeJS.ErrnoException).code!=='ENOENT')throw Error('通知身份文件不可用，请在主机上修复；未重新生成身份。');
  keys=webpush.generateVAPIDKeys();const fd=openSync(path,'wx',0o600);try{writeFileSync(fd,JSON.stringify(keys));}finally{closeSync(fd);}
 }chmodSync(path,0o600);
 return {publicKey:keys.publicKey,send:async(subscription,payload,topic)=>{
  const validated=parsePushSubscription(subscription),body=JSON.stringify(payload);if(Buffer.byteLength(body)>3072)throw Error('通知内容超过限制。');
  await webpush.sendNotification(validated,body,{TTL:900,urgency:'normal',topic,timeout:10000,vapidDetails:{subject:'https://github.com/guangzhouguo/Cloustra',...keys}});
 }};
}
