import {expect,it,vi} from 'vitest';
import {packChromeWire} from '../src/shared/chrome-wire';
import {DailyChromeSource} from '../src/server/browser/daily-chrome/source';
import type {ChromeSourcePort} from '../src/server/browser/chrome/source';
const snapshot=(revision=0)=>JSON.stringify(packChromeWire({documentId:'native',revision,url:'https://fixture.test/',title:'page',nodes:[{id:1,tag:'body',children:[{id:2,text:'content '+revision}]}]}));
function setup(call:ChromeSourcePort['call']){const source=new DailyChromeSource('tab','owner',{call} as ChromeSourcePort);source.accept({kind:'source.navigation',documentId:'native',url:'https://fixture.test/'});source.accept({kind:'source.initial',documentId:'native',data:snapshot()});return source;}
const invalid={kind:'source.delta' as const,documentId:'native',data:JSON.stringify(packChromeWire({revision:2,ops:[]}))};
it('recovers a missing document delta with a read-only snapshot request and continues updates',async()=>{
 vi.useFakeTimers();const commands:string[]=[];const source=setup(async(_o,_id,command)=>{commands.push(command.kind);source.accept({kind:'source.initial',documentId:'native',data:snapshot(3)});return {};});
 try{source.accept(invalid);await vi.advanceTimersByTimeAsync(1000);expect(commands).toEqual(['resync']);expect(source.state.error).toBeUndefined();expect(source.snapshot().nodes[0].children?.[0].text).toBe('content 3');source.accept({kind:'source.delta',documentId:'native',data:JSON.stringify(packChromeWire({revision:4,ops:[{kind:'text',id:2,text:'live again'}]}))});expect(source.snapshot().nodes[0].children?.[0].text).toBe('live again');}finally{source.dispose();vi.useRealTimers();}
});
it('coalesces repeated failures and bounds automatic recovery when no valid snapshot arrives',async()=>{
 vi.useFakeTimers();const commands:string[]=[];const source=setup(async(_o,_id,command)=>{commands.push(command.kind);return {};});
 try{for(let n=0;n<20;n++)source.accept(invalid);await vi.advanceTimersByTimeAsync(30000);expect(commands).toEqual(['resync','resync']);expect(source.state.error).toBeTruthy();source.dispose();await vi.advanceTimersByTimeAsync(30000);expect(commands).toHaveLength(2);}finally{source.dispose();vi.useRealTimers();}
});
it('cancels pending recovery when the source navigates or closes',async()=>{
 vi.useFakeTimers();const commands:string[]=[];const source=setup(async(_o,_id,command)=>{commands.push(command.kind);return {};});
 try{source.accept(invalid);source.accept({kind:'source.navigation',documentId:'next',url:'https://fixture.test/next'});await vi.advanceTimersByTimeAsync(30000);expect(commands).toEqual([]);source.accept({kind:'source.initial',documentId:'next',data:snapshot()});source.accept({...invalid,documentId:'next'});source.dispose();await vi.advanceTimersByTimeAsync(30000);expect(commands).toEqual([]);}finally{source.dispose();vi.useRealTimers();}
});
