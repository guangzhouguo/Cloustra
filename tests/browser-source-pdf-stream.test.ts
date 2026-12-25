import {expect,test} from 'vitest';
import {BrowserSourceNetwork} from '../src/server/browser/chrome/source-network';
import type {DailyChromeEvent} from '../src/shared/daily-chrome';
test('reads a split PDF header through the owned Chrome cache without forwarding viewer HTML',async()=>{
 const parts=[Buffer.from('%P'),Buffer.from('DF-1.4\nbody')],events:DailyChromeEvent[]=[],calls:Array<{method:string;params:unknown}>=[];
 const source=new BrowserSourceNetwork(async(method,params)=>{calls.push({method,params});if(method==='Network.loadNetworkResource')return {resource:{success:true,httpStatusCode:200,stream:'owned-stream'}};if(method==='IO.read'){const bytes=parts.shift()!;return {data:bytes.toString('base64'),base64Encoded:true,eof:parts.length===0};}if(method==='IO.close')return {};throw Error(method);},()=> 'main',event=>events.push(event));
 source.event('Network.responseReceived',{requestId:'pdf',type:'Document',frameId:'main',response:{url:'https://example.org/file.pdf',mimeType:'application/pdf',status:200}});source.event('Network.loadingFinished',{requestId:'pdf'});
 await expect.poll(()=>events.some(event=>event.kind==='network.end')).toBe(true);expect(Buffer.concat(events.flatMap(event=>event.kind==='network.chunk'?[Buffer.from(event.data,'base64')]:[])).toString()).toBe('%PDF-1.4\nbody');
 expect(calls.find(call=>call.method==='Network.loadNetworkResource')).toMatchObject({params:{url:'https://example.org/file.pdf',frameId:'main',options:{disableCache:false,includeCredentials:true}}});expect(calls.at(-1)?.method).toBe('IO.close');source.dispose();
});
