import {expect,it} from 'vitest';
import {clampToolRect,placeUwByLauncher} from '../src/client/tool-window-geometry';

it('keeps titles reachable after viewport shrink even below the preferred minimum',()=>{
 expect(clampToolRect({x:1000,y:700,width:1120,height:900},{x:0,y:0,width:320,height:640},{width:360,height:300})).toEqual({x:0,y:0,width:320,height:640});
});
it('respects viewport offsets without moving usable content unnecessarily',()=>{
 expect(clampToolRect({x:0,y:0,width:100,height:100},{x:20,y:40,width:300,height:250},{width:80,height:60})).toEqual({x:20,y:40,width:100,height:100});
 expect(clampToolRect({x:50,y:70,width:100,height:100},{x:20,y:40,width:300,height:250},{width:80,height:60})).toEqual({x:50,y:70,width:100,height:100});
});
it('expands an undersized rectangle while keeping its bottom and right inside the viewport',()=>{
 expect(clampToolRect({x:300,y:600,width:0,height:10},{x:0,y:0,width:320,height:640},{width:280,height:300})).toEqual({x:40,y:340,width:280,height:300});
});
it('handles temporarily empty viewport measurements without NaN or negative dimensions',()=>{
 expect(clampToolRect({x:NaN,y:NaN,width:NaN,height:NaN},{x:10,y:20,width:0,height:0},{width:280,height:300})).toEqual({x:10,y:20,width:0,height:0});
});

it('opens below a high launcher in a narrow, offset viewport',()=>{
 const rect=placeUwByLauncher({x:900,y:0,width:380,height:540},{x:130,y:110,width:46,height:46},{x:20,y:80,width:340,height:550},{width:280,height:240});
 expect(rect).toEqual({x:20,y:164,width:340,height:466});
});

it('keeps the panel usable when none of the four sides can fit its minimum size',()=>{
 const bounds={x:20,y:60,width:230,height:185};
 expect(placeUwByLauncher({x:900,y:0,width:380,height:540},{x:105,y:135,width:46,height:46},bounds,{width:280,height:240})).toEqual(bounds);
});
