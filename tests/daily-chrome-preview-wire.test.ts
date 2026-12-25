import {it,expect} from 'vitest';
import {packDailyPreview,DailyPreviewAssembler} from '../src/shared/daily-chrome-preview-wire';
import {DailyChromePreview} from '../src/server/browser/daily-chrome/preview';
import {DailyChromeResources} from '../src/server/browser/daily-chrome/resources';
it('fragments a large UTF-8 inline stylesheet through bounded read pages without dropping it',()=>{
 const event={kind:'inline-styles' as const,styles:[{id:'source-inline-0',url:'https://example.com/',text:'/*中文*/'.repeat(100000)+'h1{color:red}'}]},reader=new DailyPreviewAssembler(),packed=packDailyPreview(event);expect(packed.length).toBeGreaterThan(2);let result;for(const p of packed){expect(JSON.stringify(p).length).toBeLessThan(100000);result=reader.read(p)??result;}expect(result).toEqual(event);
 const preview=new DailyChromePreview('doc');preview.accept({kind:'source.styles',documentId:'doc',styles:event.styles},new DailyChromeResources());let cursor=0;const copy=new DailyPreviewAssembler();let recovered;for(let n=0;n<100;n++){const page=preview.read(cursor);expect(JSON.stringify(page).length).toBeLessThan(350000);for(const p of page.events)recovered=copy.read(p)??recovered;cursor=page.cursor;if(!page.more)break;}expect(recovered).toEqual({...event,sequence:1});
});
it('retains a bounded partial message while a mounted background tab is paused',()=>{const packed=packDailyPreview({kind:'inline-styles',styles:[{id:'i',url:'https://source.test/',text:'/*'+'x'.repeat(300000)+'*/'}]}),reader=new DailyPreviewAssembler(),start=Date.now,base=Date.now();try{Date.now=()=>base;reader.read(packed[0]);Date.now=()=>base+180000;let value;for(const part of packed.slice(1))value=reader.read(part)??value;expect(value?.kind).toBe('inline-styles');}finally{Date.now=start;}});
it('restarts a trimmed preview at complete groups and replays current CSS for a returning cached tab',()=>{const resources=new DailyChromeResources(),preview=new DailyChromePreview('doc'),feed=(event:any)=>{resources.accept(event);preview.accept(event,resources);};feed({kind:'network.response',requestId:'theme',url:'https://source.test/theme.css',mime:'text/css',status:200});feed({kind:'network.chunk',requestId:'theme',data:Buffer.from('h1{color:red}').toString('base64')});feed({kind:'network.end',requestId:'theme'});for(let n=0;n<20;n++)feed({kind:'source.styles',documentId:'doc',styles:[{id:'source-inline-0',url:'https://source.test/',text:'h1{color:rgb('+n+',0,0)}/*'+'x'.repeat(900000)+'*/'}]});const assembler=new DailyPreviewAssembler();let cursor=0,restoredCss=false,latest=false,reset=false;for(let n=0;n<200;n++){const page=preview.read(cursor);reset||=!!page.reset;for(const packet of page.events){const value=assembler.read(packet);if(value?.kind==='resource'&&value.url.endsWith('/theme.css'))restoredCss=true;if(value?.kind==='inline-styles'&&value.styles.some(s=>s.text.includes('rgb(19,0,0)')))latest=true;}cursor=page.cursor;if(!page.more)break;}expect(reset).toBe(true);expect(restoredCss).toBe(true);expect(latest).toBe(true);});

it('delivers one complete oversized CSS manifest without lifting the limit on unrelated payloads',()=>{
 const styles=Array.from({length:10},(_,part)=>({id:'part-'+part,url:'https://example.com/',text:'.row{display:flex}'.repeat(26000)}));
 const event={kind:'inline-styles' as const,manifest:true as const,styles};
 const packets=packDailyPreview(event);
 expect(packets.length).toBeLessThan(40);
 const reader=new DailyPreviewAssembler();
 let result;
 for(const packet of packets)result=reader.read(packet);
 expect(result?.kind).toBe('inline-styles');
 expect(result?.kind==='inline-styles'&&result.styles.every((s,i)=>s.text===styles[i].text)&&result.styles.length===styles.length).toBe(true);
 expect(()=>packDailyPreview({kind:'html',tokens:[{kind:'text',text:'x'.repeat(4200000)}]})).toThrow();
 expect(()=>packDailyPreview({...event,styles:[...styles,...styles]})).toThrow();
});
it('rejects inconsistent sizes before an expanded stylesheet can reach the document',()=>{
 const styles=Array.from({length:9},(_,n)=>({id:String(n),url:'https://example.com/',text:'.rule{display:grid}'.repeat(24500)}));
 const packets=packDailyPreview({kind:'inline-styles',styles,manifest:true});
 const first=packets[0];
 if(first.kind!=='fragment'||!first.styleBytes)throw Error('Missing style compression');
 expect(()=>new DailyPreviewAssembler().read({...first,styleBytes:8*1024*1024+1})).toThrow();
 const reader=new DailyPreviewAssembler(),wrong=first.styleBytes-1;
 expect(()=>packets.forEach(packet=>reader.read({...packet,styleBytes:wrong} as typeof first))).toThrow();
});
