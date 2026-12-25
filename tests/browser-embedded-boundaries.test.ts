import {expect,test} from 'vitest';
import {DailyFeedbackExecutor} from '../src/shared/daily-chrome-feedback';
import {BrowserSourceNetwork} from '../src/server/browser/chrome/source-network';

test('an unsupported backend rejects child actions before touching a parent node',async()=>{
 let evaluations=0,dispatches=0;
 const executor=new DailyFeedbackExecutor({nativeDocumentId:'parent',evaluate:async<T>()=>{evaluations++;return undefined as T;},command:async()=>{dispatches++;}});
 await expect(executor.apply({kind:'click',nodeId:1,frameDocumentId:'child'},'lease',1,()=>{})).rejects.toMatchObject({status:422});
 expect(evaluations).toBe(0);expect(dispatches).toBe(0);
});

test('child native dispatch rechecks the live document after geometry resolution',async()=>{
 let evaluations=0,dispatches=0;
 const executor=new DailyFeedbackExecutor({nativeDocumentId:'child',evaluate:async<T>()=>{if(++evaluations===1)return {x:10,y:10} as T;throw Error('document changed before navigation notification');},command:async()=>{dispatches++;}});
 await expect(executor.apply({kind:'click',nodeId:1,frameDocumentId:'child'},'lease',1,()=>{})).rejects.toThrow('document changed');
 expect(dispatches).toBe(0);
});

test('resource recovery includes same-process child frames with their own frame IDs',async()=>{
 const requests:any[]=[],events:any[]=[],network=new BrowserSourceNetwork(async(method,params)=>{requests.push({method,...params});return {content:'body{color:red}',base64Encoded:false};},()=>undefined,event=>events.push(event));
 await network.hydrate({frame:{id:'main'},resources:[{url:'https://example.test/main.css',mimeType:'text/css'}],childFrames:[{frame:{id:'child'},resources:[{url:'https://example.test/child.css',mimeType:'text/css'}]}]},()=>true);
 expect(requests.map(r=>[r.frameId,r.url])).toEqual([['main','https://example.test/main.css'],['child','https://example.test/child.css']]);
 expect(events.filter(e=>e.kind==='network.end')).toHaveLength(2);network.dispose();
});
