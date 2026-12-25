import {afterEach,beforeEach,expect,it} from 'vitest';
import {mkdtemp,mkdir,readFile,writeFile,rm,realpath,readdir} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join,resolve} from 'node:path';import {randomUUID,createHash} from 'node:crypto';import sharp from 'sharp';
import {Store} from '../src/server/store';import {CodexImages} from '../src/server/codex-images';import {SessionFileStore} from '../src/server/uw/session-files';import {UwDocuments} from '../src/server/uw/documents';import {SessionFileInputs} from '../src/server/uw/session-file-inputs';import {UploadTransfers} from '../src/server/upload-transfers';
const a='11111111-1111-4111-8111-111111111111',b='22222222-2222-4222-8222-222222222222';let home:string,files:SessionFileStore,docs:UwDocuments,store:Store,images:CodexImages,inputs:SessionFileInputs;
beforeEach(async()=>{home=await realpath(await mkdtemp(join(tmpdir(),'chat-files-')));await mkdir(join(home,'project'));files=new SessionFileStore({dataDir:home,assertThread:()=>{},readContext:async t=>({sessionId:t,cwd:join(home,'project'),projectRoots:[join(home,'project')]})});store=new Store(join(home,'store.sqlite'));images=new CodexImages({dataDir:home,store,sessionFiles:files});docs=new UwDocuments({directory:join(home,'documents'),sessionFiles:files,python:resolve('.local/pdf-editor-venv/bin/python')});inputs=new SessionFileInputs({dataDir:home,files,images,documents:docs});});
afterEach(async()=>{files.close();store.close();await rm(home,{recursive:true,force:true});});
it('uploads original images and native documents into the original Session chat collection without joining M',async()=>{
 const png=await sharp({create:{width:50,height:50,channels:3,background:'red'}}).png().toBuffer(),image=await images.save(png,'photo.png',{threadId:a,requestId:randomUUID()}),doc=await docs.attachBytes(a,Buffer.from('native docx'),'letter.docx',{convertToPages:false,requestId:randomUUID()});
 expect(store.getAttachment(image.id)!.path).toBe(join(home,'project','sessions',a,'chat-files','photo.png'));expect(doc.sourcePath).toBe(join(home,'project','sessions',a,'chat-files','letter.docx'));expect((await docs.list(a)).items).toEqual([]);const {FileManager}=await import('../src/server/uw/file-manager');expect((await new FileManager(docs).catalog(a,{scope:'session'})).items).toHaveLength(2);
 expect(await readFile(store.getAttachment(image.id)!.path)).toEqual(png);await expect(images.resolve([image.id],b)).rejects.toMatchObject({status:404});
 const enrolled=await docs.enroll(a,doc.sourceFileId!,randomUUID());expect(enrolled.id).toBe(doc.id);expect(await readdir(join(home,'project','sessions',a,'chat-files'))).toHaveLength(2);
});
it('pins message inputs and keeps preparation retries stable after source edits',async()=>{
 const png=await sharp({create:{width:20,height:20,channels:3,background:'red'}}).png().toBuffer(),image=await images.save(png,'photo.png',{threadId:a,requestId:randomUUID()}),doc=await docs.attachBytes(a,Buffer.from('before'),'paper.docx',{convertToPages:false,requestId:randomUUID()});
 const body={requestId:randomUUID(),messageRequestId:randomUUID(),imageIds:[image.id],documentIds:[doc.id]},prepared=await inputs.prepare(a,body);
 await writeFile(doc.sourcePath,'after');await writeFile(store.getAttachment(image.id)!.path,await sharp({create:{width:20,height:20,channels:3,background:'blue'}}).png().toBuffer());
 expect(await readFile(prepared.files[0].path,'utf8')).toBe('before');expect(await inputs.prepare(a,body)).toEqual(prepared);expect(await inputs.receipt(a,body.requestId)).toEqual(prepared);
 const resolved=await inputs.resolveImages(a,body.messageRequestId,prepared.attachmentIds);expect(await readFile(resolved[0])).toEqual(png);expect(prepared.attachmentIds).not.toEqual([image.id]);expect((await docs.list(a)).items).toEqual([]);
 await expect(inputs.prepare(a,{...body,documentIds:[]})).rejects.toMatchObject({status:409});await expect(inputs.receipt(b,body.requestId)).rejects.toMatchObject({status:404});
 await expect(inputs.prepare(a,{...body,requestId:body.messageRequestId})).rejects.toMatchObject({status:400});
});
it('binds chunk finalization metadata to its Session and rejects changing that binding',async()=>{
 const transfers=new UploadTransfers({dataDir:home,store,codexImages:images});
 try{const png=await sharp({create:{width:20,height:20,channels:3,background:'red'}}).png().toBuffer(),id=randomUUID(),meta={id,kind:'codex-images',name:'chunk.png',mime:'image/png',size:png.length,sha256:createHash('sha256').update(png).digest('hex'),threadId:a};
 await transfers.create(meta,'owner');await expect(transfers.create({...meta,threadId:b},'owner')).rejects.toMatchObject({status:409});await transfers.chunk(id,'owner',0,png,meta.sha256);const completed=await transfers.complete(id,'owner');expect(completed.attachment).toBeTruthy();expect(store.getAttachment(completed.attachment!.id)!.path).toContain('/'+a+'/chat-files/');
 }finally{transfers.close();}
});
it.skipIf(process.platform!=='darwin')('keeps HEIC source bytes while preparing a JPEG delivery image',async()=>{
 const heic=await readFile(new URL('./fixtures/codex-upload.heic',import.meta.url)),image=await images.save(heic,'original.HEIC',{threadId:a,requestId:randomUUID()});
 expect(await readFile(join(home,'project','sessions',a,'chat-files','original.HEIC'))).toEqual(heic);
 const prepared=await inputs.prepare(a,{requestId:randomUUID(),messageRequestId:randomUUID(),imageIds:[image.id],documentIds:[]}),paths=await inputs.resolveImages(a,prepared.messageRequestId,prepared.attachmentIds);
 expect((await readFile(paths[0])).subarray(0,2)).toEqual(Buffer.from([255,216]));await expect(images.freeze(prepared.attachmentIds[0],b,randomUUID())).rejects.toMatchObject({status:404});
});
