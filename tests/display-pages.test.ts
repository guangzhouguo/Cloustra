import {it,expect} from 'vitest';
import {readCollectionWindow} from '../src/client/collection-pages';
import {mergeMessagePage,prependMessagePage} from '../src/client/message-pages';
import type {Bootstrap} from '../src/shared/types';
const message=(n:number)=>({id:String(n),sequence:n,text:'text'+n,role:'assistant' as const,createdAt:'',taskId:null});
const boot=(from:number,to:number,before:string|null)=>({messages:Array.from({length:to-from+1},(_,i)=>message(from+i)),messagePage:{before,hasMore:before!==null}} as Bootstrap);
it('retains loaded message history across recent refreshes and fills a disjoint gap via its real cursor',()=>{
 const old=boot(1,3,null),fresh=boot(3,5,'3');expect(mergeMessagePage(old,fresh)).toMatchObject({messages:[1,2,3,4,5].map(message),messagePage:{before:null,hasMore:false}});
 const gap=mergeMessagePage(old,boot(6,8,'6'));expect(gap.messagePage?.before).toBe('6');
 const filled=prependMessagePage(gap,{items:[3,4,5].map(message),before:'3',hasMore:true});expect(filled.messages.map(m=>m.sequence)).toEqual([1,2,3,4,5,6,7,8]);
 expect(mergeMessagePage(old,{messages:[message(9)]} as Bootstrap).messages).toEqual([message(9)]);
});
it('reads only the explicitly opened collection window and supports old hosts without continuation',async()=>{
 const calls:string[]=[],read=async(path:string)=>{calls.push(path);return path.includes('cursor=next')?{items:[{id:'b'}],nextCursor:'last',total:3}:{items:[{id:'a'}],nextCursor:'next',total:3};};
 expect(await readCollectionWindow('/api/paint/library',1,undefined,undefined,read)).toEqual({items:[{id:'a'}],nextCursor:'next',total:3});expect(calls).toHaveLength(1);
 expect(await readCollectionWindow('/api/paint/library',2,undefined,undefined,read)).toEqual({items:[{id:'a'},{id:'b'}],nextCursor:'last',total:3});
 expect(await readCollectionWindow('/api/paint/library',3,undefined,{items:[{id:'legacy'}]},read)).toEqual({items:[{id:'legacy'}],nextCursor:null,total:1});
});
it('rejects a changed collection before publishing a partial new window',async()=>{
 const previous=[{id:'retained'}];let published=previous;
 await expect(readCollectionWindow('/api/paint/library',2,undefined,{items:[{id:'new'}],nextCursor:'changed'},async()=>{throw Object.assign(Error('Changed'),{status:409});}).then(value=>{published=value.items as any;})).rejects.toMatchObject({status:409});expect(published).toBe(previous);
});

it('collects complete delivery pages atomically and limits legacy compatibility to a strict-query 400',async()=>{
 const {readDeliveryPages}=await import('../src/client/codex-display-pages');
 const calls:string[]=[];const ids=Array.from({length:11},(_,n)=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0'));
 const result=await readDeliveryPages('/api/apps/codex/sessions/fixture/deliveries?requestIds='+ids.join(','),async path=>{calls.push(path);if(path.includes('pages=true'))throw Object.assign(Error('请求参数不正确。'),{status:400});return new URL(path,'https://fixture.invalid').searchParams.get('requestIds')!.split(',').map(requestId=>({requestId,text:'original'}));});
 expect(result.map(row=>row.requestId)).toEqual(ids);expect(calls).toHaveLength(4);expect(calls.slice(1).every(path=>!path.includes('pages='))).toBe(true);
 let count=0;await expect(readDeliveryPages('/api/apps/codex/sessions/fixture/deliveries',async()=>{count++;throw Object.assign(Error('Pairing rejected'),{status:403});})).rejects.toThrow('Pairing rejected');expect(count).toBe(1);
});

it('preserves previously loaded browser history and exposes gaps after a disjoint live update',async()=>{
 const {mergeBrowserDisplay,prependBrowserDisplay}=await import('../src/client/browser-display-pages');
 const make=(ids:string[],before:string|null)=>({id:'job',messages:ids.map(id=>({id,text:id,sequence:Number(id)})),messagePage:{before,hasMore:!!before}} as any);
 const previous=make(['1','2','3'],'1'),next=make(['3','4'],'3');expect(mergeBrowserDisplay(previous,next).messages?.map(row=>row.id)).toEqual(['1','2','3','4']);expect(mergeBrowserDisplay(previous,next).messagePage?.before).toBe('1');
 const gap=mergeBrowserDisplay(previous,make(['8'],'8'));expect(gap.messagePage?.before).toBe('8');expect(prependBrowserDisplay(gap,make(['4','5','6','7'],'4')).messages?.map(row=>row.id)).toEqual(['1','2','3','4','5','6','7','8']);
});

it('keeps sidebar groups in order and does not publish or mutate a cached window if a later revision changes',async()=>{
 const {readSidebarPages}=await import('../src/client/codex-display-pages');
 const initial:any={sections:[{id:'section',threads:[],projects:[{id:'p',rootPaths:['/synthetic'],threads:[{id:'a'}]}]}],loaded:1,nextCursor:'next',partial:true,note:''};
 const second:any={sections:[{id:'section',threads:[],projects:[{id:'p',rootPaths:['/synthetic'],threads:[{id:'b'}]}]}],loaded:1,nextCursor:null,partial:false,note:''};
 const read=async(path:string)=>path.includes('cursor=')?second:initial;
 expect((await readSidebarPages('/api/apps/codex/sidebar',2,read)).sections[0].projects[0].threads.map(row=>row.id)).toEqual(['a','b']);
 expect(initial.sections[0].projects[0].threads).toHaveLength(1);
 await expect(readSidebarPages('/api/apps/codex/sidebar',2,async path=>{if(path.includes('cursor='))throw Object.assign(Error('Changed'),{status:409});return initial;})).rejects.toMatchObject({status:409});
 expect(initial.sections[0].projects[0].threads).toHaveLength(1);
});
it('retries only a rejected paging GET on the same old host and never retries authorization/network failures',async()=>{
 const paths:string[]=[];const value=await readCollectionWindow('/api/paint/library',1,undefined,undefined,async path=>{paths.push(path);if(path.includes('pages=true'))throw Object.assign(Error('请求参数不正确。'),{status:400});return {items:[{id:'legacy'}]};});expect(value.items).toEqual([{id:'legacy'}]);expect(paths).toEqual(['/api/paint/library?pages=true','/api/paint/library']);
 for(const status of [403,503]){let count=0;await expect(readCollectionWindow('/api/paint/library',1,undefined,undefined,async()=>{count++;throw Object.assign(Error('blocked'),{status});})).rejects.toThrow('blocked');expect(count).toBe(1);}
});
