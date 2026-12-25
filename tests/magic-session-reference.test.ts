import {beforeEach,afterEach,it,expect} from 'vitest';
import {mkdtemp,mkdir,writeFile,readFile,readdir,realpath,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';import {join,resolve} from 'node:path';import {randomUUID} from 'node:crypto';import sharp from 'sharp';
import {SessionFileStore} from '../src/server/uw/session-files';import {UwDocuments} from '../src/server/uw/documents';
const thread='11111111-1111-4111-8111-111111111111';let home:string,files:SessionFileStore,documents:UwDocuments;
beforeEach(async()=>{home=await realpath(await mkdtemp(join(tmpdir(),'magic-reference-')));await mkdir(join(home,'project'));files=new SessionFileStore({dataDir:join(home,'data'),assertThread:()=>{},readContext:async()=>({sessionId:thread,cwd:join(home,'project'),projectRoots:[join(home,'project')]})});documents=new UwDocuments({directory:join(home,'documents'),sessionFiles:files,python:resolve('.local/pdf-editor-venv/bin/python')});});
afterEach(async()=>{files.close();await rm(home,{recursive:true,force:true});});
const ink=(x:number)=>({version:1 as const,objects:[{id:'22222222-2222-4222-8222-222222222222',page:1,type:'ink' as const,points:[{x,y:.1},{x,y:.8}],color:'#ff0000'}]});
it('enrolls one Session main file and reads immutable editable backgrounds through five saves',async()=>{
 const external=join(home,'source.png'),before=await sharp({create:{width:100,height:80,channels:3,background:'white'}}).png().toBuffer();await writeFile(external,before);
 let doc=await documents.open(thread,external,undefined,{convertToPages:false});expect(doc.sourcePath).toBe(join(home,'project','sessions',thread,'files','source.png'));expect(doc.sourceFileId).toBeTruthy();
 expect((await documents.open(thread,external)).id).toBe(doc.id);expect((await documents.enroll(thread,doc.sourceFileId!,randomUUID())).id).toBe(doc.id);
 for(let n=1;n<=5;n++){const h=await documents.history(thread,doc.id);doc=await documents.save(thread,doc.id,{requestId:randomUUID(),revision:doc.revision,edits:[],ink:ink(n/10),writeSource:true,expectedVersionId:h.currentVersionId});}
 expect((await documents.history(thread,doc.id)).versions.map(v=>v.sequence)).toEqual([5,4,3,2,1]);expect((await documents.get(thread,doc.id)).ink).toEqual(ink(.5));
 expect(await readFile(external)).toEqual(before);expect(await readFile(doc.sourcePath)).not.toEqual(before);
 expect((await documents.png(thread,doc.id,1,doc.revision,true,'original')).bytes).toEqual(before);
 expect(await readdir(join(home,'documents','.preview-cache','assets')).catch(()=>[])).toEqual([]);
 expect((await readdir(join(home,'documents',doc.id))).filter(name=>name.startsWith('original')||/^history-.*-background$/.test(name))).toEqual([]);
 expect(await readdir(join(home,'project','sessions',thread,'files'))).toEqual(['source.png']);
});
it('resolves the original chat path to the enrolled Session file after restart and source removal',async()=>{
 const source=join(home,'report.pptx');await writeFile(source,'native presentation');
 const doc=await documents.open(thread,source,undefined,{convertToPages:false});
 expect(await documents.resolve(thread,source)).toMatchObject({id:doc.id,sourceFileId:doc.sourceFileId});
 files.close();
 files=new SessionFileStore({dataDir:join(home,'data'),assertThread:()=>{},readContext:async id=>({sessionId:id,cwd:join(home,'project'),projectRoots:[join(home,'project')]})});
 const reopened=new UwDocuments({directory:join(home,'documents'),sessionFiles:files});
 await rm(source);
 expect(await reopened.resolve(thread,source)).toMatchObject({id:doc.id});
 expect(await reopened.resolve(thread,doc.sourcePath)).toMatchObject({id:doc.id});
 expect(await reopened.resolve('33333333-3333-4333-8333-333333333333',source)).toBeNull();
 expect(await readdir(join(home,'project','sessions',thread,'files'))).toEqual(['report.pptx']);
 await reopened.close();
});
it('preserves removal and independent identities when resolving imported source paths',async()=>{
 const first=join(home,'report.txt'),folder=join(home,'other');await mkdir(folder);
 const second=join(folder,'report.txt');await writeFile(first,'same content');await writeFile(second,'same content');
 const doc=await documents.open(thread,first),other=await documents.open(thread,second);
 expect(doc.id).not.toBe(other.id);
 expect(await documents.resolve(thread,first)).toMatchObject({id:doc.id});
 expect(await documents.resolve(thread,second)).toMatchObject({id:other.id});
 const saved=await documents.saveText(thread,doc.id,{requestId:randomUUID(),revision:doc.revision,text:'edited in M'});
 expect(await documents.resolve(thread,first)).toMatchObject({id:doc.id,revision:saved.revision});
 expect(await readFile(first,'utf8')).toBe('same content');
 await documents.setMembership(thread,doc.id,false);
 expect(await documents.resolve(thread,first)).toBeNull();
 expect(await documents.resolve(thread,first,{includeRemoved:true})).toMatchObject({id:doc.id});
 expect((await documents.list(thread)).items.map(item=>item.id)).toEqual([other.id]);
});
it('rejects history and edits after removal while preserving main file and restoring on rejoin',async()=>{
 const file=await files.admitBytes(thread,Buffer.from('plain'),'notes.txt',{requestId:randomUUID()}),doc=await documents.enroll(thread,file.id,randomUUID()),h=await documents.history(thread,doc.id);
 await documents.setMembership(thread,doc.id,false);await expect(documents.history(thread,doc.id)).rejects.toMatchObject({status:403});
 await expect(documents.saveText(thread,doc.id,{requestId:randomUUID(),revision:0,text:'changed'})).rejects.toMatchObject({status:403});expect(await readFile(file.path,'utf8')).toBe('plain');
 await documents.enroll(thread,file.id,randomUUID());expect(await documents.history(thread,doc.id)).toEqual(h);
});
it('keeps deferred attachments outside M and denies their mutation/history until explicit admission',async()=>{
 const attachment=await documents.attachBytes(thread,Buffer.from('native'),'letter.docx',{convertToPages:false});expect((await documents.list(thread)).items).toEqual([]);
 await expect(documents.history(thread,attachment.id)).rejects.toMatchObject({status:403});expect((await documents.download(thread,attachment.id)).bytes.toString()).toBe('native');
});
it('observes external changes on an enrolled Session file in the same five-version timeline',async()=>{
 const original=await sharp({create:{width:40,height:40,channels:3,background:'white'}}).png().toBuffer(),file=await files.admitBytes(thread,original,'photo.png',{requestId:randomUUID()}),doc=await documents.enroll(thread,file.id,randomUUID());
 const next=await sharp({create:{width:40,height:40,channels:3,background:'blue'}}).png().toBuffer();await writeFile(file.path,next);await documents.refresh(thread);
 expect((await documents.list(thread)).items).toHaveLength(1);expect((await documents.history(thread,doc.id)).versions.map(v=>v.cause)).toEqual(['external','original']);expect((await documents.get(thread,doc.id)).sourceFileId).toBe(file.id);
});
it('the manager open API only creates a readonly preview and never enrolls a discovered file',async()=>{
 const {FileManager}=await import('../src/server/uw/file-manager');const path=join(home,'discovered.txt');await writeFile(path,'view only');
 const readSession=async()=>({session:{id:thread,provider:'codex',archived:false,cwd:home},items:[{role:'assistant',text:`[discovered.txt](<${path}>)`}]})as any;
 const manager=new FileManager(documents,readSession),page=await manager.catalog(thread,{scope:'session'}),doc=await manager.open(thread,page.items[0].id);
 expect(doc.sourcePath).toBe('');expect(doc.historyCapability).toBeUndefined();expect(doc.downloadUrl).toContain('/previews/');expect((await documents.list(thread)).items).toEqual([]);
});
it('keeps retained history readable while the Session primary is missing',async()=>{
 const file=await files.admitBytes(thread,Buffer.from('original'),'missing.txt',{requestId:randomUUID()}),doc=await documents.enroll(thread,file.id,randomUUID());await rm(file.path);expect((await documents.history(thread,doc.id)).versions).toHaveLength(1);expect((await documents.download(thread,doc.id)).bytes.toString()).toBe('original');
});
it('records edits made while removed only when the same file is rejoined',async()=>{
 const file=await files.admitBytes(thread,Buffer.from('original'),'rejoin.txt',{requestId:randomUUID()}),doc=await documents.enroll(thread,file.id,randomUUID());await documents.setMembership(thread,doc.id,false);await writeFile(file.path,'edited elsewhere');const joined=await documents.enroll(thread,file.id,randomUUID());expect(joined.id).toBe(doc.id);expect((await documents.history(thread,doc.id)).versions.map(v=>v.cause)).toEqual(['external','original']);expect((await documents.download(thread,doc.id)).bytes.toString()).toBe('edited elsewhere');
});
