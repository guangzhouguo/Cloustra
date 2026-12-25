import {afterEach,beforeEach,it,expect} from 'vitest';import {mkdtemp,mkdir,writeFile,readFile,readdir,rm,realpath,chmod} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join,resolve} from 'node:path';import {randomUUID} from 'node:crypto';import sharp from 'sharp';import {execFileSync} from 'node:child_process';
import {UwDocuments} from '../src/server/uw/documents';import {SessionFileStore} from '../src/server/uw/session-files';import {SessionFileMigration} from '../src/server/uw/session-file-migration';import {fixturePython} from './helpers/python';
const a='11111111-1111-4111-8111-111111111111',b='22222222-2222-4222-8222-222222222222';let home:string,files:SessionFileStore,legacy:UwDocuments,docs:UwDocuments,migration:SessionFileMigration;
beforeEach(async()=>{home=await realpath(await mkdtemp(join(tmpdir(),'session-migrate-')));await mkdir(join(home,'project'));files=new SessionFileStore({dataDir:home,assertThread:()=>{},readContext:async t=>({sessionId:t,cwd:join(home,'project'),projectRoots:[join(home,'project')]})});legacy=new UwDocuments({directory:join(home,'docs'),python:resolve('.local/pdf-editor-venv/bin/python')});docs=new UwDocuments({directory:join(home,'docs'),python:resolve('.local/pdf-editor-venv/bin/python'),sessionFiles:files});migration=new SessionFileMigration({documents:docs});});afterEach(async()=>{files.close();await rm(home,{recursive:true,force:true});});
const ink=(n:number)=>({version:1 as const,objects:[{id:randomUUID(),page:1,type:'rect' as const,rect:{x:n/10,y:.1,width:.1,height:.1}}]});
it.each([true,false])('migrates mixed history and keeps old immutable URLs when the source exists=%s',async exists=>{
 const external=join(home,'source.png'),original=await sharp({create:{width:60,height:60,channels:3,background:'white'}}).png().toBuffer();await writeFile(external,original);let doc=await legacy.open(a,external);await legacy.history(a,doc.id);
 for(let n=1;n<=5;n++){if(n%2){const h=await legacy.history(a,doc.id);doc=await legacy.save(a,doc.id,{requestId:randomUUID(),revision:doc.revision,edits:[],ink:ink(n),expectedVersionId:h.currentVersionId});}else{const dispatch=await legacy.buildDispatch(a,doc.id,doc.revision,{requestId:randomUUID()}),target=/^结果路径：(.+)$/m.exec(dispatch.text)![1];await writeFile(target,await sharp({create:{width:60,height:60,channels:3,background:n===2?'blue':'green'}}).png().toBuffer());await legacy.refresh(a);doc=await legacy.get(a,doc.id);}}
 const externalBefore=await readFile(external),before=await legacy.history(a,doc.id),bytes=await Promise.all(before.versions.map(v=>legacy.download(a,doc.id,v.revision))),dispatch=await legacy.buildDispatch(a,doc.id,doc.revision,{requestId:randomUUID()}),clean=/编辑底图[^\n]+\]\(<([^>]+)>\)/.exec(dispatch.text)![1],cleanBytes=await readFile(clean);
 if(!exists)await rm(external);const result=await migration.ensure(a,doc.id),migrated=await docs.get(a,doc.id);expect(migrated.sourceFileId).toBe(result.fileId);expect((await docs.enroll(a,result.fileId,randomUUID())).id).toBe(doc.id);expect(migrated.sourcePath).toContain('/sessions/'+a+'/files/');expect((await docs.history(a,doc.id)).versions.map(v=>v.versionId)).toEqual(before.versions.map(v=>v.versionId));
 for(const [i,v] of before.versions.entries())expect((await docs.download(a,doc.id,v.revision)).bytes).toEqual(bytes[i].bytes);
 expect(await readFile(clean)).toEqual(cleanBytes);expect(await migration.ensure(a,doc.id)).toEqual(result);expect(await readdir(join(home,'project','sessions',a,'files'))).toHaveLength(1);if(exists)expect(await readFile(external)).toEqual(externalBefore);
 const saved=await docs.save(a,doc.id,{requestId:randomUUID(),revision:migrated.revision,edits:[],ink:ink(6),expectedVersionId:before.currentVersionId,writeSource:true});expect(saved.sourceFileId).toBe(result.fileId);
},20000);
it('resumes after primary admission when publishing the mapped manifest was interrupted',async()=>{
 const doc=await legacy.openBytes(a,Buffer.from('native original'),'draft.docx',{convertToPages:false});await legacy.history(a,doc.id);const folder=join(home,'docs',doc.id);await chmod(folder,0o500);
 try{await expect(migration.ensure(a,doc.id)).rejects.toBeDefined();}finally{await chmod(folder,0o700);}
 const result=await migration.ensure(a,doc.id);expect((await docs.get(a,doc.id)).sourceFileId).toBe(result.fileId);expect(await readdir(join(home,'project','sessions',a,'files'))).toHaveLength(1);
});
it('keeps equal-byte legacy files in different Sessions independent',async()=>{
 const first=await legacy.openBytes(a,Buffer.from('same'),'one.txt'),second=await legacy.openBytes(b,Buffer.from('same'),'one.txt');const x=await migration.ensure(a,first.id),y=await migration.ensure(b,second.id);expect(x.fileId).not.toBe(y.fileId);expect((await files.get(a,x.fileId)).path).not.toBe((await files.get(b,y.fileId)).path);
});
it('never migrates or enrolls a deferred file just because it was read',async()=>{
 const doc=await legacy.attachBytes(a,Buffer.from('native original'),'draft.docx',{convertToPages:false});expect((await docs.download(a,doc.id)).bytes.toString()).toBe('native original');expect((await docs.list(a)).items).toEqual([]);expect(await readdir(join(home,'project'))).toEqual([]);
});
it('preserves old Word native bytes and PDF annotations when the native source has disappeared',async()=>{
 const path=join(home,'legacy.docx');execFileSync(fixturePython,['-c','from docx import Document\nimport sys\nd=Document();d.add_paragraph("Native original");d.save(sys.argv[1])',path]);const native=await readFile(path);let doc=await legacy.open(a,path);const h=await legacy.history(a,doc.id);doc=await legacy.save(a,doc.id,{requestId:randomUUID(),revision:0,edits:[],ink:ink(2),expectedVersionId:h.currentVersionId});const pdf=(await legacy.download(a,doc.id)).bytes;await rm(path);
 const migrated=await migration.ensure(a,doc.id),next=await docs.get(a,doc.id);expect(await readFile(next.sourcePath)).toEqual(native);expect((await docs.downloadNative(a,doc.id)).bytes).toEqual(native);expect((await docs.download(a,doc.id)).bytes).toEqual(pdf);expect(next.sourceFileId).toBe(migrated.fileId);expect(next.ink).toEqual(doc.ink);
},20000);
it.each(['prepared','source-replaced'])('settles a legacy %s transaction before mapping its primary and source receipt',async phase=>{
 const path=join(home,'pending.png');await writeFile(path,await sharp({create:{width:60,height:60,channels:3,background:'white'}}).png().toBuffer());const doc=await legacy.open(a,path),h=await legacy.history(a,doc.id);(legacy as any).sourceCommitter.options.fault=async(p:string)=>{if(p===phase)throw Error('review crash');};await expect(legacy.save(a,doc.id,{requestId:randomUUID(),revision:0,edits:[],ink:ink(3),expectedVersionId:h.currentVersionId,writeSource:true})).rejects.toThrow('review crash');
 await migration.ensure(a,doc.id);const current=await docs.get(a,doc.id),history=await docs.history(a,doc.id),primary=await readFile(current.sourcePath);expect(history.versions[0].cause).toBe('manual');expect(primary).toEqual((await docs.download(a,doc.id)).bytes);const receipt=JSON.parse(await readFile(join(home,'docs','.history',a,current.sourceKey!,'source.json'),'utf8'));expect(receipt.canonicalPath).toBe(current.sourcePath);expect(await sharp(primary).raw().toBuffer()).toEqual(await sharp(await readFile(path)).raw().toBuffer());const {createHash}=await import('node:crypto');expect(receipt.digest).toBe(createHash('sha256').update(primary).digest('hex'));
});
it('keeps legacy conflict history readable while migration waits for explicit resolution',async()=>{
 const path=join(home,'conflict.png');await writeFile(path,await sharp({create:{width:60,height:60,channels:3,background:'white'}}).png().toBuffer());const doc=await legacy.open(a,path),h=await legacy.history(a,doc.id);(legacy as any).sourceCommitter.options.fault=async(p:string)=>{if(p==='prepared')throw Error('review crash');};await expect(legacy.save(a,doc.id,{requestId:randomUUID(),revision:0,edits:[],ink:ink(3),expectedVersionId:h.currentVersionId,writeSource:true})).rejects.toThrow();await writeFile(path,await sharp({create:{width:60,height:60,channels:3,background:'blue'}}).png().toBuffer());await expect(migration.ensure(a,doc.id)).rejects.toMatchObject({status:409});expect((await docs.list(a)).items).toHaveLength(1);expect((await docs.history(a,doc.id)).versions).toHaveLength(1);expect((await docs.get(a,doc.id)).sourceCommitState).toBe('conflict');
});

