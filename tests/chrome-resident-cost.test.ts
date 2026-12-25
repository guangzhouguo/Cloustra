import {expect,it,vi} from 'vitest';
import {residentTabCost} from '../src/client/chrome-browser/resident-tabs.js';
import type {ChromeDelta,ChromeSnapshot} from '../src/shared/chrome-browser.js';
it('does not serialize unchanged collected deltas again on every UI notification',()=>{
 const snapshot:ChromeSnapshot={documentId:'doc',revision:0,title:'Page',url:'https://fixture.test/',nodes:[{id:1,tag:'body'}]},deltas:ChromeDelta[]=[{documentId:'doc',revision:1,appliedLeaseId:null,appliedSeq:0,ops:[{kind:'insert',parent:1,before:null,node:{id:2,text:'x'.repeat(100000)}}]}];
 const expected=residentTabCost(snapshot,deltas),stringify=vi.spyOn(JSON,'stringify');try{for(let n=0;n<10;n++)expect(residentTabCost(snapshot,[...deltas])).toBe(expected);expect(stringify).not.toHaveBeenCalled();}finally{stringify.mockRestore();}
});
it('keeps the resident memory estimate conservative while styles are compact on the wire',()=>{
 const style={display:'block',color:'rgb(0, 0, 0)','font-family':'Times New Roman'},snapshot:ChromeSnapshot={documentId:'doc',revision:0,title:'Page',url:'https://fixture.test/',nodes:[{id:1,tag:'body',children:Array.from({length:1000},(_,i)=>({id:i+2,tag:'p',style}))}]};
 expect(residentTabCost(snapshot,[])).toBeGreaterThanOrEqual(JSON.stringify(snapshot).length*2);
});
