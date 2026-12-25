import {expect,it} from 'vitest';
import {readTownLayout,saveTownLayout} from '../src/client/town/town-state';
import {normalizeOfficeBounds,officeBounds} from '../src/client/town/office-layout';
import {officeSessionId,officeSessionUrl} from '../src/client/town/office-session';
const id='11111111-1111-4111-8111-111111111111';
it('migrates column-only layouts without losing the mapped sessions',()=>{
 let raw=JSON.stringify({version:1,windows:[id],columns:3,assignments:{}});
 const storage={getItem:()=>raw,setItem:(_key:string,value:string)=>{raw=value;}};
 const layout=readTownLayout(storage,'x');expect(layout.windows).toEqual([id]);expect(layout.positions).toEqual({});
 const rect=officeBounds(layout,id,0,390);expect(rect.width).toBeLessThanOrEqual(390);expect(rect.x).toBeGreaterThanOrEqual(0);
 saveTownLayout(storage,'x',{...layout,positions:{[id]:{x:125,y:57,width:740,height:610}}});
 expect(readTownLayout(storage,'x').positions[id]).toEqual({x:125,y:57,width:740,height:610});
});
it('rejects nonfinite geometry and bounds invalid sizes and negative positions',()=>{
 expect(normalizeOfficeBounds({x:Infinity,y:0,width:500,height:500})).toBeNull();
 expect(normalizeOfficeBounds({x:-30,y:-20,width:1,height:1})).toEqual({x:0,y:0,width:320,height:360});
 expect(normalizeOfficeBounds({x:12,y:24,width:800,height:900})).toEqual({x:12,y:24,width:800,height:900});
});
it('keeps the selected computer and preview release while removing unrelated navigation',()=>{
 const url=new URL(officeSessionUrl('https://example.com/computers/'+id+'/?town=1&session=old&app=paint#invite=secret',id));
 expect(url.origin+url.pathname).toBe('https://example.com/computers/'+id+'/');
 expect([...url.searchParams.entries()]).toEqual([['app','codex'],['workspaceSession',id],['officeSession',id]]);expect(url.hash).toBe('');
 expect(new URL(officeSessionUrl('http://127.0.0.1:4327/_developer-preview/r/build-1/?town=1',id)).pathname).toBe('/_developer-preview/r/build-1/');
 expect(officeSessionId('?officeSession='+id)).toBe(id);
 expect(officeSessionId('?officeSession=bad')).toBeNull();
 expect(officeSessionId('?officeSession='+id+'&officeSession='+id)).toBeNull();
});
