import {afterEach,beforeEach,expect,it} from 'vitest';
import {mkdtemp,writeFile,readFile,rm,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {DocumentHistoryStore,type DocumentVersionPayload} from '../src/server/uw/document-history';
const scope={threadId:'11111111-1111-4111-8111-111111111111',sourceKey:'a'.repeat(64)};
let home:string,store:DocumentHistoryStore;
beforeEach(async()=>{home=await mkdtemp(join(tmpdir(),'history-store-'));store=new DocumentHistoryStore({directory:join(home,'history')});});
afterEach(async()=>{await rm(home,{recursive:true,force:true});});
async function payload(n:number):Promise<DocumentVersionPayload>{
 const file=join(home,`source-${n}.png`);await writeFile(file,`pixels:${n}`);
 return {document:{id:scope.threadId,threadId:scope.threadId,sourceKey:scope.sourceKey,name:'image.png',kind:'image',pageCount:1,revision:n,sourcePath:file,downloadUrl:'',ink:{version:1,objects:[]},marks:[],comments:[]},backgroundPath:file,compositePath:file};
}
async function seed(){return store.migrate(scope,[{payload:await payload(0),createdAt:'2026-10-22T00:00:00Z',cause:'original',legacyOrder:0}]);}
async function append(n:number){const head=(await store.read(scope))!;const prepared=await store.prepare(scope,{requestId:randomUUID(),expectedVersionId:head.currentVersionId,payload:await payload(n),cause:n%2?'manual':'codex'});return {prepared,history:await store.publish(prepared)};}
it('rolls 0–4 into 1–5 and then 2–6 without pinning the original',async()=>{
 const original=await seed();expect(original.versions.map(v=>v.sequence)).toEqual([0]);
 for(let n=1;n<=4;n++)await append(n);
 expect((await store.read(scope))!.versions.map(v=>v.sequence)).toEqual([4,3,2,1,0]);
 await append(5);expect((await store.read(scope))!.versions.map(v=>v.sequence)).toEqual([5,4,3,2,1]);
 await append(6);await store.collect(scope);expect((await store.read(scope))!.versions.map(v=>v.sequence)).toEqual([6,5,4,3,2]);
 await expect(store.readPayload(scope,original.currentVersionId)).rejects.toMatchObject({status:410});
 for(const version of (await store.read(scope))!.versions)expect(await readFile((await store.readPayload(scope,version.versionId)).backgroundPath,'utf8')).toBe(`pixels:${version.sequence}`);
 const folders=await readdir(join(home,'history',scope.threadId,scope.sourceKey));expect(folders.filter(v=>/^[a-f0-9-]{36}$/.test(v))).toHaveLength(5);
});
it('retries a prepared commit exactly once and does not rotate identical state',async()=>{
 await seed();const {prepared,history}=await append(1);expect(await store.publish(prepared)).toEqual(history);
 const unchanged=await store.prepare(scope,{requestId:randomUUID(),expectedVersionId:history.currentVersionId,payload:await payload(1),cause:'manual'});
 expect(await store.publish(unchanged)).toEqual(history);
 const wrong={...prepared,payload:await payload(2)};await expect(store.publish(wrong)).rejects.toMatchObject({status:409});
});
it('migrates mixed source snapshots deterministically, and never merges another scope',async()=>{
 const seeds=[];for(let n=0;n<8;n++)seeds.push({payload:await payload(n),createdAt:'2026-10-22T00:00:00Z',cause:n%2?'manual' as const:'codex' as const,legacyOrder:n});
 const migrated=await store.migrate(scope,seeds.reverse());expect(migrated.versions.map(v=>v.revision)).toEqual([7,6,5,4,3]);
 store=new DocumentHistoryStore({directory:join(home,'history')});expect(await store.migrate(scope,seeds)).toEqual(migrated);
 const other={...scope,threadId:randomUUID()};expect(await store.read(other)).toBeUndefined();
 await expect(store.readPayload(other,migrated.currentVersionId)).rejects.toMatchObject({status:410});
});
it('keeps self-contained backgrounds after old versions and original working files are removed',async()=>{
 await seed();const base=await payload(0);
 for(let n=1;n<=6;n++){
  const next=await payload(n);next.backgroundPath=base.backgroundPath;next.document.ink={version:1,objects:[{id:randomUUID(),page:1,type:'ink',points:[{x:.1,y:.1},{x:n/10,y:.5}]}]};
  const head=(await store.read(scope))!;await store.publish(await store.prepare(scope,{requestId:randomUUID(),expectedVersionId:head.currentVersionId,payload:next,cause:'manual'}));
 }
 await rm(base.backgroundPath);await store.collect(scope);
 for(const version of (await store.read(scope))!.versions){const state=await store.readPayload(scope,version.versionId);expect(await readFile(state.backgroundPath,'utf8')).toBe('pixels:0');expect(state.document.ink?.objects).toHaveLength(1);}
});
it('rejects changed content for a prepared request without corrupting its first snapshot',async()=>{
 const head=await seed(),requestId=randomUUID(),first=await store.prepare(scope,{requestId,expectedVersionId:head.currentVersionId,payload:await payload(1),cause:'manual'});
 await expect(store.prepare(scope,{requestId,expectedVersionId:head.currentVersionId,payload:await payload(2),cause:'manual'})).rejects.toMatchObject({status:409});
 const saved=await store.publish(first);expect(await readFile((await store.readPayload(scope,saved.currentVersionId)).compositePath,'utf8')).toBe('pixels:1');
});
it('collecting one space never removes copied snapshots from another space',async()=>{
 await seed();const other={...scope,threadId:randomUUID()},original=(await store.read(scope))!;
 const copy=await store.readPayload(scope,original.currentVersionId);copy.document={...copy.document,threadId:other.threadId};
 const independent=await store.migrate(other,[{payload:copy,cause:'original',createdAt:'2026-10-22',legacyOrder:0}]);
 for(let n=1;n<=6;n++)await append(n);await store.collect(scope);
 expect(await readFile((await store.readPayload(other,independent.currentVersionId)).backgroundPath,'utf8')).toBe('pixels:0');
});
it('sweeps crash-only old preparations while protecting a live journal and fresh preparation',async()=>{
 const {utimes}=await import('node:fs/promises'),head=await seed();
 const orphan=await store.prepare(scope,{requestId:randomUUID(),expectedVersionId:head.currentVersionId,payload:await payload(1),cause:'manual'}),pending=await store.prepare(scope,{requestId:randomUUID(),expectedVersionId:head.currentVersionId,payload:await payload(2),cause:'manual'}),fresh=await store.prepare(scope,{requestId:randomUUID(),expectedVersionId:head.currentVersionId,payload:await payload(3),cause:'manual'});
 const old=new Date(Date.now()-48*60*60*1000);await utimes(join(store.folder(scope),orphan.transactionId),old,old);await utimes(join(store.folder(scope),pending.transactionId),old,old);await writeFile(join(store.folder(scope),'commit.json'),JSON.stringify({prepared:pending}));await store.collect(scope);
 await expect(store.storedPayload(scope,orphan.transactionId)).rejects.toMatchObject({code:'ENOENT'});await expect(store.storedPayload(scope,pending.transactionId)).resolves.toBeDefined();await expect(store.storedPayload(scope,fresh.transactionId)).resolves.toBeDefined();
});
