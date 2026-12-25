import {it,expect} from 'vitest';
import {mkdtemp,rm,writeFile,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {UwDocuments} from '../src/server/uw/documents';
import {createDocumentHandlers} from '../src/server/remote/documents';
import {executableHandlers} from '../src/server/remote/domain';
import {createRemoteDispatcher} from '../src/server/remote/dispatcher';
import {RemoteReceipts} from '../src/server/remote/receipts';
import {matchRemoteCall} from '../src/shared/remote/registry';
it('reconciles registered refresh repeatedly, concurrently and after lost response/restart without spending or retiring ledger fences',async()=>{
 const root=await mkdtemp(join(tmpdir(),'refresh-lifecycle-')),directory=join(root,'documents'),filename=join(root,'receipts.sqlite'),thread=randomUUID(),empty=randomUUID(),source=join(root,'ordinary.txt');
 const principal={computerId:'synthetic',sessionId:'synthetic',origin:'https://fixture.invalid',preview:false},context={accessMode:'public' as const,principal,csrfToken:'synthetic',signal:new AbortController().signal,assertAuthorized(){}};
 const receipts=new RemoteReceipts(filename),db=new DatabaseSync(filename),documents=new UwDocuments({directory});
 const unknown={...matchRemoteCall('POST','/api/settings',{model:'deepseek-v4-pro'})!,requestId:randomUUID()};await receipts.execute(principal,unknown,()=>{throw Error('lost unrelated effect');});
 let release!:()=>void,entered!:()=>void;const started=new Promise<void>(done=>entered=done),gate=new Promise<void>(done=>release=done),pending={...unknown,params:{},requestId:randomUUID()};
 const pendingWork=receipts.execute({...principal,sessionId:'other'},pending,async()=>{entered();await gate;throw Error('unresolved');});await started;
 const rows=()=>db.prepare('SELECT * FROM remote_mutation_receipts ORDER BY requestId').all(),original=rows();
 const create=(store:UwDocuments)=>createRemoteDispatcher(executableHandlers(createDocumentHandlers({documents:store})),receipts);let dispatch=create(documents);
 const refresh=(id=thread)=>dispatch({...matchRemoteCall('POST',`/api/uw/codex/sessions/${id}/documents/refresh`,{})!,requestId:randomUUID()},context) as Promise<any>;
 try{await writeFile(source,'before');const first=await documents.open(thread,source);
 const initial=await refresh();expect(initial.status).toBe(200);expect(initial.body.items.map((r:any)=>r.id)).toEqual([first.id]);expect(rows()).toEqual(original);
 // More routine ticks than the global seven-day capacity, without a fake clock.
 for(let n=0;n<10010;n++)expect((await refresh(empty)).status).toBe(200);expect(rows()).toEqual(original);
 await writeFile(source,'after');const concurrent=await Promise.all(Array.from({length:12},()=>refresh()));expect(concurrent.every(r=>r.status===200)).toBe(true);const latest=concurrent[0].body.items.find((r:any)=>r.id===r.latestSourceId);expect(latest.id).not.toBe(first.id);expect(new Set(concurrent.flatMap(r=>r.body.items.map((item:any)=>item.id))).size).toBe(2);
 // Caller loses this successful response. A new process/domain instance reads
 // actual persisted source state, never manufactures the original acknowledgement.
 await refresh();dispatch=create(new UwDocuments({directory}));const restarted=await refresh();expect(restarted.body.items.map((r:any)=>r.id).sort()).toEqual([first.id,latest.id].sort());expect((await documents.downloadOriginal(thread,first.id)).bytes.toString()).toBe('before');expect((await documents.downloadOriginal(thread,latest.id)).bytes.toString()).toBe('after');expect(await readFile(source,'utf8')).toBe('after');
 expect(rows()).toEqual(original);receipts.prune();expect(rows()).toEqual(original);expect(await receipts.lookup(principal,unknown.requestId)).toMatchObject({status:409,body:{state:'uncertain'}});
 }finally{release();await pendingWork;db.close();receipts.close();await rm(root,{recursive:true,force:true});}
},60000);
