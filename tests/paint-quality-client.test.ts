import {expect,it,vi,afterEach} from 'vitest';
import {readPaintQuality,savePaintQuality,paintSelection} from '../src/client/paint-quality';
afterEach(()=>vi.unstubAllGlobals());
it('restores supported device preferences and ignores damaged or unsupported values',()=>{
 const storage={getItem:()=>'{"overviewScale":0.2,"scale":0.25}',setItem:vi.fn()};vi.stubGlobal('localStorage',storage);
 expect(readPaintQuality()).toEqual({overviewScale:0.2,scale:.25});
 storage.getItem=()=>'{"overviewScale":99,"scale":0}';expect(readPaintQuality()).toEqual({overviewScale:.2,scale:1});
 storage.getItem=()=>'{broken';expect(readPaintQuality()).toEqual({overviewScale:.2,scale:1});
 savePaintQuality({overviewScale:0.1,scale:.5});expect(storage.setItem.mock.calls[0][1]).toBe('{"overviewScale":0.1,"scale":0.5}');
});
it('uses a lighter initial canvas on touch devices without overriding saved full precision',()=>{
 vi.stubGlobal('window',{matchMedia:()=>({matches:true})});
 const storage={getItem:()=>null as string|null};vi.stubGlobal('localStorage',storage);
 expect(readPaintQuality()).toEqual({overviewScale:.1,scale:.5});
 storage.getItem=()=>'{"overviewScale":1,"scale":1}';
 expect(readPaintQuality()).toEqual({overviewScale:1,scale:1});
 storage.getItem=()=>'{broken';
 expect(readPaintQuality()).toEqual({overviewScale:.1,scale:.5});
});
it('aligns a reduced selection to original pixels and clamps it within the source',()=>{
 expect(paintSelection([123,55,801,599],{width:4096,height:3072},.25)).toEqual({rect:{x:120,y:52,width:800,height:596},scale:.25});
 expect(paintSelection([4000,3000,500,500],{width:4096,height:3072},.5)).toEqual({rect:{x:4000,y:3000,width:96,height:72},scale:.5});
 expect(paintSelection([10,20,4000,4000],{width:4096,height:3072},1)).toEqual({rect:{x:10,y:20,width:2048,height:2048},scale:1});
 expect(paintSelection([0,0,1,1],{width:1,height:1},.25)).toEqual({rect:{x:0,y:0,width:1,height:1},scale:1});
 expect(paintSelection([1301,0,8,8],{width:1302,height:8},.25)).toEqual({rect:{x:1301,y:0,width:1,height:8},scale:1});
});
it('keeps an existing original-pixel edit preference when switching to percentage overviews',()=>{
 vi.stubGlobal('window',{matchMedia:()=>({matches:true})});
 vi.stubGlobal('localStorage',{getItem:(key:string)=>key.endsWith('.v1')?'{"overviewSize":1024,"scale":1}':null});
 expect(readPaintQuality()).toEqual({overviewScale:.1,scale:1});
});
