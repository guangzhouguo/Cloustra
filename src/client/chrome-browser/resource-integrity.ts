import {sha256} from '@noble/hashes/sha2.js';
import type {DailyPreviewData} from '../../shared/daily-chrome-preview';
import {dailyChromeBase64,dailyChromeBytes} from '../../shared/daily-chrome-wire';
export type BrowserResource=Extract<DailyPreviewData,{kind:'resource'}>;
export interface VerifiedBrowserResource {resource:BrowserResource;bytes:Uint8Array}
export const browserAssetDigest=(bytes:Uint8Array)=>Array.from(sha256(bytes),b=>b.toString(16).padStart(2,'0')).join('');
/** No byte reaches CSS/image consumers before the entire owned resource has
 * passed its content hash. Assembly is independent of optional disk I/O. */
export class BrowserResourceVerifier {
 private buffers=new Map<string,{resource:BrowserResource;bytes:Uint8Array;at:number}>();private allocated=0;
 constructor(private maxResource=16777216){}
 accept(resource:BrowserResource):VerifiedBrowserResource|undefined {
  if(!/^[a-f0-9]{64}$/.test(resource.sha256??'')||!Number.isSafeInteger(resource.size)||resource.size<0||resource.size>this.maxResource||!Number.isSafeInteger(resource.offset)||resource.offset<0)throw Error('Browser resource integrity metadata');
  let state=this.buffers.get(resource.id);if(!state){if(resource.offset||this.buffers.size>=8||this.allocated+resource.size>16777216)throw Error('Browser resource assembly budget');state={resource,bytes:new Uint8Array(resource.size),at:0};this.buffers.set(resource.id,state);this.allocated+=resource.size;}
  const bytes=dailyChromeBytes(resource.data);if(bytes.length>65536||state.at!==resource.offset||state.resource.size!==resource.size||state.resource.sha256!==resource.sha256||state.resource.url!==resource.url||state.resource.mime!==resource.mime||state.at+bytes.length>state.bytes.length){this.drop(resource.id);throw Error('Browser resource order');}
  state.bytes.set(bytes,state.at);state.at+=bytes.length;if(state.at!==state.bytes.length)return;this.drop(resource.id);if(browserAssetDigest(state.bytes)!==resource.sha256)throw Error('Browser resource content hash');return {resource:state.resource,bytes:state.bytes};
 }
 private drop(id:string){const state=this.buffers.get(id);if(state){this.allocated-=state.bytes.length;this.buffers.delete(id);}}
 reset(){this.buffers.clear();this.allocated=0;}
}
export function* verifiedBrowserChunks(value:VerifiedBrowserResource){const {bytes,resource}=value;for(let offset=0;offset<bytes.length;offset+=65536)yield {...resource,offset,data:dailyChromeBase64(bytes.subarray(offset,offset+65536))};if(!bytes.length)yield {...resource,offset:0,data:''};}
