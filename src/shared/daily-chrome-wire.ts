import {DAILY_CHROME_LIMITS,dailyChromeMessageSchema,dailyChromePacketSchema,type DailyChromeMessage,type DailyChromePacket} from './daily-chrome.js';

const logicalLimit=16777216,transferLimit=2,ttl=10000;
export function dailyChromeBase64(bytes:Uint8Array){let text='';for(let at=0;at<bytes.length;at+=8192)text+=String.fromCharCode(...bytes.subarray(at,at+8192));return btoa(text);}
export function dailyChromeBytes(value:string){const text=atob(value),bytes=new Uint8Array(text.length);for(let at=0;at<text.length;at++)bytes[at]=text.charCodeAt(at);return bytes;}
export function packDailyChromeMessage(raw:DailyChromeMessage):DailyChromePacket[]{
 const message=dailyChromeMessageSchema.parse(raw),bytes=new TextEncoder().encode(JSON.stringify(message));if(bytes.length>logicalLimit)throw Error('Daily logical message budget exceeded');
 if(bytes.length<=DAILY_CHROME_LIMITS.nativeMessageBytes)return [message];if(message.type==='hello')throw Error('Native hello cannot be fragmented');
 const transferId=crypto.randomUUID(),total=Math.ceil(bytes.length/DAILY_CHROME_LIMITS.chunkBytes),result:DailyChromePacket[]=[];
 for(let at=0,part=0;at<bytes.length;at+=DAILY_CHROME_LIMITS.chunkBytes,part++)result.push({version:message.version,type:'fragment',epoch:message.epoch,sourceId:message.sourceId,transferId,part,total,data:dailyChromeBase64(bytes.subarray(at,at+DAILY_CHROME_LIMITS.chunkBytes))});return result;
}
interface Transfer {epoch:string;sourceId:string;total:number;next:number;parts:Uint8Array[];bytes:number;expires:number}
export class DailyChromePacketReader {
 private transfers=new Map<string,Transfer>();private now:()=>number;
 constructor(options:{now?:()=>number}={}){this.now=options.now??Date.now;}
 clear(){this.transfers.clear();}
 read(raw:unknown):DailyChromeMessage|undefined{
  for(const [id,t]of this.transfers)if(t.expires<this.now())this.transfers.delete(id);
  const packet=dailyChromePacketSchema.parse(raw);if(packet.type!=='fragment')return packet;
  let t=this.transfers.get(packet.transferId);
  if(!t){if(packet.part!==0)throw Error('Missing initial daily packet');if(this.transfers.size>=transferLimit)throw Error('Daily transfer budget exceeded');t={epoch:packet.epoch,sourceId:packet.sourceId,total:packet.total,next:0,parts:[],bytes:0,expires:this.now()+ttl};this.transfers.set(packet.transferId,t);}
  if(t.epoch!==packet.epoch||t.sourceId!==packet.sourceId||t.total!==packet.total||t.next!==packet.part)throw Error('Daily transfer source scope or order mismatch');
  const bytes=dailyChromeBytes(packet.data);t.bytes+=bytes.length;if(t.bytes>logicalLimit)throw Error('Daily logical message limit');t.parts.push(bytes);t.next++;t.expires=this.now()+ttl;
  if(t.next<t.total)return;this.transfers.delete(packet.transferId);const joined=new Uint8Array(t.bytes);let offset=0;for(const p of t.parts){joined.set(p,offset);offset+=p.length;}
  const message=dailyChromeMessageSchema.parse(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(joined)));
  if(message.type==='hello'||message.epoch!==t.epoch||message.sourceId!==t.sourceId)throw Error('Assembled daily source scope mismatch');return message;
 }
}
