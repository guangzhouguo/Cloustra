import {fixtureSoffice} from './helpers/office.js';
import {afterAll,beforeAll,expect,it} from 'vitest';
import {mkdtemp,mkdir,readFile,writeFile,rm,readdir,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {UwDocuments} from '../src/server/uw/documents.js';
import {SessionFileStore} from '../src/server/uw/session-files.js';
import {detectOfficeKind} from '../src/server/uw/office-preview.js';
import {fixturePython} from './helpers/python.js';
const thread='11111111-1111-4111-8111-111111111111';
let home:string,files:SessionFileStore,docs:UwDocuments,bytes:Buffer,path:string;
const options=()=>({directory:join(home,'uw-documents'),python:resolve('.local/pdf-editor-venv/bin/python'),sessionFiles:files});
beforeAll(async()=>{
 home=await realpath(await mkdtemp(join(tmpdir(),'legacy-word-')));await mkdir(join(home,'project'));
 const modern=join(home,'legacy.docx');
 execFileSync(fixturePython,['-c','from docx import Document\nimport sys\nd=Document();d.add_paragraph("Legacy Word content");d.save(sys.argv[1])',modern]);
 execFileSync(fixtureSoffice,['-env:UserInstallation=file://'+join(home,'fixture-profile'),'--headless','--convert-to','doc:MS Word 97','--outdir',home,modern],{stdio:'ignore',timeout:30000});
 path=join(home,'legacy.doc');bytes=await readFile(path);
 files=new SessionFileStore({dataDir:home,assertThread:()=>{},readContext:async()=>({sessionId:thread,cwd:join(home,'project'),projectRoots:[join(home,'project')]})});docs=new UwDocuments(options());
},30000);
afterAll(async()=>{files?.close();if(home)await rm(home,{recursive:true,force:true});});
it('opens a binary DOC as pages and retains its native DOC primary through annotations',async()=>{
 const doc=await docs.open(thread,path);
 expect(doc).toMatchObject({kind:'pdf',originalKind:'doc',nativeEditing:false,visualEditing:false,pageCount:1});
 expect((await docs.page(thread,doc.id,1)).blocks.map(b=>b.text).join(' ')).toContain('Legacy Word content');
 const native=await docs.downloadNative(thread,doc.id);expect(native.bytes).toEqual(bytes);expect(native.mime).toBe('application/msword');expect(native.name).toMatch(/\.doc$/);
 const saved=await docs.save(thread,doc.id,{requestId:randomUUID(),revision:0,edits:[{page:1,type:'text',rect:{x:.1,y:.1,width:.5,height:.1},text:'Annotation',fontSize:12}]});
 expect(saved.revision).toBe(1);expect(await readFile(doc.sourcePath)).toEqual(bytes);expect((await docs.downloadNative(thread,doc.id)).bytes).toEqual(bytes);
 const annotated=await docs.download(thread,doc.id);
 expect(annotated.bytes.subarray(0,5).toString()).toBe('%PDF-');
 const text=execFileSync(options().python,['-c','import sys,pymupdf; doc=pymupdf.open(stream=sys.stdin.buffer.read(),filetype="pdf"); print(doc[0].get_text())'],{input:annotated.bytes,encoding:'utf8'});
 expect(text).toContain('Legacy Word content');
 expect(text).toContain('Annotation');
 expect(await readdir((await files.scope(thread)).directory)).toEqual(['legacy.doc']);
 await expect(docs.content(thread,doc.id)).rejects.toMatchObject({status:415});
},30000);
it('repairs an old generic DOC without rewriting immutable history',async()=>{
 const originalPath=join(home,'old.doc');await writeFile(originalPath,bytes);
 const legacy=new UwDocuments({directory:options().directory,python:options().python});const generic=await legacy.open(thread,originalPath,undefined,{convertToPages:false}),before=await legacy.history(thread,generic.id);
 await docs.migrateSessionSource(thread,generic.id);
 const version=join(options().directory,'.history',thread,generic.sourceKey!,before.currentVersionId),state=await readFile(join(version,'state.json')),background=await readFile(join(version,'background'));
 expect(await docs.get(thread,generic.id)).toMatchObject({id:generic.id,kind:'pdf',originalKind:'doc',revision:0});
 expect((await docs.history(thread,generic.id)).currentVersionId).toBe(before.currentVersionId);
 expect(await readFile(join(version,'state.json'))).toEqual(state);expect(await readFile(join(version,'background'))).toEqual(background);
 expect((await docs.downloadNative(thread,generic.id)).bytes).toEqual(bytes);
},30000);
it('rejects truncated and renamed non-Word binary input before rendering',()=>{
 expect(detectOfficeKind(bytes,'legacy.doc')).toBe('doc');
 expect(()=>detectOfficeKind(bytes.subarray(0,100),'broken.doc')).toThrow();
 expect(()=>detectOfficeKind(Buffer.from('not a Word binary'),'fake.doc')).toThrow();
});
it('confines legacy rendering reads and writes to its working files and blocks IP networking',async()=>{
 const {legacyOfficeSandbox}=await import('../src/server/uw/legacy-office.js');const {createServer}=await import('node:http');
 const work=join(home,'sandbox');await mkdir(work);const inside=join(work,'input.txt'),outside=join(home,'private.txt');await writeFile(inside,'inside');await writeFile(outside,'private');
 const sandbox=await legacyOfficeSandbox('/bin/sh',work);
 const run=(code:string,args:string[]=[])=>execFileSync(sandbox.command,[...sandbox.prefix,'-c',code,'test',...args],{cwd:work,encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:3000});
 expect(run('cat "$1"',[inside])).toBe('inside');
 expect(run('echo changed > "$1"; cat "$1"',[inside])).toBe('changed\n');
 expect(()=>run('cat "$1"',[outside])).toThrow();
 expect(()=>run('echo changed > "$1"',[outside])).toThrow();expect(await readFile(outside,'utf8')).toBe('private');
 expect(()=>run('echo changed > "$1"',[join(home,'new.txt')])).toThrow();
 let calls=0;const server=createServer((_req,res)=>{calls++;res.end('network');});await new Promise<void>(accept=>server.listen(0,'127.0.0.1',accept));
 try{const {execFile}=await import('node:child_process');await expect(new Promise((accept,reject)=>execFile(sandbox.command,[...sandbox.prefix,'-c',process.platform==='linux'?`/usr/bin/python3 -c 'import socket,sys; socket.create_connection(("127.0.0.1",int(sys.argv[1])),timeout=1)' "$1"`:'/usr/bin/curl --max-time 2 "$1"','test',(process.platform==='linux'?'':'http://127.0.0.1:')+(server.address() as {port:number}).port],{cwd:work},(error,output)=>error?reject(error):accept(output)))).rejects.toThrow();expect(calls).toBe(0);}finally{await new Promise<void>(accept=>server.close(()=>accept()));}
},10000);
it('opens pre-Session-store DOC records without creating a new primary or rewriting their history',async()=>{
 const legacy=new UwDocuments({directory:options().directory,python:options().python}),source=join(home,'unmapped.doc');await writeFile(source,bytes);
 const old=await legacy.open(thread,source,undefined,{convertToPages:false}),history=await legacy.history(thread,old.id);
 const reopened=await docs.get(thread,old.id);expect(reopened).toMatchObject({id:old.id,kind:'pdf',originalKind:'doc'});expect(reopened.sourceFileId).toBeUndefined();
 expect((await docs.history(thread,old.id)).currentVersionId).toBe(history.currentVersionId);expect((await docs.downloadNative(thread,old.id)).bytes).toEqual(bytes);expect(await readFile(source)).toEqual(bytes);
},30000);
it('applies DOC Agent results to the same primary, detects external edits and restores native history',async()=>{
 const source=join(home,'agent.doc');await writeFile(source,bytes);let doc=await docs.open(thread,source);const first=await docs.history(thread,doc.id);
 const send=await docs.buildDispatch(thread,doc.id,0,{requestId:randomUUID()}),target=/^结果路径：(.+)$/m.exec(send.text)![1];expect(target).toMatch(/result\.doc$/);
 const {parseUwDocumentMessage}=await import('../src/shared/uw-document-message.js');expect(parseUwDocumentMessage(send.text)?.label).toMatch(/Word/);
 await writeFile(target,bytes.subarray(0,100));await docs.refresh(thread);expect(await readFile(doc.sourcePath)).toEqual(bytes);
 const folder=join(home,'changed');await mkdir(folder);const modern=join(folder,'edited.docx');execFileSync(fixturePython,['-c','from docx import Document\nimport sys\nd=Document();d.add_paragraph("Changed by Agent");d.save(sys.argv[1])',modern]);
 execFileSync(fixtureSoffice,['-env:UserInstallation=file://'+join(folder,'profile'),'--headless','--convert-to','doc:MS Word 97','--outdir',folder,modern],{stdio:'ignore',timeout:30000});const edited=await readFile(join(folder,'edited.doc'));
 await writeFile(target,edited);await docs.refresh(thread);doc=await docs.get(thread,doc.id);expect(doc).toMatchObject({revision:1,originalKind:'doc'});expect(await readFile(doc.sourcePath)).toEqual(edited);expect((await docs.page(thread,doc.id,1)).blocks.map(b=>b.text).join(' ')).toContain('Changed by Agent');
 await writeFile(doc.sourcePath,bytes);await docs.refresh(thread);doc=await docs.get(thread,doc.id);expect(doc.revision).toBe(2);expect((await docs.history(thread,doc.id)).versions[0].cause).toBe('external');
 const h=await docs.history(thread,doc.id);await docs.restore(thread,doc.id,{requestId:randomUUID(),expectedVersionId:h.currentVersionId,targetVersionId:first.currentVersionId,writeSource:true});expect(await readFile(doc.sourcePath)).toEqual(bytes);expect(await readFile(source)).toEqual(bytes);
},30000);
