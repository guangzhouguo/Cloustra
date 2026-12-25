import {beforeEach,afterEach,it,expect} from 'vitest';
import {mkdtemp,readFile,writeFile,rename,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';import {tmpdir} from 'node:os';import {randomUUID} from 'node:crypto';import sharp from 'sharp';
import {UwDocuments} from '../src/server/uw/documents';
const thread='11111111-1111-4111-8111-111111111111';let home:string,source:string,documents:UwDocuments;
const image=(color:string)=>sharp({create:{width:80,height:60,channels:3,background:color}}).png().toBuffer();
const ink=(x:number)=>({version:1 as const,objects:[{id:'22222222-2222-4222-8222-222222222222',page:1,type:'rect' as const,rect:{x,y:.1,width:.2,height:.2}}]});
const result=(text:string)=>/结果路径：([^\n]+)/.exec(text)![1];
beforeEach(async()=>{home=await mkdtemp(join(tmpdir(),'history-review-'));source=join(home,'source.png');await writeFile(source,await image('white'));documents=new UwDocuments({directory:join(home,'store'),python:resolve('.local/pdf-editor-venv/bin/python')});});afterEach(async()=>rm(home,{recursive:true,force:true}));
it('keeps a same-byte replacement and the pending Codex result without adding content history',async()=>{
 const doc=await documents.open(thread,source);await documents.history(thread,doc.id);const dispatch=await documents.buildDispatch(thread,doc.id,0,{requestId:randomUUID()}),replacement=join(home,'replacement.png'),before=await readFile(source);await writeFile(replacement,before);await rename(replacement,source);await writeFile(result(dispatch.text),await image('blue'));await documents.refresh(thread);
 expect(await readFile(source)).toEqual(before);const h=await documents.history(thread,doc.id);expect(h.versions).toHaveLength(1);expect(h.versions[0].cause).toBe('original');expect(h.versions.some(v=>v.cause==='codex')).toBe(false);expect((await documents.get(thread,h.versions[0].documentId)).pendingResult).toBeDefined();
});
it('refuses manual overwrite after a known saved source is replaced with the same bytes',async()=>{
 let doc=await documents.open(thread,source),h=await documents.history(thread,doc.id);doc=await documents.save(thread,doc.id,{requestId:randomUUID(),revision:0,edits:[],ink:ink(.1),writeSource:true,expectedVersionId:h.currentVersionId});h=await documents.history(thread,doc.id);const before=await readFile(source),replacement=join(home,'replacement.png');await writeFile(replacement,before);await rename(replacement,source);
 await expect(documents.save(thread,doc.id,{requestId:randomUUID(),revision:doc.revision,edits:[],ink:ink(.2),writeSource:true,expectedVersionId:h.currentVersionId})).rejects.toMatchObject({status:409});expect(await readFile(source)).toEqual(before);
});
it('imports an external revert to earlier bytes as a clean new history state',async()=>{
 const original=await readFile(source);let doc=await documents.open(thread,source);const h=await documents.history(thread,doc.id);doc=await documents.save(thread,doc.id,{requestId:randomUUID(),revision:0,edits:[],ink:ink(.2),writeSource:true,expectedVersionId:h.currentVersionId});await writeFile(source,original);const list=await documents.refresh(thread),head=list.items.find(v=>v.latestSourceId===v.id)!;
 const history=await documents.history(thread,head.id),current=await documents.get(thread,head.id);expect(history.versions[0].cause).toBe('external');expect(current.ink?.objects).toEqual([]);expect((await documents.download(thread,head.id,current.revision)).bytes).toEqual(original);
 await expect(documents.save(thread,head.id,{requestId:randomUUID(),revision:current.revision,edits:[],ink:ink(.3),writeSource:true,expectedVersionId:history.currentVersionId})).resolves.toMatchObject({sourceCommitState:'saved'});
});
it('binds explicit apply to the exact candidate the user reviewed',async()=>{
 let doc=await documents.open(thread,source);const h=await documents.history(thread,doc.id),requestId=randomUUID(),dispatch=await documents.buildDispatch(thread,doc.id,0,{requestId});doc=await documents.save(thread,doc.id,{requestId:randomUUID(),revision:0,edits:[],ink:ink(.1),writeSource:true,expectedVersionId:h.currentVersionId});await writeFile(result(dispatch.text),await image('blue'));await documents.refresh(thread);const first=(await documents.get(thread,doc.id)).pendingResult!,expected=(await documents.history(thread,doc.id)).currentVersionId;await writeFile(result(dispatch.text),await image('green'));await documents.refresh(thread);
 await expect(documents.applyResult(thread,doc.id,{requestId:randomUUID(),resultRequestId:requestId,expectedVersionId:expected,expectedCandidateId:first.documentId} as any)).rejects.toMatchObject({status:409});
});
it('migrates tied legacy timestamps using the accepted result ledger order',async()=>{
 let doc=await documents.open(thread,source);const accepted=[doc.id];
 for(let n=1;n<=7;n++){const dispatch=await documents.buildDispatch(thread,doc.id,doc.revision,{requestId:randomUUID()});await writeFile(result(dispatch.text),await image(`rgb(${n*25},40,60)`));const list=await documents.refresh(thread);doc=list.items.find(v=>v.id===v.latestSourceId)!;accepted.push(doc.id);}
 for(const id of accepted){const path=join(home,'store',id,'manifest.json'),raw=JSON.parse(await readFile(path,'utf8'));raw.sourceSeenAt=raw.updatedAt='2026-01-01T00:00:00.000Z';await writeFile(path,JSON.stringify(raw));}
 expect((await documents.history(thread,doc.id)).versions.map(v=>v.documentId)).toEqual(accepted.slice(-5).reverse());
},20000);
it('preserves ambiguous legacy sources instead of choosing a UUID order',async()=>{
 const a=await documents.open(thread,source);await writeFile(source,await image('blue'));const b=await documents.open(thread,source);
 for(const doc of [a,b]){const path=join(home,'store',doc.id,'manifest.json'),raw=JSON.parse(await readFile(path,'utf8'));raw.sourceSeenAt=raw.updatedAt='2026-01-01T00:00:00.000Z';await writeFile(path,JSON.stringify(raw));}
 await expect(documents.history(thread,b.id)).rejects.toMatchObject({status:409});expect((await documents.download(thread,a.id,0)).bytes).toEqual(await image('white'));
});
it('collects unreferenced transient results after success and candidate replacement',async()=>{
 const {readdir}=await import('node:fs/promises');const count=async()=>{let n=0;for(const id of await readdir(join(home,'store')))if(/^[0-9a-f-]{36}$/.test(id)){const raw=JSON.parse(await readFile(join(home,'store',id,'manifest.json'),'utf8'));if(raw.transient)n++;}return n;};
 let doc=await documents.open(thread,source);await documents.history(thread,doc.id);
 for(const color of ['blue','green','orange']){const dispatch=await documents.buildDispatch(thread,doc.id,doc.revision,{requestId:randomUUID()});await writeFile(result(dispatch.text),await image(color));await documents.refresh(thread);doc=await documents.get(thread,doc.id);}expect(await count()).toBe(0);
 const dispatch=await documents.buildDispatch(thread,doc.id,doc.revision,{requestId:randomUUID()}),h=await documents.history(thread,doc.id);doc=await documents.save(thread,doc.id,{requestId:randomUUID(),revision:doc.revision,edits:[],ink:ink(.1),writeSource:true,expectedVersionId:h.currentVersionId});
 for(const color of ['purple','pink','black']){await writeFile(result(dispatch.text),await image(color));await documents.refresh(thread);}expect(await count()).toBe(1);
});
it('prunes detached external payloads while retaining metadata for an explicit 410',async()=>{
 const first=await documents.open(thread,source);await documents.history(thread,first.id);
 for(let n=1;n<=7;n++){await writeFile(source,await image(`rgb(${n*20},20,40)`));await documents.refresh(thread);}
 const {readdir}=await import('node:fs/promises');expect(await readdir(join(home,'store',first.id))).toEqual(['manifest.json']);await expect(documents.get(thread,first.id,0)).rejects.toMatchObject({status:410});
});
it('does not leave working restore copies after rejected source writes',async()=>{
 const {chmod,readdir}=await import('node:fs/promises');let doc=await documents.open(thread,source);const h=await documents.history(thread,doc.id);doc=await documents.save(thread,doc.id,{requestId:randomUUID(),revision:0,edits:[],ink:ink(.2),writeSource:true,expectedVersionId:h.currentVersionId});const current=await documents.history(thread,doc.id);await chmod(source,0o400);
 for(let n=0;n<3;n++)await expect(documents.restore(thread,doc.id,{requestId:randomUUID(),targetVersionId:h.currentVersionId,expectedVersionId:current.currentVersionId,writeSource:true})).rejects.toMatchObject({status:403});
 expect((await readdir(join(home,'store',doc.id))).filter(name=>name.startsWith('restore-'))).toEqual([]);
});
