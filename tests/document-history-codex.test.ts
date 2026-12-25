import {afterEach,beforeEach,expect,it,vi} from 'vitest';import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';import {join,resolve} from 'node:path';import {tmpdir} from 'node:os';import {randomUUID} from 'node:crypto';import sharp from 'sharp';
import {execFileSync} from 'node:child_process';
import {watchNativeChanges} from '../src/server/change-watcher';
import {UwDocuments} from '../src/server/uw/documents';
const thread='11111111-1111-4111-8111-111111111111';let home:string,source:string,documents:UwDocuments;
const pixels=(color:string)=>sharp({create:{width:80,height:60,channels:3,background:color}}).png().toBuffer();
const ink=(x:number)=>({version:1 as const,objects:[{id:'22222222-2222-4222-8222-222222222222',page:1,type:'ink' as const,color:'#ff0000',strokeWidth:3,points:[{x,y:.2},{x,y:.8}]}]});
beforeEach(async()=>{home=await mkdtemp(join(tmpdir(),'history-codex-'));source=join(home,'source.png');await writeFile(source,await pixels('white'));documents=new UwDocuments({directory:join(home,'store'),python:resolve('.local/pdf-editor-venv/bin/python')});});afterEach(async()=>{await rm(home,{recursive:true,force:true});});
const target=(text:string)=>/结果路径：([^\n]+)/.exec(text)![1];
it('receives a returned file with M closed and catches a missed write when its message card opens',async()=>{
 source=join(home,'paper.pdf');
 const [old,firstResult,latest]=['four','ten','seventeen'].map(label=>join(home,label+'.pdf'));
 execFileSync(resolve('.local/pdf-editor-venv/bin/python'),['-c',`import pymupdf,sys,os
for path in sys.argv[1:]:
 d=pymupdf.open();p=d.new_page();p.insert_text((50,60),os.path.basename(path));d.save(path);d.close()`,old,firstResult,latest]);
 await writeFile(source,await readFile(old));
 const doc=await documents.open(thread,source);await documents.history(thread,doc.id);
 const first=target((await documents.buildDispatch(thread,doc.id,0,{requestId:randomUUID()})).text);
 const watcher=watchNativeChanges({codexHome:home,documentsDirectory:join(home,'store'),debounceMs:20,
   onResultFile:(id,path)=>documents.receiveResultFile(id,path),onEvent:()=>{}});
 try{
   await writeFile(first,await readFile(firstResult));
   await vi.waitFor(async()=>expect((await documents.get(thread,doc.id)).revision).toBe(1),{timeout:5000});
 }finally{watcher.close();}
 const second=target((await documents.buildDispatch(thread,doc.id,1,{requestId:randomUUID()})).text);
 const bytes=await readFile(latest);await writeFile(second,bytes);
 expect((await documents.resolve(thread,second))?.revision).toBe(1);
 expect(await documents.receiveResultFile(thread,second)).toBe('current');
 expect((await documents.resolve(thread,second))?.revision).toBe(2);
 expect((await documents.history(thread,doc.id)).versions.map(v=>v.sequence)).toEqual([2,1,0]);
 const text=execFileSync(resolve('.local/pdf-editor-venv/bin/python'),['-c','import pymupdf,sys; print(pymupdf.open(sys.argv[1])[0].get_text())',source],{encoding:'utf8'});
 expect(text).toContain('seventeen.pdf');
});
it('sends clean editing input plus an independent annotation reference, without saving',async()=>{
 const doc=await documents.open(thread,source),h=await documents.history(thread,doc.id),before=await readFile(source);
 const dispatch=await documents.buildDispatch(thread,doc.id,0,{requestId:randomUUID(),draft:{edits:[],ink:ink(.4),comments:[]}});
 const clean=/编辑底图[^\n]*\]\(<([^>]+)>\)/.exec(dispatch.text)![1],reference=/批注参考副本[^\n]*\]\(<([^>]+)>\)/.exec(dispatch.text)![1];
 expect(await readFile(clean)).toEqual(before);expect(await readFile(reference)).not.toEqual(before);expect(dispatch.text).toContain('不要将圈画、高亮或辅助文字保留到结果');
 expect(await documents.history(thread,doc.id)).toEqual(h);expect(await readFile(source)).toEqual(before);
});
it('mixes manual and Codex updates in one rolling history and clears auxiliary ink from AI results',async()=>{
 let doc=await documents.open(thread,source);await documents.history(thread,doc.id);
 for(let n=1;n<=6;n++){
  if(n%2){const h=await documents.history(thread,doc.id);doc=await documents.save(thread,doc.id,{requestId:randomUUID(),revision:doc.revision,edits:[],ink:ink(n/10),expectedVersionId:h.currentVersionId,writeSource:true});}
  else{const dispatch=await documents.buildDispatch(thread,doc.id,doc.revision,{requestId:randomUUID()});await writeFile(target(dispatch.text),await pixels(n===6?'blue':'green'));await documents.refresh(thread);doc=await documents.get(thread,doc.id);expect(doc.ink?.objects).toEqual([]);}
 }
 expect((await documents.history(thread,doc.id)).versions.map(v=>v.sequence)).toEqual([6,5,4,3,2]);expect((await sharp(source).raw().toBuffer()).subarray(0,3)).toEqual(Buffer.from([0,0,255]));
 const before=await documents.history(thread,doc.id);await documents.refresh(thread);expect(await documents.history(thread,doc.id)).toEqual(before);
},20000);
it('retains a late result for preview and applies only after explicit action against the new head',async()=>{
 let doc=await documents.open(thread,source);const h=await documents.history(thread,doc.id),requestId=randomUUID(),dispatch=await documents.buildDispatch(thread,doc.id,0,{requestId});
 doc=await documents.save(thread,doc.id,{requestId:randomUUID(),revision:0,edits:[],ink:ink(.3),writeSource:true,expectedVersionId:h.currentVersionId});const manual=await readFile(source);
 await writeFile(target(dispatch.text),await pixels('blue'));await documents.refresh(thread);expect(await readFile(source)).toEqual(manual);
 const current=await documents.get(thread,doc.id);expect(current.pendingResult?.requestId).toBe(requestId);expect((await documents.history(thread,doc.id)).versions).toHaveLength(2);
 const preview=await documents.get(thread,current.pendingResult!.documentId);expect(preview.kind).toBe('image');expect(preview.historyCapability?.writeSource).toBe(false);
 const expected=(await documents.history(thread,doc.id)).currentVersionId,apply={requestId:randomUUID(),resultRequestId:requestId,expectedVersionId:expected,expectedCandidateId:current.pendingResult!.documentId};
 const result=await documents.applyResult(thread,doc.id,apply);expect(result.revision).toBe(2);expect(await documents.applyResult(thread,doc.id,apply)).toEqual(result);expect((await documents.history(thread,doc.id)).versions).toHaveLength(3);
 expect((await sharp(source).raw().toBuffer()).subarray(0,3)).toEqual(Buffer.from([0,0,255]));
});
it('keeps already-sent inputs readable after original version eviction',async()=>{
 let doc=await documents.open(thread,source);await documents.history(thread,doc.id);const dispatch=await documents.buildDispatch(thread,doc.id,0,{requestId:randomUUID(),draft:{edits:[],ink:ink(.4),comments:[]}});
 const clean=/编辑底图[^\n]*\]\(<([^>]+)>\)/.exec(dispatch.text)![1];
 for(let n=1;n<=6;n++){const h=await documents.history(thread,doc.id);doc=await documents.save(thread,doc.id,{requestId:randomUUID(),revision:doc.revision,edits:[],ink:ink(n/10),writeSource:true,expectedVersionId:h.currentVersionId});}
 await expect(documents.get(thread,doc.id,0)).rejects.toMatchObject({status:410});expect((await readFile(clean)).length).toBeGreaterThan(0);
});
it('rejects a partial result and accepts a later complete occurrence without duplicate versions',async()=>{
 const doc=await documents.open(thread,source);await documents.history(thread,doc.id);const dispatch=await documents.buildDispatch(thread,doc.id,0,{requestId:randomUUID()}),path=target(dispatch.text);
 await writeFile(path,Buffer.from([137,80,78,71,13,10,26,10]));await documents.refresh(thread);expect((await documents.history(thread,doc.id)).versions).toHaveLength(1);expect(await readFile(source)).toEqual(await pixels('white'));
 await writeFile(path,await pixels('blue'));await documents.refresh(thread);expect((await documents.history(thread,doc.id)).versions).toHaveLength(2);
 await documents.refresh(thread);expect((await documents.history(thread,doc.id)).versions).toHaveLength(2);
 await writeFile(path,await pixels('green'));await documents.refresh(thread);expect((await documents.history(thread,doc.id)).versions).toHaveLength(3);expect((await sharp(source).raw().toBuffer()).subarray(0,3)).toEqual(Buffer.from([0,128,0]));
});
it('keeps a newer accepted request when an older writer finishes later',async()=>{
 const doc=await documents.open(thread,source);await documents.history(thread,doc.id);const old=await documents.buildDispatch(thread,doc.id,0,{requestId:randomUUID()}),newer=await documents.buildDispatch(thread,doc.id,0,{requestId:randomUUID()});
 await writeFile(target(newer.text),await pixels('blue'));await documents.refresh(thread);await writeFile(target(old.text),await pixels('green'));await documents.refresh(thread);
 expect((await documents.history(thread,doc.id)).versions).toHaveLength(2);expect((await documents.get(thread,doc.id)).pendingResult).toBeUndefined();expect((await sharp(source).raw().toBuffer()).subarray(0,3)).toEqual(Buffer.from([0,0,255]));
});
it('blocks a later occurrence after intervening manual work',async()=>{
 let doc=await documents.open(thread,source);await documents.history(thread,doc.id);const dispatch=await documents.buildDispatch(thread,doc.id,0,{requestId:randomUUID()});await writeFile(target(dispatch.text),await pixels('blue'));await documents.refresh(thread);doc=await documents.get(thread,doc.id);
 const h=await documents.history(thread,doc.id);await documents.save(thread,doc.id,{requestId:randomUUID(),revision:doc.revision,edits:[],ink:ink(.4),writeSource:true,expectedVersionId:h.currentVersionId});const manual=await readFile(source);
 await writeFile(target(dispatch.text),await pixels('green'));await documents.refresh(thread);expect(await readFile(source)).toEqual(manual);expect((await documents.get(thread,doc.id)).pendingResult).toBeDefined();expect((await documents.history(thread,doc.id)).versions).toHaveLength(3);
});
it('keeps an external source change when a result arrives',async()=>{
 const doc=await documents.open(thread,source);await documents.history(thread,doc.id);const dispatch=await documents.buildDispatch(thread,doc.id,0,{requestId:randomUUID()});await writeFile(source,await pixels('green'));await writeFile(target(dispatch.text),await pixels('blue'));await documents.refresh(thread);
 expect((await sharp(source).raw().toBuffer()).subarray(0,3)).toEqual(Buffer.from([0,128,0]));expect((await documents.history(thread,doc.id)).versions[0].cause).toBe('external');
});
it('completes reference-only dispatch, mixed commits through six, and restore three as seven',async()=>{
 let doc=await documents.open(thread,source);await documents.history(thread,doc.id);const original=await readFile(source),sent:string[]=[];
 const fakeSender=async(request:{text:string})=>{sent.push(request.text);return {status:'accepted'};};
 await fakeSender(await documents.buildDispatch(thread,doc.id,0,{requestId:randomUUID(),draft:{edits:[],ink:ink(.2),comments:[]}}));expect(sent).toHaveLength(1);expect(await readFile(source)).toEqual(original);expect((await documents.history(thread,doc.id)).versions).toHaveLength(1);
 for(let n=1;n<=6;n++){if(n%2){const h=await documents.history(thread,doc.id);doc=await documents.save(thread,doc.id,{requestId:randomUUID(),revision:doc.revision,edits:[],ink:ink(n/10),writeSource:true,expectedVersionId:h.currentVersionId});}else{const dispatch=await documents.buildDispatch(thread,doc.id,doc.revision,{requestId:randomUUID()});await fakeSender(dispatch);await writeFile(target(dispatch.text),await pixels(n===6?'blue':'green'));await documents.refresh(thread);doc=await documents.get(thread,doc.id);expect(doc.ink?.objects).toEqual([]);}}
 const h=await documents.history(thread,doc.id);expect(h.versions.map(v=>v.sequence)).toEqual([6,5,4,3,2]);const v=h.versions.find(v=>v.sequence===3)!,snapshot=await documents.historyDocument(thread,doc.id,v.versionId),bytes=(await documents.download(thread,doc.id,snapshot.revision)).bytes;
 const restored=await documents.restore(thread,doc.id,{requestId:randomUUID(),targetVersionId:v.versionId,expectedVersionId:h.currentVersionId,writeSource:true});expect(restored.ink?.objects).toEqual(snapshot.ink?.objects);expect((await documents.history(thread,doc.id)).versions.map(v=>v.sequence)).toEqual([7,6,5,4,3]);expect(await sharp(source).raw().toBuffer()).toEqual(await sharp(bytes).raw().toBuffer());
 await expect(documents.history('99999999-9999-4999-8999-999999999999',doc.id)).rejects.toMatchObject({status:404});
},20000);
