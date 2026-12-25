import {expect,test,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import {DailyChromeSource} from '../src/server/browser/daily-chrome/source';
import type {ChromeSourcePort} from '../src/server/browser/chrome/source';
import {packChromeWire} from '../src/shared/chrome-wire';

test('a lost child delta triggers bounded read-only recovery without replaying input',async()=>{
 vi.useFakeTimers();const call=vi.fn<ChromeSourcePort['call']>(async()=>({})),source=new DailyChromeSource('source','owner',{call} as unknown as ChromeSourcePort),documentId=randomUUID(),frameDocumentId=randomUUID();
 const initial=JSON.stringify(packChromeWire({revision:0,title:'Child',url:'https://example.test/',nodes:[{id:1,tag:'body',children:[{id:2,text:'before'}]}]}));
 try{
  source.accept({kind:'source.navigation',documentId,url:'https://example.test/'});
  source.accept({kind:'source.frame',documentId,frameDocumentId,event:'initial',data:initial});
  source.accept({kind:'source.frame',documentId,frameDocumentId,event:'delta',data:JSON.stringify(packChromeWire({revision:2,ops:[{kind:'text',id:2,text:'after'}]}))});
  await vi.advanceTimersByTimeAsync(250);expect(call).toHaveBeenCalledTimes(1);expect(call.mock.calls[0]).toEqual(['owner','source',{kind:'resync'},{}]);
  await vi.advanceTimersByTimeAsync(20000);expect(call).toHaveBeenCalledTimes(2);expect(call.mock.calls.every(args=>(args[2] as any).kind==='resync')).toBe(true);
 }finally{source.dispose();vi.useRealTimers();}
});