it('refreshes an unchanged migrated Office original without treating native bytes as PDF, and clears an old error',async()=>{
 const path=join(home,'legacy.docx');execFileSync(fixturePython,['-c','from docx import Document\nimport sys\nd=Document();d.add_paragraph("Native original");d.save(sys.argv[1])',path]);const doc=await legacy.open(a,path);await legacy.history(a,doc.id);await migration.ensure(a,doc.id);const before=await docs.history(a,doc.id),manifest=join(home,'docs',doc.id,'manifest.json'),record=JSON.parse(await readFile(manifest,'utf8'));record.sourceError='原文件更新暂不能打开，仍保留上次版本。';await writeFile(manifest,JSON.stringify(record));
 const refreshed=await docs.refresh(a);expect(refreshed.items[0].sourceError).toBeUndefined();expect((await docs.history(a,doc.id)).currentVersionId).toBe(before.currentVersionId);expect((await docs.downloadNative(a,doc.id)).bytes).toEqual(await readFile(path));
},20000);
it('never reimports an old source alias after the latest version has moved into its Session',async()=>{
 const path=join(home,'worker.py');await writeFile(path,'print("before")');const first=await legacy.open(a,path);await legacy.history(a,first.id);await writeFile(path,'print("saved")');const imported=(await legacy.refresh(a)).items.find(x=>x.id===x.latestSourceId)!;await docs.list(a);const mapped=await docs.get(a,imported.id),before=await docs.history(a,mapped.id);
 for(let n=0;n<6;n++)await docs.refresh(a);expect((await docs.history(a,mapped.id)).currentVersionId).toBe(before.currentVersionId);expect((await docs.history(a,mapped.id)).versions).toHaveLength(2);await writeFile(path,'print("outside changed")');await docs.refresh(a);expect(await readFile(mapped.sourcePath,'utf8')).toBe('print("saved")');expect((await docs.history(a,mapped.id)).currentVersionId).toBe(before.currentVersionId);
 await writeFile(mapped.sourcePath,'print("session saved")');await docs.refresh(a);const changed=await docs.history(a,mapped.id);expect(changed.versions).toHaveLength(3);expect(changed.currentVersionId).not.toBe(before.currentVersionId);await docs.refresh(a);expect((await docs.history(a,mapped.id)).currentVersionId).toBe(changed.currentVersionId);
});
it('does not spend a history slot when an atomic save writes identical bytes, and keeps later saves usable',async()=>{
 const doc=await docs.openBytes(a,Buffer.from('same text'),'same.txt'),h=await docs.history(a,doc.id),temporary=doc.sourcePath+'.new';await writeFile(temporary,'same text');await(await import('node:fs/promises')).rename(temporary,doc.sourcePath);await docs.refresh(a);expect((await docs.history(a,doc.id)).currentVersionId).toBe(h.currentVersionId);const changed=await docs.saveText(a,doc.id,{requestId:randomUUID(),revision:0,text:'real change'});expect(changed.revision).toBe(1);expect((await docs.history(a,doc.id)).versions).toHaveLength(2);
});

