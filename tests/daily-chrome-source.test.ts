import {describe,it,expect} from 'vitest';
import {randomUUID} from 'node:crypto';
import {DailyChromeHost} from '../src/server/browser/daily-chrome/host';
import {dailyChromeFixture} from './helpers/daily-chrome-fixture';
import {packChromeWire} from '../src/shared/chrome-wire';
describe('daily source port',()=>{
 it('provides progressive source state and ordered canonical deltas without waiting for load',async()=>{
  const f=await dailyChromeFixture(),host=new DailyChromeHost(f.bridge);try{const source=await host.open('owner','https://example.com/'),rawId=randomUUID();
   f.emit(source.id,{kind:'source.navigation',documentId:rawId,url:'https://example.com/'});
   f.emit(source.id,{kind:'source.delta',documentId:rawId,data:JSON.stringify(packChromeWire({documentId:rawId,revision:1,appliedLeaseId:null,appliedSeq:0,ops:[{kind:'text',id:2,text:'new'}]}))});
   f.emit(source.id,{kind:'source.initial',documentId:rawId,data:JSON.stringify(packChromeWire({documentId:rawId,revision:0,title:'first',url:'https://example.com/',nodes:[{id:1,tag:'body',children:[{id:2,text:'old'}]}]}))});
   await expect.poll(()=>source.snapshot().revision).toBe(1);expect(source.snapshot().nodes[0].children?.[0].text).toBe('new');expect(source.changes(0)[0].revision).toBe(1);
   f.emit(source.id,{kind:'source.metadata',url:'https://example.com/',title:'updated',loading:false});await expect.poll(()=>source.state.title).toBe('updated');expect(source.state.loading).toBe(false);
  }finally{host.dispose();await f.close();}
 });
 it('replaces a document as soon as new network data starts and ignores a stale collector generation',async()=>{
  const f=await dailyChromeFixture(),host=new DailyChromeHost(f.bridge);try{const source=await host.open('owner'),rawId=randomUUID(),old=source.state.documentId;
   f.emit(source.id,{kind:'network.response',requestId:'old',url:'https://example.com/old',mime:'text/html',status:200,mainDocument:true});f.emit(source.id,{kind:'source.navigation',documentId:rawId,url:'https://example.com/old'});f.emit(source.id,{kind:'network.response',requestId:'r',url:'https://example.com/new',mime:'text/html',status:200,mainDocument:true,streaming:true});await expect.poll(()=>source.state.documentId!==old).toBe(true);
   f.emit(source.id,{kind:'source.delta',documentId:rawId,data:JSON.stringify({documentId:rawId,revision:99,ops:[]})});await new Promise(r=>setTimeout(r,10));expect(source.snapshot().revision).toBe(0);expect(source.state.error).toBeUndefined();
  }finally{host.dispose();await f.close();}
 });
 it('keeps response bytes before canonical collection and allows only the bound owner',async()=>{
  const f=await dailyChromeFixture(),host=new DailyChromeHost(f.bridge);try{const source=await host.open('a');expect(()=>host.get('b',source.id)).toThrow(/设备/);
   f.emit(source.id,{kind:'network.response',requestId:'style',url:'https://example.com/a.css',mime:'text/css',status:200,streaming:true});f.emit(source.id,{kind:'network.chunk',requestId:'style',data:Buffer.from('body{color:red}').toString('base64')});f.emit(source.id,{kind:'network.end',requestId:'style'});
   await expect.poll(()=>source.resources.byUrl('https://example.com/a.css')?.complete).toBe(true);expect(source.resources.byUrl('https://example.com/a.css')?.bytes.toString()).toBe('body{color:red}');
  }finally{host.dispose();await f.close();}
 });
});
