import {expect,it} from 'vitest';
import {ChromeDocument} from '../src/server/browser/chrome/document.js';
import type {ChromeDelta,ChromeSnapshot} from '../src/shared/chrome-browser.js';
const initial:ChromeSnapshot={documentId:'doc',revision:0,title:'Page',url:'https://example.test/',nodes:[{id:1,tag:'body',children:[{id:2,tag:'p',children:[{id:3,text:'before'}]},{id:4,tag:'section',children:[]}]}]};
const delta=(revision:number,ops:ChromeDelta['ops']):ChromeDelta=>({documentId:'doc',revision,appliedLeaseId:null,appliedSeq:0,ops});
it('mirrors progressive inserts and later moves, state changes, text and removal',()=>{
 const model=new ChromeDocument(initial);model.apply(delta(1,[{kind:'insert',parent:4,before:null,node:{id:5,tag:'input',value:'typed'}},{kind:'move',id:2,parent:4,before:5},{kind:'text',id:3,text:'after'},{kind:'state',id:5,node:{id:5,tag:'input',value:'done'}},{kind:'meta',title:'Updated',url:'https://example.test/new'}]));
 expect(model.snapshot()).toMatchObject({revision:1,title:'Updated',nodes:[{children:[{id:4,children:[{id:2,children:[{id:3,text:'after'}]},{id:5,value:'done'}]}]}]});
 model.apply(delta(2,[{kind:'remove',id:2}]));expect(model.snapshot().nodes[0].children![0].children!.map(n=>n.id)).toEqual([5]);
});
it('freezes a snapshot independently from later inserts and rejects stale scopes and cycles',()=>{
 const model=new ChromeDocument(initial),frozen=model.snapshot();model.apply(delta(1,[{kind:'insert',parent:1,before:2,node:{id:5,text:'first'}}]));expect(frozen).toEqual(initial);
 expect(()=>model.apply({...delta(2,[]),documentId:'other'})).toThrow();expect(()=>model.apply(delta(3,[]))).toThrow();
 expect(()=>model.apply(delta(2,[{kind:'move',id:1,parent:2,before:null}]))).toThrow();
});
it('bounds the accumulated expanded document across individually small deltas',()=>{
 const model=new ChromeDocument(initial);for(let n=1;n<=4;n++)model.apply(delta(n,[{kind:'insert',parent:1,before:null,node:{id:n+10,text:'x'.repeat(3*1024*1024)}}]));
 expect(()=>model.apply(delta(5,[{kind:'insert',parent:1,before:null,node:{id:15,text:'x'.repeat(5*1024*1024)}}]))).toThrow(/limit/);
});
it('bounds combined ancestor and inserted subtree depth',()=>{
 const chain=(first:number,length:number)=>{const root={id:first,tag:'div',children:[] as any[]};let n=root;for(let i=1;i<length;i++){const child={id:first+i,tag:'div',children:[] as any[]};n.children.push(child);n=child;}return root;};
 const model=new ChromeDocument({...initial,nodes:[chain(1,100)]});expect(()=>model.apply(delta(1,[{kind:'insert',parent:100,before:null,node:chain(200,40)}]))).toThrow(/limit|depth/);
});
it('includes growing document metadata in the expanded snapshot bound',()=>{
 const model=new ChromeDocument({...initial,nodes:[{id:1,tag:'body',children:[{id:2,text:'x'.repeat(15*1024*1024)}]}]});
 expect(()=>model.apply(delta(1,[{kind:'meta',title:'x'.repeat(2*1024*1024),url:initial.url}]))).toThrow(/limit/);
});
