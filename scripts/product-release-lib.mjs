import {createHash,createPrivateKey,createPublicKey,sign,verify} from 'node:crypto';
import {constants,openSync,closeSync,fstatSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {z} from 'zod';
import {releaseSchema,verifyDirectory} from './release-lib.mjs';

const sha256=z.string().regex(/^[a-f0-9]{64}$/);
const capability=z.string().regex(/^[a-z][a-z0-9._:-]{0,63}$/);
const capabilities=z.array(capability).max(32).refine(values=>new Set(values).size===values.length);
const origin=z.string().max(300).refine(value=>{try{return value.startsWith('https://')&&new URL(value).origin===value;}catch{return false;}});
const fields={release:releaseSchema,origin,clientInventorySha256:sha256,requiredCapabilities:capabilities};
const productSchema=z.object({format:z.literal(1),application:z.literal('mac-butler'),...fields,hostApi:z.object({min:z.literal(1),max:z.literal(1)}).strict()}).strict();
const inputSchema=z.object(fields).strict();
const envelopeSchema=z.object({format:z.literal(1),keyId:sha256,payload:z.string().min(1).max(32768).regex(/^[A-Za-z0-9_-]+$/),signature:z.string().length(86).regex(/^[A-Za-z0-9_-]+$/)}).strict();
const expectedSchema=z.object({buildId:z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/),channel:z.enum(['development','stable']),origin,hostApiVersion:z.number().int().positive(),capabilities:z.array(capability).max(128)}).partial().strict();
const prefix=Buffer.from('mac-butler-product-release-v1\n');
const fail=()=>new Error('Invalid or untrusted product release');

function publicKey(pem){
 // createPublicKey accepts private PEM too. Reject it explicitly so package
 // trust inputs can never accidentally ship a signing credential.
 if(typeof pem!=='string'||pem.length>4096||!/^-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/=\r\n]+-----END PUBLIC KEY-----\r?\n?$/.test(pem))throw fail();
 const key=createPublicKey(pem);if(key.asymmetricKeyType!=='ed25519')throw fail();return key;
}
export function productKeyId(pem){return createHash('sha256').update(publicKey(pem).export({type:'spki',format:'der'})).digest('hex');}
function decode(value){const bytes=Buffer.from(value,'base64url');if(bytes.toString('base64url')!==value)throw fail();return bytes;}
function checkExpected(product,value){
 const expected=expectedSchema.parse(value??{});
 if(expected.buildId!==undefined&&product.release.buildId!==expected.buildId||expected.channel!==undefined&&product.release.channel!==expected.channel||expected.origin!==undefined&&product.origin!==expected.origin)throw fail();
 if(expected.hostApiVersion!==undefined&&(expected.hostApiVersion<product.hostApi.min||expected.hostApiVersion>product.hostApi.max))throw fail();
 if(expected.capabilities&&product.requiredCapabilities.some(name=>!expected.capabilities.includes(name)))throw fail();
}
export function createProductRelease(input,privatePem){
 const parsed=inputSchema.parse(input),key=createPrivateKey(privatePem);
 if(key.asymmetricKeyType!=='ed25519')throw fail();
 const product=productSchema.parse({format:1,application:'mac-butler',...parsed,hostApi:{min:1,max:1}});
 const bytes=Buffer.from(JSON.stringify(product)),pem=createPublicKey(key).export({type:'spki',format:'pem'}).toString();
 return {format:1,keyId:productKeyId(pem),payload:bytes.toString('base64url'),signature:sign(null,Buffer.concat([prefix,bytes]),key).toString('base64url')};
}
export function verifyProductRelease(input,trustedKeys,expected){
 const envelope=envelopeSchema.parse(input);
 if(!trustedKeys||!Object.hasOwn(trustedKeys,envelope.keyId))throw fail();
 const pem=trustedKeys[envelope.keyId];if(productKeyId(pem)!==envelope.keyId)throw fail();
 const bytes=decode(envelope.payload),signature=decode(envelope.signature);
 if(bytes.length>16384||signature.length!==64||!verify(null,Buffer.concat([prefix,bytes]),publicKey(pem),signature))throw fail();
 const product=productSchema.parse(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)));
 checkExpected(product,expected);return product;
}
/** Bounded no-follow reads shared by signing, publication and installed launch. */
export function readProductText(path,{maxBytes=32768,privateFile=false}={}){
 const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{
  const stat=fstatSync(fd);
  if(!stat.isFile()||stat.nlink!==1||stat.size>maxBytes||privateFile&&((stat.mode&0o077)!==0||process.getuid&&stat.uid!==process.getuid()))throw Error('Invalid product configuration file');
  return readFileSync(fd,'utf8');
 }finally{closeSync(fd);}
}
export function inventoryDigest(directory){
 const bytes=readProductText(join(directory,'release-files.json'),{maxBytes:16*1024*1024});
 const actual=verifyDirectory(directory);
 if(JSON.stringify(actual)!==JSON.stringify(JSON.parse(bytes)))throw Error('Client inventory changed during validation');
 return createHash('sha256').update(bytes).digest('hex');
}