it('opens a previously copied project manuscript by ID, retains its draft and saves to the linked original',async()=>{
 const path=join(home,'project','manuscript.md'),old='Earlier manuscript',latest='Equation '+String.raw`\\tag{1.1}`;
 await writeFile(path,old);
 const {DatabaseSync}=await import('node:sqlite');
 const managed=await files.admitBytes(a,Buffer.from(old),'manuscript.md',{requestId:randomUUID()});
 const db=new DatabaseSync(join(home,'session-file-registry','files.sqlite'));
 try{db.prepare('UPDATE files SET origin=? WHERE id=?').run('path:'+path,managed.id);}finally{db.close();}
 const first=await docs.enroll(a,managed.id,randomUUID());
 await writeFile(path,latest);
 const current=await docs.openCurrent(a,first.id);
 expect(current.sourcePath).toBe(path);
 expect((await docs.download(a,current.id,current.revision)).bytes.toString()).toBe(latest);
 expect((await docs.download(a,current.id,0)).bytes.toString()).toBe(old);
 const saved=await docs.saveText(a,current.id,{requestId:randomUUID(),revision:current.revision,text:latest+' revised'});
 expect(await readFile(path,'utf8')).toBe(latest+' revised');
 await writeFile(path,'external edit');
 await expect(docs.saveText(a,saved.id,{requestId:randomUUID(),revision:saved.revision,text:'stale'})).rejects.toMatchObject({status:409});
 expect(await readFile(path,'utf8')).toBe('external edit');
});
