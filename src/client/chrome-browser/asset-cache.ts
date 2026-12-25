import {DocumentReadCache,documentReadCache} from '../document-read-cache';
import type {BrowserResourceReference} from '../../shared/browser-stream';
import {BrowserResourceVerifier,browserAssetDigest,verifiedBrowserChunks,type BrowserResource,type VerifiedBrowserResource} from './resource-integrity';
export {browserAssetDigest} from './resource-integrity';
export type BrowserResourceRef=BrowserResourceReference;
const INDEX='/api/browser/cache/resources/index',key=(hash:string)=>'/api/browser/cache/resources/sha256/'+hash;
const valid=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
/** Optional scoped disk I/O. Pending writes are charged before scheduling, so
 * callers can let them run without blocking DOM/navigation delivery. */
export class BrowserAssetCache {
 private verifier=new BrowserResourceVerifier(4194304);private pendingBytes=0;private writes:Promise<unknown>=Promise.resolve();private disposed=false;
 constructor(private check:()=>void,private cache:DocumentReadCache=documentReadCache){}
 async hashes(){this.check();const value=await this.cache.read<unknown>(INDEX).catch(()=>{this.check();return undefined;});this.check();return Array.isArray(value)?value.filter(valid).slice(-256):[];}
 async accept(resource:BrowserResource){this.check();if(this.disposed||resource.size>4194304)return;const value=this.verifier.accept(resource);return value?this.remember(value):undefined;}
 async remember(value:VerifiedBrowserResource){
  this.check();if(this.disposed||value.bytes.length>4194304||!valid(value.resource.sha256))return false;
  const charge=value.bytes.length*2;if(this.pendingBytes+charge>8388608)return false;this.pendingBytes+=charge;
  const blob=new Blob([new Uint8Array(value.bytes)],{type:value.resource.mime}),hash=value.resource.sha256;
  const work=this.writes.catch(()=>{}).then(async()=>{if(this.disposed)return;this.check();await this.cache.remember(key(hash),blob,{quality:'original'});this.check();const index=await this.hashes();this.check();await this.cache.remember(INDEX,[...index.filter(item=>item!==hash),hash].slice(-256));this.check();});
  this.writes=work;try{await work;return !this.disposed;}catch{this.check();return false;}finally{this.pendingBytes-=charge;}
 }
 async readVerified(reference:BrowserResourceRef):Promise<VerifiedBrowserResource|undefined>{
  this.check();if(this.disposed||!valid(reference.sha256)||reference.size<0||reference.size>4194304)return;const blob=await this.cache.read<Blob>(key(reference.sha256)).catch(()=>{this.check();return undefined;});this.check();if(!(blob instanceof Blob)||blob.size!==reference.size)return;const bytes=new Uint8Array(await blob.arrayBuffer());this.check();if(browserAssetDigest(bytes)!==reference.sha256)return;return {resource:{kind:'resource',...reference,offset:0,data:''},bytes};
 }
 async read(reference:BrowserResourceRef){const value=await this.readVerified(reference);return value?[...verifiedBrowserChunks(value)]:undefined;}
 resetPartial(){this.verifier.reset();}
 dispose(){this.disposed=true;this.resetPartial();}
}
