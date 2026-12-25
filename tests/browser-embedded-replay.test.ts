import {expect,test} from 'vitest';
import {randomUUID} from 'node:crypto';
import {DailyChromePreview} from '../src/server/browser/daily-chrome/preview';
import {DailyChromeResources} from '../src/server/browser/daily-chrome/resources';
import {packChromeWire} from '../src/shared/chrome-wire';
import {DailyPreviewAssembler} from '../src/shared/daily-chrome-preview-wire';
test('replays bounded embedded documents at a complete message boundary after history eviction',()=>{
 const preview=new DailyChromePreview(randomUUID()),resources=new DailyChromeResources(),ids=Array.from({length:5},()=>randomUUID());
 for(const frameDocumentId of ids)preview.accept({kind:'source.frame',documentId:preview.documentId,frameDocumentId,event:'initial',data:JSON.stringify(packChromeWire({documentId:frameDocumentId,revision:0,title:'Frame',url:'https://example.test/',nodes:[{id:1,tag:'body',children:[{id:2,text:'x'.repeat(3*1024*1024)}]}]}))},resources);
 // Force a disconnected reader behind the rolling history.
 for(let i=0;i<8;i++)preview.accept({kind:'source.styles',documentId:preview.documentId,manifest:true,styles:[{id:'theme',url:'https://example.test/',text:'/*'+'y'.repeat(1024*1024-4)+'*/'}]},resources);
 const assembler=new DailyPreviewAssembler(),replayed=new Set<string>();let cursor=0,reset=false;
 for(let page=0;page<300;page++){const value=preview.read(cursor);reset||=!!value.reset;if(value.reset)assembler.clear();for(const raw of value.events){const event=assembler.read(raw);if(event?.kind==='frame'&&(event.snapshot||event.closed))replayed.add(event.documentId);}cursor=value.cursor;if(!value.more)break;}
 expect(reset).toBe(true);expect([...replayed].sort()).toEqual([...ids].sort());
});

test('large accepted child updates are sent as snapshots when delta history cannot retain them',()=>{
 const preview=new DailyChromePreview(randomUUID()),resources=new DailyChromeResources(),id=randomUUID(),assembler=new DailyPreviewAssembler();let cursor=0;
 const feed=(event:'initial'|'delta',value:any)=>preview.accept({kind:'source.frame',documentId:preview.documentId,frameDocumentId:id,event,data:JSON.stringify(packChromeWire(value))},resources);
 feed('initial',{revision:0,title:'Child',url:'https://example.test',nodes:[{id:1,tag:'body',children:[{id:2,text:'before'}]}]});
 while(true){const page=preview.read(cursor);cursor=page.cursor;if(!page.more)break;}
 feed('delta',{revision:1,appliedLeaseId:null,appliedSeq:0,ops:[{kind:'text',id:2,text:'x'.repeat(2500000)}]});
 let recovered:any;for(let i=0;i<100;i++){const page=preview.read(cursor);for(const raw of page.events){const value=assembler.read(raw);if(value?.kind==='frame')recovered=value;}cursor=page.cursor;if(!page.more)break;}
 expect(recovered?.snapshot?.revision).toBe(1);expect(recovered?.snapshot?.nodes[0].children[0].text).toHaveLength(2500000);
});

test.each([1,2])('reset pages eventually deliver every retained resource to %i concurrent readers without overflowing history',readers=>{
 const preview=new DailyChromePreview(randomUUID()),resources=new DailyChromeResources(),urls=Array.from({length:5},(_,i)=>`https://example.test/${i}.png`);
 const feed=(event:any)=>{resources.accept(event);preview.accept(event,resources);};
 for(const [index,url]of urls.entries()){feed({kind:'network.response',requestId:String(index),url,mime:'image/png',status:200});feed({kind:'network.chunk',requestId:String(index),data:Buffer.alloc(3*1024*1024,index).toString('base64')});feed({kind:'network.end',requestId:String(index)});}
 const states=Array.from({length:readers},()=>({complete:new Set<string>(),assembler:new DailyPreviewAssembler(),cursor:0,reset:false,more:true}));
 for(let i=0;i<500&&states.some(s=>s.more);i++)for(const s of states){if(!s.more)continue;const page=preview.read(s.cursor);s.reset||=!!page.reset;if(page.reset)s.assembler.clear();for(const raw of page.events){const event=s.assembler.read(raw);if(event?.kind==='resource'&&event.offset+Buffer.from(event.data,'base64').length===event.size)s.complete.add(event.url);}s.cursor=page.cursor;s.more=page.more;}
 for(const s of states){expect(s.reset).toBe(true);expect([...s.complete].sort()).toEqual(urls.sort());}
});
