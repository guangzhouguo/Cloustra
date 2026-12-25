import {brainCanonical,brainContentSchema,brainEnvelopeSchema,brainKeySchema,brainPublicJwk,type BrainContent,type BrainEnvelope,type BrainKey} from './brain-messages.js';
const utf8=new TextEncoder();
const bytes=(s:string)=>Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
const b64=(a:ArrayBuffer|Uint8Array)=>btoa(String.fromCharCode(...new Uint8Array(a instanceof ArrayBuffer?a:a.buffer.slice(a.byteOffset,a.byteOffset+a.byteLength)))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const publicJwk=(j:JsonWebKey)=>brainPublicJwk.parse({kty:j.kty,crv:j.crv,x:j.x,y:j.y});
export async function brainKeyId(jwk:JsonWebKey){return b64(await crypto.subtle.digest('SHA-256',utf8.encode(brainCanonical(publicJwk(jwk)))));}
export async function createBrainKey(accountId:string,brainId:string):Promise<{publicKey:BrainKey;privateJwk:JsonWebKey}>{
 const keys=await crypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'},true,['deriveBits']);
 const jwk=publicJwk(await crypto.subtle.exportKey('jwk',keys.publicKey));
 return {publicKey:brainKeySchema.parse({version:1,accountId,brainId,keyId:await brainKeyId(jwk),jwk}),privateJwk:await crypto.subtle.exportKey('jwk',keys.privateKey)};
}
function header(e:BrainEnvelope){const {ciphertext:_,...h}=e;return h;}
export async function symmetric(privateKey:CryptoKey,jwk:JsonWebKey,salt:Uint8Array<ArrayBuffer>,context:Uint8Array<ArrayBuffer>){
 const peer=await crypto.subtle.importKey('jwk',jwk,{name:'ECDH',namedCurve:'P-256'},false,[]);
 const shared=await crypto.subtle.deriveBits({name:'ECDH',public:peer},privateKey,256);
 const hkdf=await crypto.subtle.importKey('raw',shared,'HKDF',false,['deriveKey']);
 return crypto.subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt,info:context},hkdf,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
}
export async function sealBrainMessage(input:BrainContent,keyInput:BrainKey,roster:string):Promise<BrainEnvelope>{
 const message=brainContentSchema.parse({id:input.id,authorId:input.authorId,threadId:input.threadId,text:input.text}),key=brainKeySchema.parse(keyInput);
 if(await brainKeyId(key.jwk)!==key.keyId)throw Error('主机公钥指纹不匹配。');
 const pair=await crypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'},true,['deriveBits']);
 const h={version:1 as const,id:message.id,authorId:message.authorId,threadId:message.threadId,recipientId:key.accountId,keyId:key.keyId,roster,ephemeral:publicJwk(await crypto.subtle.exportKey('jwk',pair.publicKey)),salt:b64(crypto.getRandomValues(new Uint8Array(32))),iv:b64(crypto.getRandomValues(new Uint8Array(12)))};
 const context=utf8.encode('cloustra-brain-message-v1\0'+brainCanonical(h));
 const aes=await symmetric(pair.privateKey,key.jwk,bytes(h.salt),context);
 return brainEnvelopeSchema.parse({...h,ciphertext:b64(await crypto.subtle.encrypt({name:'AES-GCM',iv:bytes(h.iv),additionalData:context,tagLength:128},aes,utf8.encode(brainCanonical(message))))});
}
export async function openBrainMessage(input:BrainEnvelope,privateJwk:JsonWebKey):Promise<BrainContent>{
 const e=brainEnvelopeSchema.parse(input);
 if(await brainKeyId(privateJwk)!==e.keyId)throw Error('主机密钥不匹配。');
 const privateKey=await crypto.subtle.importKey('jwk',privateJwk,{name:'ECDH',namedCurve:'P-256'},false,['deriveBits']);
 const context=utf8.encode('cloustra-brain-message-v1\0'+brainCanonical(header(e))),aes=await symmetric(privateKey,e.ephemeral,bytes(e.salt),context);
 const plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes(e.iv),additionalData:context,tagLength:128},aes,bytes(e.ciphertext));
 const content=brainContentSchema.parse(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(plain)));
 if(content.id!==e.id||content.authorId!==e.authorId||content.threadId!==e.threadId)throw Error('消息身份不匹配。');return content;
}
