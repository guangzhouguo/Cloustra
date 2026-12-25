import {afterEach,beforeEach,expect,it} from 'vitest';
import {execFileSync} from 'node:child_process';
import {mkdtemp,readFile,readdir,rm,stat,writeFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import type {UwDocumentObject} from '../src/shared/uw-documents';
import {UwDocuments,documentSaveSchema} from '../src/server/uw/documents';
const thread='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222',python=resolve('.local/pdf-editor-venv/bin/python');
let home:string,path:string,directory:string,documents:UwDocuments;
const ink=(objects:UwDocumentObject[])=>({version:1 as const,objects});
const object=():UwDocumentObject=>({id:randomUUID(),type:'ink',page:1,color:'#ff0000',strokeWidth:8,points:[{x:.1,y:.2,width:3},{x:.7,y:.2,width:8}]});
beforeEach(async()=>{home=await mkdtemp(join(tmpdir(),'document-layer-'));path=join(home,'source.pdf');directory=join(home,'store');execFileSync(python,['-c','import pymupdf,sys\nd=pymupdf.open();p=d.new_page(width=600,height=800);p.insert_text((60,90),"Original text");d.save(sys.argv[1])',path]);documents=new UwDocuments({directory,python});});
afterEach(async()=>{await rm(home,{recursive:true,force:true});});

it('commits only an immutable vector sidecar, reopens after restart, exports moved objects and erases them without ghost pixels',async()=>{
 const original=await readFile(path),doc=await documents.open(thread,path),folder=join(directory,doc.id),stroke=object();
 const base=(await documents.png(thread,doc.id,1,0)).bytes;
 const first=await documents.save(thread,doc.id,{requestId:randomUUID(),revision:0,edits:[],ink:ink([stroke])});
 const manifest=JSON.parse(await readFile(join(folder,'manifest.json'),'utf8'));
 expect(manifest.revisions['1'].file).toBe(manifest.revisions['0'].file);
 expect((await readdir(folder)).some(name=>name.startsWith('composite-'))).toBe(false);
 const sidecar=join(folder,manifest.revisions['1'].inkFile);expect(JSON.parse(await readFile(sidecar,'utf8'))).toEqual(ink([stroke]));expect((await stat(sidecar)).mode&0o077).toBe(0);
 documents=new UwDocuments({directory,python});expect((await documents.get(thread,doc.id)).ink).toEqual(first.ink);
 const marked=(await documents.png(thread,doc.id,1,1)).bytes;expect(marked.equals(base)).toBe(false);
 expect((await documents.png(thread,doc.id,1,1,true)).bytes).toEqual(base);
 const moved={...stroke,points:stroke.points!.map(point=>({...point,y:point.y+.3}))};
 await documents.save(thread,doc.id,{requestId:randomUUID(),revision:1,edits:[],ink:ink([moved])});
 expect((await documents.png(thread,doc.id,1,2)).bytes.equals(marked)).toBe(false);
 await documents.save(thread,doc.id,{requestId:randomUUID(),revision:2,edits:[],ink:ink([])});
 expect((await documents.png(thread,doc.id,1,3)).bytes).toEqual(base);
 expect((await documents.png(thread,doc.id,1,1)).bytes).toEqual(marked);
 expect(await readFile(path)).toEqual(original);expect(JSON.parse(await readFile(sidecar,'utf8'))).toEqual(ink([stroke]));
 expect((await documents.download(thread,doc.id)).mime).toBe('application/pdf');
});
it('edits background text independently and sends a composite containing searchable annotation text and linked comments',async()=>{
 const doc=await documents.open(thread,path),stroke=object();
 const text:UwDocumentObject={id:randomUUID(),type:'text',page:1,text:'Editable annotation',fontSize:16,rect:{x:.1,y:.5,width:.7,height:.1}};
 const comment={id:randomUUID(),text:'Review this stroke',markIds:[stroke.id]};
 await documents.save(thread,doc.id,{requestId:randomUUID(),revision:0,edits:[],ink:ink([stroke,text]),comments:[comment]});
 const background=await documents.page(thread,doc.id,1,1,true),block=background.blocks[0];
 const saved=await documents.save(thread,doc.id,{requestId:randomUUID(),revision:1,edits:[{page:1,type:'replaceText',blockId:block.id,text:'Changed background',rect:{x:.1,y:.08,width:.5,height:.1},fontSize:12}],ink:ink([stroke,text]),comments:[comment]});
 expect(saved.ink?.objects).toHaveLength(2);
 const words=(await documents.page(thread,doc.id,1,2)).blocks.map(block=>block.text).join(' ');
 expect(words).toContain('Changed background');expect(words).toContain('Editable annotation');expect(words).not.toContain('Original text');
 expect((await documents.page(thread,doc.id,1,2,true)).blocks.map(block=>block.text).join(' ')).not.toContain('Editable annotation');
 const dispatch=await documents.buildDispatch(thread,doc.id,2,{requestId:randomUUID()});expect(dispatch.text).toContain('composite-2.pdf');expect(dispatch.text).toContain('Review this stroke');
});
it('replays exact saves after restart and rejects stale, malformed and cross-session edits without orphan sidecars',async()=>{
 const doc=await documents.open(thread,path),stroke=object(),request={requestId:randomUUID(),revision:0,edits:[],ink:ink([stroke])};
 const saved=await documents.save(thread,doc.id,request);documents=new UwDocuments({directory,python});expect(await documents.save(thread,doc.id,request)).toEqual(saved);
 const before=await readdir(join(directory,doc.id));
 await expect(documents.save(thread,doc.id,{...request,requestId:randomUUID()})).rejects.toMatchObject({status:409});
 await expect(documents.save(other,doc.id,{...request,revision:1})).rejects.toMatchObject({status:404});
 await expect(documents.png(other,doc.id,1,1,true)).rejects.toMatchObject({status:404});
 await expect(documents.save(thread,doc.id,{requestId:randomUUID(),revision:1,edits:[],ink:ink([{...stroke,page:2}])})).rejects.toMatchObject({status:400});
 expect(documentSaveSchema.safeParse({...request,ink:ink([stroke,stroke])}).success).toBe(false);
 expect(documentSaveSchema.safeParse({...request,ink:ink([{...stroke,points:[{x:NaN,y:0},{x:1,y:1}]}])}).success).toBe(false);
 expect(await readdir(join(directory,doc.id))).toEqual(before);
});
it('copies editable layers to another session and keeps legacy flattened marks as immutable background',async()=>{
 const doc=await documents.open(thread,path);
 const flat=await documents.save(thread,doc.id,{requestId:randomUUID(),revision:0,edits:[{id:randomUUID(),page:1,type:'rect',rect:{x:.1,y:.7,width:.5,height:.1}}]});
 const background=(await documents.png(thread,doc.id,1,1)).bytes,stroke=object();
 await documents.save(thread,doc.id,{requestId:randomUUID(),revision:1,edits:[],ink:ink([stroke])});
 const copied=await documents.addFromLibrary(other,thread,doc.id),full=await documents.get(other,copied.id);
 expect(full.ink).toEqual(ink([stroke]));
 await documents.save(other,copied.id,{requestId:randomUUID(),revision:0,edits:[],ink:ink([])});
 expect((await documents.png(other,copied.id,1,1)).bytes).toEqual(background);
 expect((await documents.get(thread,doc.id,2)).ink?.objects).toHaveLength(1);
 expect((await documents.get(thread,doc.id,flat.revision)).marks).toHaveLength(1);
});

it('keeps Notability originals intact while its new vector strokes remain editable after reopening',async()=>{
 const original=await readFile('tests/fixtures/notability/scribbles.ntb'),doc=await documents.openBytes(thread,original,'original.ntb'),stroke=object();
 await documents.save(thread,doc.id,{requestId:randomUUID(),revision:0,edits:[],ink:ink([stroke])});
 documents=new UwDocuments({directory,python});expect((await documents.get(thread,doc.id)).ink).toEqual(ink([stroke]));
 await documents.save(thread,doc.id,{requestId:randomUUID(),revision:1,edits:[],ink:ink([])});
 expect((await documents.downloadOriginal(thread,doc.id)).bytes).toEqual(original);
 expect((await documents.png(thread,doc.id,1,2)).bytes).toEqual((await documents.png(thread,doc.id,1,0)).bytes);
});
it('rejects overflowing annotation text before committing any revision or orphan sidecar',async()=>{
 const doc=await documents.open(thread,path),folder=join(directory,doc.id),before=await readdir(folder);
 const text:UwDocumentObject={id:randomUUID(),page:1,type:'text',text:'Cannot fit '.repeat(500),fontSize:144,rect:{x:.1,y:.1,width:.01,height:.01}};
 await expect(documents.save(thread,doc.id,{requestId:randomUUID(),revision:0,edits:[],ink:ink([text])})).rejects.toThrow(/无法放入/);
 expect((await documents.get(thread,doc.id)).revision).toBe(0);expect(await readdir(folder)).toEqual(before);
});

it('appends old-client paint above saved objects while preserving their editability and background',async()=>{
 const doc=await documents.open(thread,path),stroke=object();await documents.save(thread,doc.id,{requestId:randomUUID(),revision:0,edits:[],ink:ink([stroke])});
 const latest=await documents.save(thread,doc.id,{requestId:randomUUID(),revision:1,edits:[{page:1,type:'highlight',rect:{x:.1,y:.1,width:.3,height:.2},color:'#00ff00'},{page:1,type:'text',text:'Old client',fontSize:14,rect:{x:.1,y:.5,width:.5,height:.1}}]});
 expect(latest.ink?.objects.map(object=>object.type)).toEqual(['ink','highlight','text']);expect(latest.ink?.objects[0].id).toBe(stroke.id);expect(latest.ink?.objects.every(object=>!!object.id)).toBe(true);
 const manifest=JSON.parse(await readFile(join(directory,doc.id,'manifest.json'),'utf8'));expect(manifest.revisions['2'].file).toBe(manifest.revisions['0'].file);
 expect((await documents.page(thread,doc.id,1,2)).blocks.map(block=>block.text).join(' ')).toContain('Old client');
});

it.skipIf(process.platform!=='darwin'||!existsSync(resolve('.local/notability/bin/notability-convert')))('retains a real multi-page native note and its editable added layer across reopen and erasure',async()=>{
 const source=join(home,'native.note');execFileSync(python,['tests/helpers/notability-fixture.py',source,'valid']);
 const original=await readFile(source),doc=await documents.open(thread,source),stroke=object();expect(doc.pageCount).toBe(2);
 await documents.save(thread,doc.id,{requestId:randomUUID(),revision:0,edits:[],ink:ink([stroke])});
 documents=new UwDocuments({directory,python});expect((await documents.get(thread,doc.id)).ink).toEqual(ink([stroke]));
 await documents.save(thread,doc.id,{requestId:randomUUID(),revision:1,edits:[],ink:ink([])});
 expect((await documents.downloadOriginal(thread,doc.id)).bytes).toEqual(original);expect(await readFile(source)).toEqual(original);
 expect((await documents.png(thread,doc.id,1,2)).bytes).toEqual((await documents.png(thread,doc.id,1,0)).bytes);
});
