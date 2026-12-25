import {it,expect} from 'vitest';
import {DailyContentLoader} from '../src/server/browser/daily-chrome/content-load';
it('coalesces repeated end-of-list demands without sending a phone scroll position',async()=>{
 let calls=0;const source={state:{documentId:'doc'},nativeDocumentId:'native',capture:{revision:1},evaluate:async(expression:string)=>{calls++;expect(expression).not.toContain('phoneScroll');return {height:1000};}},loader=new DailyContentLoader(source);await loader.request({documentId:'doc',nodeId:1,generation:1},()=>{});await loader.request({documentId:'doc',nodeId:1,generation:1},()=>{});await loader.request({documentId:'doc',nodeId:1,generation:2},()=>{});expect(calls).toBe(1);source.capture.revision++;await loader.request({documentId:'doc',nodeId:1,generation:3},()=>{});expect(calls).toBe(2);
});
it('rejects a demand completed after the source document changed',async()=>{
 let finish!:(value:any)=>void;const source={state:{documentId:'doc'},nativeDocumentId:'native',capture:{revision:1},evaluate:async()=>new Promise<any>(r=>{finish=r;})},loader=new DailyContentLoader(source),pending=loader.request({documentId:'doc',nodeId:1,generation:1},()=>{});await Promise.resolve();source.state.documentId='another';finish({height:1000});await expect(pending).rejects.toMatchObject({status:409});
});
