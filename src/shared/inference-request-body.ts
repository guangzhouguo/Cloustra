import type {IncomingMessage} from 'node:http';
import {promisify} from 'node:util';
import {constants,zstdCompress,zstdDecompress} from 'node:zlib';

export const legacyInferenceBytes=8*1024*1024;
// A 20 MiB Codex image becomes ~27 MiB of base64 before the native tool catalog and history.
export const inferenceBodyBytes=32*1024*1024;
export const authenticatedInferenceBodyBytes=128*1024*1024;
export const localInferenceBodyBytes=authenticatedInferenceBodyBytes;
export const inferenceEnvelopeOverheadBytes=64*1024;
export const inferenceEnvelopeBytes=inferenceBodyBytes+inferenceEnvelopeOverheadBytes;
export class InferenceSizeError extends Error {
 readonly status=413;
 constructor(){super('推理请求体过大，超过当前来源支持的容量。');}
}
export const inferenceTooLarge=()=>new InferenceSizeError();
export const capacityRejectionCode='INFERENCE_BODY_REJECTED_BEFORE_DISPATCH';
export class InferenceCapacityRejected extends InferenceSizeError {}
const invalid=()=>Object.assign(Error('推理请求编码或格式无效。'),{status:400});
const compress=promisify(zstdCompress),decompress=promisify(zstdDecompress);

export async function readInferenceBytes(req:IncomingMessage,limit:number,allowZstd:boolean){
 const encoding=req.headers['content-encoding'];
 if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']??'')||encoding!==undefined&&(!allowZstd||encoding!=='zstd')){
  throw Object.assign(Error('推理请求需要支持的 JSON 编码。'),{status:415});
 }
 if(Number(req.headers['content-length'])>limit)throw inferenceTooLarge();
 const chunks:Buffer[]=[];let length=0;
 for await(const chunk of req.iterator({destroyOnReturn:false})){
  length+=chunk.length;if(length>limit){req.resume();throw inferenceTooLarge();}chunks.push(chunk);
 }
 const bytes=Buffer.concat(chunks,length);
 if(!encoding)return bytes;
 try{return await decompress(bytes,{maxOutputLength:limit,params:{[constants.ZSTD_d_windowLogMax]:26}});}
 catch(error){if((error as NodeJS.ErrnoException).code==='ERR_BUFFER_TOO_LARGE')throw inferenceTooLarge();throw invalid();}
}

/** Only model submissions may exceed the control-message capacity, including
 * after expansion. A larger body limit requires a verified connector. */
export async function readInferenceEnvelope(req:IncomingMessage,submitOperations:readonly string[],bodyLimit=inferenceBodyBytes){
 const bytes=await readInferenceBytes(req,bodyLimit+inferenceEnvelopeOverheadBytes,true);
 let value;try{value=JSON.parse(bytes.toString());}catch{throw invalid();}
 const large=bytes.length>legacyInferenceBytes;
 if(large&&!submitOperations.includes(value?.operation))throw inferenceTooLarge();
 if(req.headers['content-encoding']&&!submitOperations.includes(value?.operation))throw Object.assign(Error('此操作不支持压缩请求。'),{status:415});
 if(bytes.length>bodyLimit&&Buffer.byteLength(JSON.stringify(value?.input?.body??null))>bodyLimit)throw inferenceTooLarge();
 return {value,large};
}

export async function encodeInferenceEnvelope(payload:string,submit:boolean,bodyLimit=inferenceBodyBytes){
 const length=Buffer.byteLength(payload);
 if(length<=legacyInferenceBytes||!submit)return {body:payload,headers:{} as Record<string,string>};
 if(length>bodyLimit+inferenceEnvelopeOverheadBytes)throw inferenceTooLarge();
 const compressed=await compress(payload);
 // Incompressible JSON still fits the same bounded plain transport.
 if(compressed.length>=length)return {body:payload,headers:{} as Record<string,string>};
 return {body:compressed,headers:{'Content-Encoding':'zstd'}};
}
