import {expect,it} from 'vitest';
import {packChromeWire,unpackChromeWire} from '../src/shared/chrome-wire.js';
it('round trips shared computed styles without repeating them on the wire',()=>{
 const value={documentId:'doc',revision:3,nodes:[{id:1,tag:'body',style:{display:'block',color:'rgb(0, 0, 0)'},children:Array.from({length:1000},(_,i)=>({id:i+2,tag:'p',style:{display:'block',color:'rgb(0, 0, 0)'},children:[{id:i+2000,text:'text'}]}))}]};
 const packed=packChromeWire(value),decoded=unpackChromeWire<typeof value>(JSON.parse(JSON.stringify(packed)));
 expect(decoded).toEqual(value);expect(packed.styles).toHaveLength(1);expect(JSON.stringify(packed).length).toBeLessThan(JSON.stringify(value).length*.65);
 expect(decoded.nodes[0].style).toBe(decoded.nodes[0].children[0].style);
});
it('rejects invalid versions, missing style references and excessive expansion',()=>{
 expect(()=>unpackChromeWire({version:2,styles:[],value:{}})).toThrow();
 expect(()=>unpackChromeWire({version:1,styles:[],value:{nodes:[{id:1,style:0}]}})).toThrow();
 const style={color:'x'.repeat(4000)},value={nodes:Array.from({length:5000},(_,i)=>({id:i+1,style:0}))};
 expect(()=>unpackChromeWire({version:1,styles:[style],value})).toThrow(/size|large|limit/i);
});
it('bounds depth and never treats attribute strings as dictionary references',()=>{
 const value={nodes:[{id:1,attrs:{title:'style',id:'0'},style:{display:'block'}}]};expect(unpackChromeWire(packChromeWire(value))).toEqual(value);
 let nested:any={};for(let i=0;i<410;i++)nested={children:[nested]};expect(()=>packChromeWire(nested)).toThrow();
});
it('preserves font face style strings alongside node style references',()=>{
 const value={nodes:[{id:1,style:{display:'block'},fonts:[{family:'Font',style:'normal',weight:'400',stretch:'normal',unicodeRange:'U+0-FF',resourceId:'font'}]}]};expect(unpackChromeWire(packChromeWire(value))).toEqual(value);
});
it('counts JSON escaping when bounding expanded strings',()=>{
 expect(()=>unpackChromeWire({version:1,styles:[],value:{nodes:[{id:1,text:'\u0000'.repeat(3*1024*1024)}]}})).toThrow(/size|limit/);
});
it('accepts bounded inline PNG backgrounds without relaxing CSS limits or aggregate expansion limits',()=>{
 const png='url("data:image/png;base64,'+'A'.repeat(140000)+'")';
 const wire=(text:string,name='background-image',copies=1)=>packChromeWire(Array.from({length:copies},()=>({style:{[name]:text}})));
 expect(unpackChromeWire(wire(png))).toEqual([{style:{'background-image':png}}]);
 for(const value of [png.replace('png','svg+xml'),png+';color:red',png.replace('data:image/png;base64,','https://example.test/'),png.replace('AAAA','%0a;'),png.replace('AAAA','A'.repeat(524288))])
  expect(()=>unpackChromeWire(wire(value))).toThrow(/style/);
 expect(()=>unpackChromeWire(wire(png,'--arbitrary'))).toThrow(/style/);
 expect(()=>unpackChromeWire(wire(png,'background-image',128))).toThrow(/size/);
});
