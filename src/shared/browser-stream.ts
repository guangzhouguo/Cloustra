import {z} from 'zod';
import {gzipSync,Gunzip} from 'fflate';
import type {ChromeSnapshot,ChromeDelta,ChromeTabView} from './chrome-browser.js';
import type {DailyPreviewData,DailyPreviewPage} from './daily-chrome-preview.js';
import {dailyChromeBase64,dailyChromeBytes} from './daily-chrome-wire.js';

export const BROWSER_STREAM_LIMITS={cacheHashes:192,packetBytes:8*1024*1024,windowBytes:256*1024,frameBytes:16384,queuedBytes:16*1024*1024} as const;
const uuid=z.string().uuid(),uint=z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const browserStreamScopeSchema=z.object({tabId:uuid,documentId:uuid,leaseId:uuid}).strict();
export type BrowserStreamScope=z.infer<typeof browserStreamScopeSchema>;
export const browserStreamControlSchema=z.discriminatedUnion('type',[
 z.object({type:z.literal('browser.subscribe'),subscriptionId:uuid,scope:browserStreamScopeSchema,afterRevision:uint,cursor:uint,version:uint.optional(),haveHashes:z.array(z.string().regex(/^[a-f0-9]{64}$/)).max(BROWSER_STREAM_LIMITS.cacheHashes).optional()}).strict(),
 z.object({type:z.literal('browser.cached'),subscriptionId:uuid,sha256:z.string().regex(/^[a-f0-9]{64}$/)}).strict(),
 z.object({type:z.literal('browser.resource'),subscriptionId:uuid,id:uuid}).strict(),
 z.object({type:z.literal('browser.ack'),subscriptionId:uuid,bytes:uint}).strict(),
 z.object({type:z.literal('browser.close'),subscriptionId:uuid}).strict(),
]);
export type BrowserStreamControl=z.infer<typeof browserStreamControlSchema>;
export type BrowserResourceReference=Pick<Extract<DailyPreviewData,{kind:'resource'}>,'id'|'url'|'mime'|'size'|'charset'>&{sha256:string};
export type BrowserStreamPayload=
 |{kind:'snapshot';version:number;snapshot:ChromeSnapshot}
 |{kind:'delta';version:number;changes:ChromeDelta[]}
 |{kind:'preview';cursor:number;event:DailyPreviewData}
 |{kind:'resource-missing';id:string}
 |{kind:'resource-ref';cursor:number;resource:BrowserResourceReference}
 |{kind:'state';tabs:ChromeTabView[]}
 |{kind:'navigation';tabs:ChromeTabView[]}
 |{kind:'error';status:number;message:string};
export interface BrowserStreamData {type:'browser.data';subscriptionId:string;seq:number;scope:BrowserStreamScope;payload:BrowserStreamPayload}
export interface BrowserStreamRead {scope:BrowserStreamScope;version:number;snapshot?:ChromeSnapshot;changes:ChromeDelta[];preview:DailyPreviewPage;tabs:ChromeTabView[]}

/** Metadata and raw bytes share one compressed packet. Base64 exists only at
 * the legacy renderer boundary, never as the network resource representation. */
export function encodeBrowserData(value:BrowserStreamData):Uint8Array {
 let data=value,binary=new Uint8Array();
 if(value.payload.kind==='preview'&&value.payload.event.kind==='resource'){
  binary=dailyChromeBytes(value.payload.event.data);data={...value,payload:{...value.payload,event:{...value.payload.event,data:''}}};
 }
 const metadata=new TextEncoder().encode(JSON.stringify(data)),raw=new Uint8Array(4+metadata.length+binary.length);
 if(raw.length>BROWSER_STREAM_LIMITS.packetBytes)throw Error('Browser packet budget');
 new DataView(raw.buffer).setUint32(0,metadata.length);raw.set(metadata,4);raw.set(binary,4+metadata.length);
 const compressed=gzipSync(raw,{level:1}),use=compressed.length<raw.length,body=use?compressed:raw,packet=new Uint8Array(12+body.length),header=new DataView(packet.buffer);
 header.setUint32(0,0x42525331);header.setUint32(4,raw.length);header.setUint32(8,use?1:0);packet.set(body,12);return packet;
}
export function decodeBrowserData(packet:Uint8Array):BrowserStreamData {
 if(packet.length<16||packet.length>BROWSER_STREAM_LIMITS.packetBytes+12)throw Error('Browser packet size');const h=new DataView(packet.buffer,packet.byteOffset,packet.byteLength),size=h.getUint32(4),flags=h.getUint32(8);
 if(h.getUint32(0)!==0x42525331||size<4||size>BROWSER_STREAM_LIMITS.packetBytes||flags>1)throw Error('Browser packet header');
 let raw:Uint8Array;
 if(flags){raw=new Uint8Array(size);let offset=0;const unzip=new Gunzip(chunk=>{if(offset+chunk.length>size)throw Error('Browser inflated budget');raw.set(chunk,offset);offset+=chunk.length;});unzip.push(packet.subarray(12),true);if(offset!==size)throw Error('Browser inflated length');}
 else {raw=packet.subarray(12);if(raw.length!==size)throw Error('Browser packet length');}
 const length=new DataView(raw.buffer,raw.byteOffset,raw.byteLength).getUint32(0);if(length>raw.length-4)throw Error('Browser metadata length');
 const value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw.subarray(4,4+length))) as BrowserStreamData;
 if(value?.type!=='browser.data'||!uuid.safeParse(value.subscriptionId).success||!uint.safeParse(value.seq).success||!value.seq||!browserStreamScopeSchema.safeParse(value.scope).success||!['snapshot','delta','preview','resource-ref','resource-missing','state','navigation','error'].includes(value.payload?.kind))throw Error('Browser payload');
 if(value.payload.kind==='preview'&&value.payload.event.kind==='resource')value.payload.event.data=dailyChromeBase64(raw.subarray(4+length));else if(raw.length!==4+length)throw Error('Unexpected browser bytes');
 return value;
}
