import {expect,it} from 'vitest';import type {CDPSession} from 'playwright-core';import {readLoadedChromeImages} from '../src/server/browser/chrome/loaded-image';
it('does not buffer unknown, oversized or non-image cached resources',async()=>{
 let buffered=0;const session={send:async(method:string)=>{if(method==='Page.enable')return {};if(method==='Page.getResourceTree')return {frameTree:{frame:{id:'source'},resources:[{url:'https://source/a',mimeType:'text/html',contentSize:20},{url:'https://source/b',mimeType:'image/png',contentSize:4194305},{url:'https://source/c',mimeType:'image/png'}]}};if(method==='Page.getResourceContent'){buffered++;throw Error('must remain unbuffered');}throw Error(method);}} as unknown as CDPSession;
 expect(await readLoadedChromeImages(session,['https://source/a','https://source/b','https://source/c'])).toEqual([]);expect(buffered).toBe(0);
});
it('bounds actual returned payloads even when source cache metadata understates their size',async()=>{
 const session={send:async(method:string)=>{if(method==='Page.enable')return {};if(method==='Page.getResourceTree')return {frameTree:{frame:{id:'source'},resources:[{url:'https://source/a',mimeType:'image/png',contentSize:20}]}};if(method==='Page.getResourceContent')return {base64Encoded:true,content:'A'.repeat(5600000)};throw Error(method);}} as unknown as CDPSession;
 expect(await readLoadedChromeImages(session,['https://source/a'])).toEqual([]);
});
