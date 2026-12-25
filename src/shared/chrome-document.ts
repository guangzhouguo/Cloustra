const encoder=new TextEncoder();
const byteLength=(text:string)=>encoder.encode(text).byteLength;
import type {ChromeDelta,ChromeNode,ChromeSnapshot} from './chrome-browser.js';
import {CHROME_LIMITS} from './chrome-browser.js';
/** Host-owned collected document. Snapshots copy this mirror, never rescan the source page. */
export class ChromeDocument {
 private value:ChromeSnapshot;private nodes=new Map<number,ChromeNode>();private parents=new Map<number,number>();private bytes=0;private costs=new Map<number,number>();
 constructor(value:ChromeSnapshot){this.value=structuredClone(value);for(const n of this.value.nodes)this.add(n,0,0);this.checkSize();}
 private checkSize(){const metadata={...this.value,nodes:[]};if(this.bytes+byteLength(JSON.stringify(metadata))>CHROME_LIMITS.snapshotBytes)throw Error('Chrome document size limit');}
 private measure(node:ChromeNode){const {children,...rest}=node,bytes=byteLength(JSON.stringify(rest))+16;this.bytes+=bytes-(this.costs.get(node.id)??0);this.costs.set(node.id,bytes);if(this.bytes>CHROME_LIMITS.snapshotBytes)throw Error('Chrome document size limit');}
 private add(node:ChromeNode,parent:number,depth:number){if(!Number.isSafeInteger(node.id)||node.id<1||this.nodes.has(node.id)||this.nodes.size>=CHROME_LIMITS.nodes||depth>CHROME_LIMITS.depth)throw Error('Chrome document limit');this.measure(node);this.nodes.set(node.id,node);this.parents.set(node.id,parent);for(const child of node.children??[])this.add(child,node.id,depth+1);}
 private get(id:number){const node=this.nodes.get(id);if(!node)throw Error('Chrome document node');return node;}
 private siblings(parent:number){if(!parent)return this.value.nodes;const node=this.get(parent);return node.children??= [];}
 private detach(id:number){const parent=this.parents.get(id);if(parent===undefined)throw Error('Chrome document parent');const siblings=this.siblings(parent),index=siblings.findIndex(n=>n.id===id);if(index<0)throw Error('Chrome document child');siblings.splice(index,1);}
 private drop(node:ChromeNode){for(const child of node.children??[])this.drop(child);this.nodes.delete(node.id);this.parents.delete(node.id);this.bytes-=this.costs.get(node.id)??0;this.costs.delete(node.id);}
 private place(node:ChromeNode,parent:number,before:number|null){let p=parent,depth=0;while(p){if(p===node.id||++depth>CHROME_LIMITS.depth)throw Error('Chrome document cycle');p=this.parents.get(p)??0;}const check=(n:ChromeNode,d:number)=>{if(d>CHROME_LIMITS.depth)throw Error('Chrome document depth limit');for(const c of n.children??[])check(c,d+1);};check(node,depth);const siblings=this.siblings(parent),index=before===null?siblings.length:siblings.findIndex(n=>n.id===before);if(index<0)throw Error('Chrome document anchor');siblings.splice(index,0,node);this.parents.set(node.id,parent);}
 apply(delta:ChromeDelta){
  if(delta.documentId!==this.value.documentId||delta.revision!==this.value.revision+1)throw Error('Chrome document revision');
  for(const op of structuredClone(delta).ops){if(op.kind==='insert'){const node=op.node;this.add(node,op.parent,0);this.place(node,op.parent,op.before);}
   else if(op.kind==='move'){const node=this.get(op.id);let parent=op.parent;while(parent){if(parent===op.id)throw Error('Chrome document cycle');parent=this.parents.get(parent)??0;}this.detach(op.id);this.place(node,op.parent,op.before);}
   else if(op.kind==='remove'){const node=this.nodes.get(op.id);if(node){this.detach(op.id);this.drop(node);}}
   else if(op.kind==='state'){const node=this.get(op.id);if(op.node.id!==op.id)throw Error('Chrome document state');const {children,...value}=op.node;for(const key of Object.keys(node))if(key!=='children')delete (node as any)[key];Object.assign(node,value);this.measure(node);}
   else if(op.kind==='text'){const node=this.get(op.id);node.text=op.text;this.measure(node);}
   else if(op.kind==='meta'){this.value.title=op.title;this.value.url=op.url;}
  }
  this.value.revision=delta.revision;this.value.appliedLeaseId=delta.appliedLeaseId;this.value.appliedSeq=delta.appliedSeq;this.checkSize();
 }
 get byteSize(){return this.bytes;}
 get revision(){return this.value.revision;}
 get metadata(){return {url:this.value.url,title:this.value.title};}
 snapshot():ChromeSnapshot{this.checkSize();if(byteLength(JSON.stringify(this.value))>CHROME_LIMITS.snapshotBytes)throw Error('Chrome document size limit');return structuredClone(this.value);}
}
