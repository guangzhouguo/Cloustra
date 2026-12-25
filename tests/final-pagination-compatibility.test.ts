import {it,expect} from 'vitest';
import {randomUUID} from 'node:crypto';
import {createDocumentHandlers} from '../src/server/remote/documents';
import {createUwHandlers} from '../src/server/uw/routes';
import {createBrowserHandlers} from '../src/server/remote/browser';
import {createPaintLayeredHandlers} from '../src/server/paint-layered';
import {createCoreHandlers} from '../src/server/remote/core';
import {createCodexHandlers} from '../src/server/remote/codex';
import {executableHandlers} from '../src/server/remote/domain';
import {createRemoteDispatcher} from '../src/server/remote/dispatcher';
import {matchRemoteCall} from '../src/shared/remote/registry';
import {UwStore} from '../src/server/uw/store';
import {UwService} from '../src/server/uw/service';
import {Store} from '../src/server/store';
import {BrowserStore} from '../src/server/browser/store';
import {readCollectionWindow} from '../src/client/collection-pages';
const context={accessMode:'local' as const,csrfToken:'fixture',signal:new AbortController().signal,assertAuthorized(){}};
function calls(handlers:any,domain=true){const execute=createRemoteDispatcher(domain?executableHandlers(handlers):handlers);return async(method:string,path:string,body?:unknown)=>execute(matchRemoteCall(method,path,body)!,context) as Promise<any>;}
it('keeps complete M legacy reads and mutation responses after a frontend rollback; new client negotiates continuation',async()=>{
 const thread=randomUUID(),base=`/api/uw/codex/sessions/${thread}/documents`,items=Array.from({length:125},(_,n)=>({id:randomUUID(),threadId:thread,name:`file ${n}`,updatedAt:String(n).padStart(3,'0')}));
 const documents={list:async()=>({items}),refresh:async()=>({items}),setMembership:async()=>({items})} as any;
 const call=calls(createDocumentHandlers({documents}));
 for(const [method,path,body] of [['GET',base,undefined],['POST',base+'/refresh',{}],['POST',base+'/'+items[0].id+'/membership',{member:true}]] as const){const legacy=await call(method,path,body);expect(legacy.status).toBe(200);expect(legacy.body.items).toHaveLength(125);}
 const window=await readCollectionWindow(base,2,undefined,undefined,async path=>(await call('GET',path)).body);expect(window.items).toHaveLength(125);expect(window.nextCursor).toBeNull();
 const first=await call('GET',base+'?pages=true');expect(first.body.items).toHaveLength(100);expect(first.body.nextCursor).toBeTruthy();
 expect((await call('GET',base)).body.items).toHaveLength(125); // same host, pinned frontend restored
 items[0].name='x'.repeat(4*1024*1024);for(const method of ['GET','POST'])expect((await call(method,method==='GET'?base:base+'/refresh',method==='POST'?{}:undefined)).status).toBe(413);
});
it('preserves the full legacy UW 300-message window and opts into 100-message pages',async()=>{
 const store=new UwStore(':memory:'),thread=randomUUID(),adapter={read:async(id:string)=>({session:{id,archived:false},items:[]})} as any;
 const uw=new UwService({store,adapter,codexSync:{} as any,driverFactory:async()=>{throw Error('unused');},projectRoot:'/synthetic',dataDir:'/synthetic'});
 try{for(let n=0;n<125;n++)store.create(thread,{requestId:randomUUID(),text:'ordinary '+n},'deepseek-v4-flash');
 const call=calls(createUwHandlers({uw,adapter,store:{getAttachment:()=>null},images:{project:async(value:any)=>value} as any}));const base='/api/uw/codex/sessions/'+thread;
 expect((await call('GET',base)).body.messages).toHaveLength(125);expect((await call('GET',base+'?pages=true')).body.messages).toHaveLength(100);expect((await call('GET',base)).body.messages).toHaveLength(125);
 }finally{await uw.close();store.close();}
});
it('preserves legacy Browser read and mutation responses and rejects oversized full responses explicitly',async()=>{
 const store=new BrowserStore(':memory:'),job=store.create({requestId:randomUUID(),text:'start',model:'deepseek-v4-flash'});try{
 for(let n=0;n<125;n++){store.appendUser(job.id,'ordinary',randomUUID());store.finishTurn(job.id,'reply');}store.update(job.id,{status:'completed'});
 const port={get:(id:string)=>store.get(id),message:(id:string,body:any)=>store.acceptMessage(id,body),list:()=>({jobs:[store.get(job.id)],total:1}),history:()=>({jobs:[store.get(job.id)],total:1})} as any;
 const call=calls(createBrowserHandlers(port)),base='/api/browser/jobs/'+job.id,count=store.get(job.id)!.messages!.length;
 expect((await call('GET',base)).body.messages).toHaveLength(count);expect((await call('GET',base+'?pages=true')).body.messages).toHaveLength(200);expect((await call('GET','/api/browser/history?pages=true&offset=0')).status).toBe(200);
 const request={requestId:randomUUID(),text:'next',model:'deepseek-v4-flash',expectedTurnId:store.get(job.id)!.currentTurnId};expect((await call('POST',base+'/messages',request)).body.messages).toHaveLength(count+1);
 const record=store.record(job.id)!;record.job.messages![0].text='x'.repeat(4*1024*1024);store.save(record);expect((await call('GET',base)).status).toBe(413);expect((await call('GET',base+'?pages=true')).status).toBe(200);
 }finally{store.close();}
});
it('retains legacy Butler full text and sidebar groups while new display clients opt in',async()=>{
 const store=new Store(':memory:');try{for(let n=0;n<125;n++)store.addMessage('assistant','ordinary '+n);const long=store.addMessage('assistant','x'.repeat(40000));
 const handlers=createCoreHandlers({options:{store,adapter:{available:()=>false},projectRoot:'.',credentialConfigured:false},applications:{list:()=>[]}} as any),call=calls(handlers,false);
 expect((await call('GET','/api/bootstrap')).body.messages.at(-1).text).toBe(long.text);expect((await call('GET','/api/bootstrap?pages=true')).body.messages.at(-1).textTruncated).toBe(true);
 store.addMessage('assistant','x'.repeat(4*1024*1024));expect((await call('GET','/api/bootstrap')).status).toBe(413);expect((await call('GET','/api/bootstrap?pages=true')).status).toBe(200);
 const threads=Array.from({length:550},()=>({id:randomUUID(),title:'ordinary'})),sidebar={sections:[{id:'section',threads,projects:[]}],loaded:550,partial:false,note:''};
 const codex=calls(createCodexHandlers({codexSidebar:{read:async()=>sidebar}} as any,{} as any,{} as any,async()=>({state:'ready',canSend:true,reason:''}),()=>{}),false);
 expect((await codex('GET','/api/apps/codex/sidebar')).body.sections[0].threads).toHaveLength(550);expect((await codex('GET','/api/apps/codex/sidebar?pages=true')).body.sections[0].threads).toHaveLength(500);
 }finally{store.close();}
});

it('retains every ordinary paint row for legacy readers and paginates only by opt-in',async()=>{
 const items=Array.from({length:125},()=>({id:randomUUID(),name:'ordinary'})),call=calls(createPaintLayeredHandlers({list:async()=>[]} as any,{list:async()=>({items})} as any));
 expect((await call('GET','/api/paint/library')).body.items).toHaveLength(125);expect((await call('GET','/api/paint/library?pages=true')).body.items).toHaveLength(100);
 items[0].name='x'.repeat(4*1024*1024);expect((await call('GET','/api/paint/library')).status).toBe(413);
});
