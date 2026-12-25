import {it,expect} from 'vitest';
import {randomUUID} from 'node:crypto';
import {BrowserStore} from '../src/server/browser/store';
import {createBrowserHandlers} from '../src/server/remote/browser';
import {executableHandlers} from '../src/server/remote/domain';
import {createRemoteDispatcher} from '../src/server/remote/dispatcher';
import {matchRemoteCall} from '../src/shared/remote/registry';
it('pages a real long browser conversation and bounds mutation receipts without changing its stored records',async()=>{
 const store=new BrowserStore(':memory:'),text='测'.repeat(12000),job=store.create({requestId:randomUUID(),text,model:'deepseek-v4-flash'});
 for(let n=0;n<250;n++){store.appendUser(job.id,text,randomUUID());store.finishTurn(job.id,text);}
 store.update(job.id,{status:'completed'});const original=store.get(job.id)!;
 const port={get:(id:string)=>{const row=store.get(id);if(!row)throw Object.assign(Error('Missing'),{status:404});return row;},message:(id:string,body:any)=>store.acceptMessage(id,body),list:()=>({jobs:store.recent(),total:1,configured:true}),history:()=>({jobs:store.archive(),total:1,configured:true})} as any;
 const dispatch=createRemoteDispatcher(executableHandlers(createBrowserHandlers(port))),context={accessMode:'local' as const,csrfToken:'fixture',signal:new AbortController().signal,assertAuthorized(){}};
 const call=async(method:string,path:string,body?:unknown)=>dispatch(matchRemoteCall(method,path,body)!,context),base='/api/browser/jobs/'+job.id;
 try{
  let response:any=await call('GET',base+'?pages=true');expect(response.status).toBe(200);expect(Buffer.byteLength(JSON.stringify(response))).toBeLessThan(4*1024*1024+1024);let all=response.body.messages,cursor=response.body.messagePage.before;
  while(cursor){response=await call('GET',base+'?pages=true&before='+encodeURIComponent(cursor));expect(Buffer.byteLength(JSON.stringify(response))).toBeLessThan(4*1024*1024+1024);all=[...response.body.messages,...all];cursor=response.body.messagePage.before;}
  expect(all.map((m:any)=>m.id)).toEqual(original.messages!.map(m=>m.id));expect((await call('GET',base+'?pages=true&before='+randomUUID())).status).toBe(404);
  const request={requestId:randomUUID(),text:'A new synthetic turn',model:'deepseek-v4-flash',expectedTurnId:original.currentTurnId};const sent:any=await call('POST',base+'/messages?pages=true',request);expect(sent.status).toBe(202);expect(Buffer.byteLength(JSON.stringify(sent))).toBeLessThan(4*1024*1024+1024);expect(sent.body.messageReceipt).toMatchObject({id:request.requestId,text:request.text});
  const lookup:any=await call('GET',base+'?pages=true&requestId='+original.messages![0].id);expect(lookup.body.messageReceipt).toMatchObject({id:original.messages![0].id,text});
  const file:any=await call('GET',base+'/record');expect(file.kind).toBe('file');expect(JSON.parse(Buffer.from(file.file.bytes).toString()).messages).toEqual(store.get(job.id)!.messages);expect(JSON.parse(Buffer.from(file.file.bytes).toString()).files).toBeUndefined();
  const large=store.record(job.id)!;large.job.view={title:'Synthetic',summary:'Large boundary',cards:[{id:'large',kind:'facts',title:'Adversarial boundary',items:['测'.repeat(3*1024*1024)]}]};store.save(large);
  const bounded:any=await call('GET',base+'?pages=true');expect(bounded.body.displayLimited).toBe(true);expect(bounded.body.recordUrl).toBe(base+'/record');expect(Buffer.byteLength(JSON.stringify(bounded))).toBeLessThan(4*1024*1024+1024);expect(store.get(job.id)!.view!.cards).toHaveLength(1);
 }finally{store.close();}
},30000);
