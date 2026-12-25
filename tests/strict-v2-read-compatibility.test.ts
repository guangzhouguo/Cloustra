import {it,expect} from 'vitest';
import {readCollectionWindow} from '../src/client/collection-pages';
import {readSidebarPages} from '../src/client/codex-display-pages';
const strict=()=>Object.assign(Error('请求参数不正确。'),{status:400});
it('retains negotiated legacy v2 pagination for collection and sidebar continuation',async()=>{
 for(const kind of ['collection','sidebar']){
  const urls:string[]=[];const read=async(path:string)=>{urls.push(path);const q=new URL(path,'https://fixture.invalid').searchParams;if(q.has('pages'))throw strict();const next=q.has('cursor');return kind==='collection'?{items:[next?'second':'first'],total:2,nextCursor:next?null:'next'}:{sections:[{id:'section',threads:[next?'second':'first'],projects:[]}],loaded:1,nextCursor:next?null:'next',partial:!next,note:''};};
  const value:any=kind==='collection'?await readCollectionWindow('/items',2,undefined,undefined,read):await readSidebarPages('/sidebar',2,read);
  expect(kind==='collection'?value.items:value.sections[0].threads).toEqual(['first','second']);expect(urls).toEqual([`/${kind==='collection'?'items':'sidebar'}?pages=true`,`/${kind==='collection'?'items':'sidebar'}`,`/${kind==='collection'?'items':'sidebar'}?cursor=next`]);
 }
});
it('reads prior v2 UW message and task continuations after one strict-query negotiation',async()=>{
 const {readUwWindow}=await import('../src/client/UwWorkspace'),thread='synthetic-thread',paths:string[]=[];
 const read=async(path:string):Promise<any>=>{paths.push(path);const q=new URL(path,'https://fixture.invalid').searchParams;if(q.has('pages'))throw strict();return {threadId:thread,messages:[{threadId:thread,id:q.has('before')?'old-message':'current-message'}],tasks:[{threadId:thread,id:q.has('taskBefore')?'old-task':'current-task'}],messagePage:{before:q.size?null:'message'},taskPage:{before:q.size?null:'task'}};};
 const result=await readUwWindow(thread,{messages:2,tasks:2},undefined,read);expect(result.messages.map(m=>m.id)).toEqual(['old-message','current-message']);expect(result.tasks.map(t=>t.id)).toEqual(['current-task','old-task']);expect(paths.map(path=>path.split('?')[1]??'')).toEqual(['pages=true','','before=message','taskBefore=task']);
});
it.each([{status:401,message:'请求参数不正确。'},{status:400,message:'other failure'},{status:503,message:'请求参数不正确。'}])('never negotiates unrelated read failure %j',async failure=>{
 const {readPaged}=await import('../src/client/paged-read');let count=0;await expect(readPaged('/items',async()=>{count++;throw Object.assign(Error(failure.message),{status:failure.status});})).rejects.toMatchObject(failure);expect(count).toBe(1);
});
