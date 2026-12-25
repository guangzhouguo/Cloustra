import {it,expect} from 'vitest';
import {randomUUID} from 'node:crypto';
import {UwStore} from '../src/server/uw/store';
import {UwService} from '../src/server/uw/service';
import {createUwHandlers} from '../src/server/uw/routes';
import {executableHandlers} from '../src/server/remote/domain';
import {createRemoteDispatcher} from '../src/server/remote/dispatcher';
import {matchRemoteCall} from '../src/shared/remote/registry';
it('bounds UW final display pages while retaining every message, task and authorized turn source',async()=>{
 const store=new UwStore(':memory:'),thread=randomUUID(),other=randomUUID(),text='测'.repeat(50000);
 const items=Array.from({length:201},(_,n)=>({id:String(n),kind:'agentMessage',role:'assistant',text:'测'.repeat(32768),timestamp:null,sourceText:'RAW'+n}));
 const adapter={read:async(id:string)=>({session:{id,archived:false},items:[],totalItems:0}),readTurn:async()=>({status:'completed',items})} as any;
 const uw=new UwService({store,adapter,codexSync:{} as any,driverFactory:async()=>{throw Error('No model');},projectRoot:'/synthetic',dataDir:'/synthetic'});
 const messages=[];for(let n=0;n<110;n++){const task=store.create(thread,{requestId:randomUUID(),text},'deepseek-v4-flash');messages.push(store.listMessages(thread).at(-1)!);messages.push(store.addMessage(task,'assistant',text,[],'turn'));}
 const foreign=store.create(other,{requestId:randomUUID(),text:'foreign'},'deepseek-v4-flash');
 const handlers=createUwHandlers({uw,adapter,store:{getAttachment:()=>null},images:{project:async(detail:unknown)=>detail} as any});
 const dispatch=createRemoteDispatcher(executableHandlers(handlers));const context={accessMode:'local' as const,csrfToken:'fixture',signal:new AbortController().signal,assertAuthorized(){}};
 const get=async(path:string)=>dispatch(matchRemoteCall('GET',path)!,context);const base='/api/uw/codex/sessions/'+thread;
 try{
  expect((await get(base)).status).toBe(413);
  const first:any=await get(base+'?pages=true');expect(first.status).toBe(200);expect(Buffer.byteLength(JSON.stringify(first))).toBeLessThan(4*1024*1024+1024);
  let result=first.body,all=[...result.messages],tasks=[...result.tasks],cursor=result.messagePage.before;
  while(cursor){const page:any=await get(base+'?pages=true&before='+cursor);expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThan(4*1024*1024+1024);all=[...page.body.messages,...all];cursor=page.body.messagePage.before;}
  cursor=result.taskPage.before;while(cursor){const page:any=await get(base+'?pages=true&taskBefore='+cursor);tasks.push(...page.body.tasks);cursor=page.body.taskPage.before;}
  expect(all.map((m:any)=>m.id)).toEqual(messages.map(m=>m.id));expect(new Set(tasks.map((t:any)=>t.id)).size).toBe(110);expect(result.activeTaskCount).toBe(110);
  const last=all.at(-1);expect(last.textTruncated).toBe(true);expect(last.source.truncated).toBe(true);
  const full:any=await get(last.textUrl);expect(Buffer.from(full.file.bytes).toString()).toBe(text);
  const source:any=await get(last.source.originalUrl);expect(JSON.parse(Buffer.from(source.file.bytes).toString()).items).toHaveLength(201);expect(JSON.parse(Buffer.from(source.file.bytes).toString()).items.map((row:any)=>row.text)).toEqual(items.map(row=>row.sourceText));
  expect((await get(base+'/messages/'+store.listMessages(other)[0].id+'/text')).status).toBe(404);
  expect((await get(base+'?pages=true&before='+store.listMessages(other)[0].id)).status).toBe(404);
  expect((await get(base+'?pages=true&taskBefore='+foreign.id)).status).toBe(404);
  expect(store.listMessages(thread).at(-1)?.text).toBe(text);expect((await uw.get(thread)).messages.at(-1)?.source?.items).toHaveLength(200);
 }finally{await uw.close();store.close();}
},30000);
