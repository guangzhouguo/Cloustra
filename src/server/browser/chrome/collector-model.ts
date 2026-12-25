import {ChromeDocument} from './document.js';
import {CHROME_LIMITS,type ChromeDelta,type ChromeSnapshot} from '../../../shared/chrome-browser.js';
import {unpackChromeWire,packChromeWire} from '../../../shared/chrome-wire.js';

/** Validated canonical state and bounded history, independent of browser APIs. */
export class ChromeCollectorModel {
 private model:ChromeDocument;private history:ChromeDelta[]=[];private bytes=0;private pending:ChromeDelta[]=[];private installed=false;
 version=0;revision=0;
 constructor(readonly documentId:string){this.model=new ChromeDocument({documentId,revision:0,title:'新标签',url:'about:blank',nodes:[{id:1,tag:'body'}]});}
 private parse(raw:string){if(raw.length>CHROME_LIMITS.snapshotBytes)throw Error('Collector envelope limit');return unpackChromeWire<any>(JSON.parse(raw));}
 install(raw:string){const value=this.parse(raw);if(!Number.isSafeInteger(value.revision)||value.revision<0||!Array.isArray(value.nodes)||typeof value.title!=='string'||typeof value.url!=='string')throw Error('Collector snapshot');this.model=new ChromeDocument({...value,documentId:this.documentId});this.revision=value.revision;this.history=[];this.bytes=0;this.installed=true;this.version++;const pending=this.pending.splice(0);for(const delta of pending.sort((a,b)=>a.revision-b.revision))if(delta.revision>this.revision)this.apply(delta);}
 receive(raw:string){const value=this.parse(raw);if(value.error)throw Error('Source collector limit');if(value.ready===true)return;if(!Number.isSafeInteger(value.revision)||value.revision<1||!Array.isArray(value.ops)||value.ops.length>CHROME_LIMITS.nodes*4)throw Error('Collector delta');const delta:ChromeDelta={documentId:this.documentId,revision:value.revision,appliedLeaseId:typeof value.appliedLeaseId==='string'?value.appliedLeaseId:null,appliedSeq:Number.isSafeInteger(value.appliedSeq)?value.appliedSeq:0,ops:value.ops};if(!this.installed){if(this.pending.length>=64)throw Error('Collector backpressure');this.pending.push(delta);return;}if(delta.revision<=this.revision)return;this.apply(delta);}
 private apply(delta:ChromeDelta){this.model.apply(delta);this.revision=delta.revision;const bytes=Buffer.byteLength(JSON.stringify(packChromeWire(delta)));if(bytes>CHROME_LIMITS.historyBytes){this.history=[];this.bytes=0;return;}this.history.push(delta);this.bytes+=bytes;while(this.bytes>CHROME_LIMITS.historyBytes)this.bytes-=Buffer.byteLength(JSON.stringify(packChromeWire(this.history.shift()!)));}
 get byteSize(){return this.model.byteSize;}
 get metadata(){return this.model.metadata;}
 snapshot(){return this.model.snapshot();}
 changes(after:number){return this.history.filter(d=>d.revision>after);}
}
