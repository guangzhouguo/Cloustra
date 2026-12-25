import {z} from 'zod';
const headerSchema=z.object({owner:z.string().uuid(),message:z.record(z.string(),z.unknown())}).strict();
export const VERIFICATION_IMAGE_LIMIT=8*1024*1024;
export const VERIFICATION_JPEG_LIMIT=Math.floor((VERIFICATION_IMAGE_LIMIT-'data:image/jpeg;base64,'.length)/4)*3;
export const VERIFICATION_PACKET_LIMIT=VERIFICATION_JPEG_LIMIT+16384;
/** Metadata and JPEG bytes are one ordered, correlated packet, never a base64 wire payload. */
export function encodeVerificationPacket(owner:string,value:unknown):Uint8Array {
 const message={...(value as Record<string,unknown>)};let image=new Uint8Array();
 if(message.type==='verification.frame'){
  const frame={...(message.frame as Record<string,unknown>)},url=frame.image;
  if(typeof url!=='string'||!/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(url)||url.length>VERIFICATION_IMAGE_LIMIT)throw Error('verification-image');
  const binary=atob(url.slice('data:image/jpeg;base64,'.length));image=Uint8Array.from(binary,c=>c.charCodeAt(0));if(image.length>VERIFICATION_JPEG_LIMIT)throw Error('verification-image');delete frame.image;message.frame=frame;
 }
 const header=new TextEncoder().encode(JSON.stringify(headerSchema.parse({owner,message})));if(header.length>16380)throw Error('verification-metadata');
 const bytes=new Uint8Array(4+header.length+image.length);new DataView(bytes.buffer).setUint32(0,header.length);bytes.set(header,4);bytes.set(image,4+header.length);return bytes;
}
export function decodeVerificationPacket(bytes:Uint8Array):{owner:string;message:Record<string,unknown>} {
 if(bytes.length<5||bytes.length>VERIFICATION_PACKET_LIMIT)throw Error('verification-packet');const size=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength).getUint32(0);if(size>16380||size+4>bytes.length)throw Error('verification-metadata');
 const result=headerSchema.parse(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(4,4+size)))),image=bytes.subarray(4+size);
 if(result.message.type==='verification.frame'){
  if(!image.length||image.length>VERIFICATION_JPEG_LIMIT||!result.message.frame||typeof result.message.frame!=='object'||'image'in result.message.frame)throw Error('verification-image');
  let binary='';for(let i=0;i<image.length;i+=8192)binary+=String.fromCharCode(...image.subarray(i,i+8192));result.message.frame={...result.message.frame,image:'data:image/jpeg;base64,'+btoa(binary)};
 }else if(image.length)throw Error('verification-extra-bytes');return result;
}
