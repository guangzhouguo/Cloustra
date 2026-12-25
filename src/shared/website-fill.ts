import {z} from 'zod';
import {passwordBox,websiteOrigin} from './web-passwords.js';
import {encryptBox,decryptBox,fromBase64,toBase64,validateLogin,type WebsiteLogin} from './web-password-crypto.js';
const uuid=z.string().uuid(),url=z.string().max(2048).refine(origin=>websiteOrigin(origin)===origin);
const pub=z.string().length(88).regex(/^[A-Za-z0-9+/]+={0,2}$/);
export const fillScope=z.object({tabId:uuid,documentId:uuid,leaseId:uuid,origin:url}).strict();
export const fillRequest=z.discriminatedUnion('action',[
  fillScope.extend({action:z.literal('prepare')}),
  fillScope.extend({action:z.literal('fill'),ticket:uuid,publicKey:pub,box:passwordBox}),
]);
export type FillRequest=z.infer<typeof fillRequest>;
export const fillOffer=z.object({ticket:uuid,publicKey:pub}).strict();
export type FillOffer=z.infer<typeof fillOffer>;
export type FillScope=z.infer<typeof fillScope>;
const aad=(scope:FillScope,ticket:string)=>new TextEncoder().encode(JSON.stringify(['cloustra-web-fill-v1',scope.tabId,scope.documentId,scope.leaseId,scope.origin,ticket]));
async function keyPair(){return crypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'},false,['deriveKey']);}
async function shared(privateKey:CryptoKey,peer:string){
  const publicKey=await crypto.subtle.importKey('raw',fromBase64(peer),{name:'ECDH',namedCurve:'P-256'},false,[]);
  return crypto.subtle.deriveKey({name:'ECDH',public:publicKey},privateKey,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
}
const exportPublic=async(key:CryptoKey)=>toBase64(new Uint8Array(await crypto.subtle.exportKey('raw',key)));
export async function createFormOffer(){
  const pair=await keyPair();
  return {offer:{ticket:crypto.randomUUID(),publicKey:await exportPublic(pair.publicKey)},privateKey:pair.privateKey};
}
export async function sealFormBytes(offer:FillOffer,bytes:Uint8Array<ArrayBuffer>,context:Uint8Array<ArrayBuffer>){
  try{
    fillOffer.parse(offer);
    const key=await keyPair();
    return {ticket:offer.ticket,publicKey:await exportPublic(key.publicKey),box:await encryptBox(await shared(key.privateKey,offer.publicKey),bytes,context)};
  }finally{bytes.fill(0);}
}
export async function openFormBytes(privateKey:CryptoKey,input:FillOffer & {box:z.infer<typeof passwordBox>},context:Uint8Array<ArrayBuffer>,scope?:'model-command'){
  return decryptBox(await shared(privateKey,input.publicKey),input.box,context,scope);
}
export async function sealWebsiteFill(scope:FillScope,offer:FillOffer,value:WebsiteLogin):Promise<FillRequest>{
  const bytes=new TextEncoder().encode(JSON.stringify(validateLogin(value)));
  return {...scope,action:'fill',...await sealFormBytes(offer,bytes,aad(scope,offer.ticket))};
}
export async function openWebsiteFill(privateKey:CryptoKey,input:Extract<FillRequest,{action:'fill'}>){
  const bytes=await openFormBytes(privateKey,input,aad(input,input.ticket));
  try{return validateLogin(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)));}
  finally{bytes.fill(0);}
}
