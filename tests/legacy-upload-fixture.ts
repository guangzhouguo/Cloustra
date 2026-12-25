import {createHash} from 'node:crypto';
import {vi} from 'vitest';
/** Explicit old-server capability response lets legacy transport regressions
 * keep exercising the fallback without pretending the new endpoint exists. */
export function legacyUploadFetch<T extends (...args:any[])=>unknown>(fetcher:T) {
  // These older timer tests advance fake clocks without an I/O turn. Compute
  // the real digest synchronously so native crypto completion cannot outlive
  // their fake deadline. Resumable upload tests exercise native WebCrypto.
  vi.spyOn(crypto.subtle,'digest').mockImplementation(async(_algorithm,value)=>{
    const bytes=ArrayBuffer.isView(value)?Buffer.from(value.buffer,value.byteOffset,value.byteLength):Buffer.from(value);
    const digest=createHash('sha256').update(bytes).digest();return digest.buffer.slice(digest.byteOffset,digest.byteOffset+digest.byteLength) as ArrayBuffer;
  });
  return (...args:Parameters<T>)=>args[0]==='/api/upload-transfers'
    ? Promise.resolve(Response.json({error:'Endpoint unavailable'},{status:404}))
    : fetcher(...args);
}
