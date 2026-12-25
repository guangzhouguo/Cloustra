import {it,expect,vi} from 'vitest';
import {ChromeFonts} from '../src/server/browser/chrome/fonts.js';
const tick=async()=>{for(let i=0;i<200;i++)await Promise.resolve();};
const face=(i:number)=>({fontFamily:'Family '+i,fontStyle:'normal',fontWeight:'400',fontStretch:'normal',unicodeRange:'U+0-10FFFF',src:'https://fixture.test/font-'+i+'.woff2'});
it('bounds a burst of already-loaded font faces and fetches one bounded resource at a time',async()=>{
 let emit=(event:any)=>{},release=()=>{};const bytes=Buffer.from('wOF2'),stored=new Map<string,string>(),evaluate=vi.fn(async()=>{await new Promise<void>(r=>release=r);return bytes.toString('base64');}),page:any={url:()=> 'https://fixture.test/',context:()=>({newCDPSession:async()=>({on:(_name:string,fn:any)=>emit=fn,send:async()=>{},detach:async()=>{}})}),evaluate};
 const fonts=new ChromeFonts(page,'doc',url=>stored.get(url),(url)=>stored.set(url,'id-'+stored.size),()=>{});
 try{await tick();for(let i=0;i<40;i++)emit({font:face(i)});await tick();expect(evaluate).toHaveBeenCalledTimes(1);evaluate.mockImplementation(async()=>bytes.toString('base64'));release();await tick();expect(fonts.manifest()).toHaveLength(32);}finally{fonts.close();release();}
});
it('retains distinct aliases sharing one byte resource',async()=>{
 let emit=(event:any)=>{};const page:any={url:()=> 'https://fixture.test/',context:()=>({newCDPSession:async()=>({on:(_name:string,fn:any)=>emit=fn,send:async()=>{},detach:async()=>{}})}),evaluate:vi.fn(async()=>{})},fonts=new ChromeFonts(page,'doc',()=> 'shared-resource',()=>{},()=>{});
 try{await tick();emit({font:face(1)});emit({font:{...face(1),fontFamily:'Alias B'}});await tick();expect(fonts.manifest().map(f=>f.family)).toEqual(['Family 1','Alias B']);expect(new Set(fonts.manifest().map(f=>f.resourceId)).size).toBe(1);}finally{fonts.close();}
});
