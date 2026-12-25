import {afterEach,beforeEach,expect,it} from 'vitest';
import {mkdtemp,mkdir,readFile,writeFile,rm,readdir,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {UwDocuments} from '../src/server/uw/documents.js';
import {SessionFileStore} from '../src/server/uw/session-files.js';
import {fixturePython} from './helpers/python.js';
const thread='11111111-1111-4111-8111-111111111111';
let home:string,files:SessionFileStore,docs:UwDocuments;
const options=()=>({directory:join(home,'documents'),python:resolve('.local/pdf-editor-venv/bin/python'),sessionFiles:files});
function word(path:string,text:string){execFileSync(fixturePython,['-c','from docx import Document\nimport sys\nd=Document();d.add_paragraph(sys.argv[2]);t=d.add_table(rows=1,cols=2);t.cell(0,0).text="Keep table";d.save(sys.argv[1])',path,text]);}
beforeEach(async()=>{home=await realpath(await mkdtemp(join(tmpdir(),'session-office-')));await mkdir(join(home,'project'));files=new SessionFileStore({dataDir:home,assertThread:()=>{},readContext:async()=>({sessionId:thread,cwd:join(home,'project'),projectRoots:[join(home,'project')]})});docs=new UwDocuments(options());});
afterEach(async()=>{files.close();await rm(home,{recursive:true,force:true});});
it('opens a Session DOCX with page annotations and native editing, then saves to its single primary',async()=>{
 const path=join(home,'报名表.docx');word(path,'Original form');const original=await readFile(path);
 const doc=await docs.open(thread,path);
 expect(doc).toMatchObject({kind:'pdf',originalKind:'docx',nativeEditing:true,pageCount:1,revision:0});
 expect((await docs.downloadNative(thread,doc.id)).bytes).toEqual(original);expect((await docs.downloadOriginal(thread,doc.id)).bytes).toEqual(original);
 expect((await docs.page(thread,doc.id,1)).blocks.map(b=>b.text).join('\n')).toContain('Original form');
 const changed=join(home,'edited.docx');word(changed,'Edited form');const bytes=await readFile(changed);
 const saved=await docs.saveNative(thread,doc.id,{requestId:randomUUID(),revision:0},bytes);
 expect(saved).toMatchObject({id:doc.id,sourceFileId:doc.sourceFileId,revision:1,originalKind:'docx'});expect(await readFile(doc.sourcePath)).toEqual(bytes);expect(await readFile(path)).toEqual(original);
 docs=new UwDocuments(options());expect(await docs.get(thread,doc.id)).toMatchObject({id:doc.id,revision:1,originalKind:'docx'});
 expect((await docs.downloadNative(thread,doc.id,0)).bytes).toEqual(original);expect((await docs.downloadNative(thread,doc.id,1)).bytes).toEqual(bytes);
 expect(await readdir((await files.scope(thread)).directory)).toEqual(['报名表.docx']);
},30000);
it('recovers an already enrolled generic DOCX without replacing immutable history or creating another primary',async()=>{
 const path=join(home,'old.docx');word(path,'Historical original');const original=await readFile(path);
 const legacy=new UwDocuments({directory:options().directory,python:options().python});
 const generic=await legacy.open(thread,path,undefined,{convertToPages:false}),before=await legacy.history(thread,generic.id);
 await docs.migrateSessionSource(thread,generic.id);
 const version=join(options().directory,'.history',thread,generic.sourceKey!,before.currentVersionId),state=await readFile(join(version,'state.json')),background=await readFile(join(version,'background'));
 const repaired=await docs.get(thread,generic.id);
 expect(repaired).toMatchObject({id:generic.id,kind:'pdf',originalKind:'docx',nativeEditing:true,revision:0});
 expect((await docs.downloadNative(thread,generic.id)).bytes).toEqual(original);expect((await docs.download(thread,generic.id)).bytes.subarray(0,5).toString()).toBe('%PDF-');
 expect((await docs.history(thread,generic.id)).currentVersionId).toBe(before.currentVersionId);expect(await readFile(join(version,'state.json'))).toEqual(state);expect(await readFile(join(version,'background'))).toEqual(background);
 const ink={version:1 as const,objects:[{id:randomUUID(),page:1,type:'rect' as const,rect:{x:.1,y:.1,width:.1,height:.1}}]};
 const annotated=await docs.save(thread,generic.id,{requestId:randomUUID(),revision:0,edits:[],ink,expectedVersionId:before.currentVersionId});
 expect(annotated).toMatchObject({revision:1,originalKind:'docx',ink});expect((await docs.downloadNative(thread,generic.id)).bytes).toEqual(original);
 const edited=join(home,'edit.docx');word(edited,'Recovered editable');const bytes=await readFile(edited);
 await docs.saveNative(thread,generic.id,{requestId:randomUUID(),revision:1},bytes);expect(await readFile(repaired.sourcePath)).toEqual(bytes);
 expect(await readdir((await files.scope(thread)).directory)).toEqual(['old.docx']);expect(await readFile(path)).toEqual(original);
},30000);
it('does not convert or enroll a deferred chat DOCX merely because it is read',async()=>{
 const path=join(home,'chat.docx');word(path,'Deferred original');const doc=await docs.attachBytes(thread,await readFile(path),'chat.docx');
 expect(doc.kind).toBe('file');expect((await docs.get(thread,doc.id)).originalKind).toBeUndefined();expect((await docs.list(thread)).items).toEqual([]);
 const enrolled=await docs.enroll(thread,doc.sourceFileId!,randomUUID());expect(enrolled).toMatchObject({id:doc.id,originalKind:'docx',nativeEditing:true});
},30000);

it.each(['pptx','xlsx'])('preserves %s editing metadata in the Session file enrollment route',async kind=>{
 const path=join(home,'source.'+kind),code=kind==='pptx'?'from pptx import Presentation\nimport sys\nd=Presentation();s=d.slides.add_slide(d.slide_layouts[1]);s.shapes.title.text="Office original";d.save(sys.argv[1])':'from openpyxl import Workbook\nimport sys\nd=Workbook();d.active["A1"]="Office original";d.save(sys.argv[1])';
 execFileSync(fixturePython,['-c',code,path]);const bytes=await readFile(path),doc=await docs.open(thread,path);
 expect(doc).toMatchObject({kind:'pdf',originalKind:kind,pageCount:1});expect((await docs.downloadNative(thread,doc.id)).bytes).toEqual(bytes);
},30000);
it('regenerates a recovered Office view after derived cache eviction and restores the old native version',async()=>{
 const path=join(home,'restored.docx');word(path,'Restore original');const original=await readFile(path),legacy=new UwDocuments({directory:options().directory,python:options().python});
 const generic=await legacy.open(thread,path,undefined,{convertToPages:false}),history=await legacy.history(thread,generic.id);await docs.migrateSessionSource(thread,generic.id);const doc=await docs.get(thread,generic.id);
 await rm(join(options().directory,'.office-previews'),{recursive:true,force:true});docs=new UwDocuments(options());expect((await docs.get(thread,doc.id)).originalKind).toBe('docx');
 const edited=join(home,'edited.docx');word(edited,'New source');await docs.saveNative(thread,doc.id,{requestId:randomUUID(),revision:0},await readFile(edited));const after=await docs.history(thread,doc.id);
 const restored=await docs.restore(thread,doc.id,{requestId:randomUUID(),expectedVersionId:after.currentVersionId,targetVersionId:history.currentVersionId,writeSource:true});
 expect(restored).toMatchObject({originalKind:'docx',revision:2});expect(await readFile(doc.sourcePath)).toEqual(original);expect((await docs.page(thread,doc.id,1)).blocks.map(b=>b.text).join(' ')).toContain('Restore original');
},30000);
it('refreshes a Word edited by another app without mistaking its native bytes for a PDF',async()=>{
 const path=join(home,'external.docx');word(path,'Before external change');const doc=await docs.open(thread,path),before=await docs.history(thread,doc.id),original=(await docs.downloadNative(thread,doc.id)).bytes;
 word(doc.sourcePath,'Changed in another app');const changed=await readFile(doc.sourcePath),result=await docs.refresh(thread);
 expect(result.items[0].sourceError).toBeUndefined();expect(await docs.get(thread,doc.id)).toMatchObject({id:doc.id,revision:1,originalKind:'docx'});
 expect((await docs.downloadNative(thread,doc.id)).bytes).toEqual(changed);expect((await docs.page(thread,doc.id,1)).blocks.map(b=>b.text).join(' ')).toContain('Changed in another app');
 expect((await docs.history(thread,doc.id)).currentVersionId).not.toBe(before.currentVersionId);expect((await docs.downloadNative(thread,doc.id,0)).bytes).toEqual(original);
},30000);
it('retains native Word bytes when a PDF page text edit creates a new background',async()=>{
 const path=join(home,'page.docx');word(path,'Page original');const doc=await docs.open(thread,path),original=(await docs.downloadNative(thread,doc.id)).bytes,page=await docs.page(thread,doc.id,1),block=page.blocks.find(b=>b.text.includes('Page original'))!;
 const saved=await docs.save(thread,doc.id,{requestId:randomUUID(),revision:0,edits:[{page:1,type:'replaceText',blockId:block.id,text:'Note',rect:{x:.1,y:.1,width:.5,height:.1},fontSize:10}]});
 expect(saved.revision).toBe(1);expect((await docs.downloadNative(thread,doc.id,1)).bytes).toEqual(original);expect((await docs.page(thread,doc.id,1)).blocks.map(b=>b.text).join(' ')).toContain('Note');
},30000);
