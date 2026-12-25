import {afterEach,beforeEach,expect,it} from 'vitest';
import {mkdtemp,readFile,writeFile,rm,readdir} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {UwDocuments} from '../src/server/uw/documents';
import {convertNotability} from '../src/server/uw/notability-preview';
const thread='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222';
const python=resolve('.local/pdf-editor-venv/bin/python'),native=resolve('.local/notability/bin/notability-convert');
const legacy=it.skipIf(process.platform!=='darwin'||!existsSync(native));
let home:string,documents:UwDocuments;
beforeEach(async()=>{home=await mkdtemp(join(tmpdir(),'butler-notability-'));documents=new UwDocuments({directory:join(home,'documents'),python});});
afterEach(async()=>{await rm(home,{recursive:true,force:true});});
function fixture(mode='valid'){const path=join(home,mode+'.note');execFileSync(python,['tests/helpers/notability-fixture.py',path,mode]);return path;}
legacy('converts a two-page note with PDF backgrounds, typed text, image and ink, caches it, and preserves native bytes',async()=>{
 const source=fixture(),original=await readFile(source),doc=await documents.open(thread,source);
 expect(doc).toMatchObject({kind:'pdf',notabilityFormat:'note',pageCount:2,revision:0});expect(doc.originalKind).toBeUndefined();expect(doc.notabilityWarnings?.length).toBeGreaterThan(0);
 expect((await documents.page(thread,doc.id,1)).blocks.map(b=>b.text).join('')).toContain('Typed note text');expect((await documents.page(thread,doc.id,2)).blocks.map(b=>b.text).join('')).toContain('Background page 2');
 const imported=await documents.download(thread,doc.id,0);expect(imported.mime).toBe('application/pdf');expect(imported.name.endsWith('.pdf')).toBe(true);
 expect((await documents.downloadOriginal(thread,doc.id)).bytes).toEqual(original);expect(await readFile(source)).toEqual(original);
 const before=await readFile(join(home,'documents',doc.id,'notability-preview.pdf'));expect((await documents.open(thread,source)).id).toBe(doc.id);expect(await readFile(join(home,'documents',doc.id,'notability-preview.pdf'))).toEqual(before);
 expect((await documents.png(thread,doc.id,1)).bytes.subarray(1,4).toString()).toBe('PNG');
 const revision=await documents.save(thread,doc.id,{requestId:randomUUID(),revision:0,edits:[{type:'text',page:2,text:'Butler added text',rect:{x:.1,y:.5,width:.7,height:.08},fontSize:18}]});
 expect(revision.revision).toBe(1);expect((await documents.page(thread,doc.id,2,1)).blocks.map(b=>b.text).join('')).toContain('Butler added text');expect((await documents.downloadOriginal(thread,doc.id)).bytes).toEqual(original);
 const copy=await documents.addFromLibrary(other,thread,doc.id);expect(copy.notabilityFormat).toBe('note');expect((await documents.downloadOriginal(other,copy.id)).bytes).toEqual(original);expect((await documents.download(other,copy.id)).bytes).toEqual((await documents.download(thread,doc.id,1)).bytes);
},20000);
it('renders the public CC0 NTB sample, supports annotation revisions, retries and cross-session isolation',async()=>{
 const original=await readFile('tests/fixtures/notability/scribbles.ntb'),doc=await documents.openBytes(thread,original,'笔迹.NTB');
 expect(doc).toMatchObject({notabilityFormat:'ntb',pageCount:1,kind:'pdf'});expect((await documents.resolveBytes(thread,original,'笔迹.NTB'))?.id).toBe(doc.id);
 const request={requestId:randomUUID(),revision:0,edits:[{type:'ink' as const,page:1,points:[{x:.1,y:.1},{x:.25,y:.3}],color:'#cc3333'}]};
 const saved=await documents.save(thread,doc.id,request);expect(saved.revision).toBe(1);
 documents=new UwDocuments({directory:join(home,'documents'),python});expect((await documents.save(thread,doc.id,request)).revision).toBe(1);
 expect((await documents.downloadOriginal(thread,doc.id)).bytes).toEqual(original);expect((await documents.download(thread,doc.id,1)).bytes).not.toEqual((await documents.download(thread,doc.id,0)).bytes);
 await expect(documents.get(other,doc.id)).rejects.toMatchObject({status:404});await expect(documents.downloadOriginal(other,doc.id)).rejects.toMatchObject({status:404});
 await expect(documents.save(thread,doc.id,{...request,requestId:randomUUID()})).rejects.toMatchObject({status:409});
},15000);
legacy('uses PDF result paths when sending a derived note and retains the native original across refresh',async()=>{
 const source=fixture(),original=await readFile(source),doc=await documents.open(thread,source);
 const sent=await documents.buildDispatch(thread,doc.id,0,{requestId:randomUUID()});expect(sent.text).toContain('Notability 原文件');expect(sent.text).toContain('notability-preview.pdf');
 const target=/^结果路径：(.+)$/m.exec(sent.text)![1];expect(target.endsWith('.pdf')).toBe(true);
 execFileSync(python,['-c',`import pymupdf,sys\nd=pymupdf.open();p=d.new_page();p.insert_text((60,60),'Agent result');d.save(sys.argv[1])`,target]);
 const items=(await documents.refresh(thread)).items;expect(items).toHaveLength(2);const next=items.find(d=>d.id!==doc.id)!;expect(next.name.endsWith('.pdf')).toBe(true);expect(next.kind).toBe('pdf');expect((await documents.downloadOriginal(thread,doc.id)).bytes).toEqual(original);
},15000);
legacy('rejects traversal, symlinks, duplicate entries, cycles, invalid counts, external resources and broken PDFs without publishing partial files',async()=>{
 for(const mode of ['traversal','symlink','duplicate','cycle','cycle-extra','nested-uid','oversize-count','reference','bad-pdf','ambiguous']){
  const path=fixture(mode),before=await readFile(path);await expect(documents.open(thread,path)).rejects.toMatchObject({status:422});expect(await readFile(path)).toEqual(before);
 }
 expect((await documents.list(thread)).items).toEqual([]);expect((await readdir(join(home,'documents'))).filter(name=>/^[a-f\d-]{36}$/.test(name))).toEqual([]);
},20000);
it('rejects unsupported NTB assets and events rather than silently dropping them',async()=>{
 for(const mode of ['asset','event','truncated']){
  const file=join(home,mode+'.ntb');execFileSync(python,['-c',`import zipfile,sys,struct\nsys.path.insert(0,'scripts/notability')\nfrom ntb import Table\nwith zipfile.ZipFile(sys.argv[1]) as z: data={n:z.read(n) for n in z.namelist()}\nif sys.argv[3]=='asset': data['assets/image.png']=b'image'\nelse:\n b=bytearray(data['noteBundle']);r=Table(b,struct.unpack_from('<I',b)[0]);op=Table(b,r.vector(6,True)[-1]);b[op.field(4)]=8;data['noteBundle']=b if sys.argv[3]=='event' else b[:20]\nwith zipfile.ZipFile(sys.argv[2],'w') as z:\n for n,b in data.items():z.writestr(n,b)`,resolve('tests/fixtures/notability/scribbles.ntb'),file,mode]);
  await expect(documents.open(thread,file)).rejects.toMatchObject({status:422});
 }
 expect((await documents.list(thread)).items).toEqual([]);
});
it('rejects another app\'s .note format and terminates a timed-out conversion',async()=>{
 await expect(documents.openBytes(thread,Buffer.from('noteSN_FILE_VER_'),'other.note')).rejects.toMatchObject({status:422});
 const worker=join(home,'slow.py');await writeFile(worker,'import time\ntime.sleep(30)\n');
 await expect(convertNotability('ignored',home,python,{worker,timeoutMs:80})).rejects.toMatchObject({status:503});
 // The concurrency slot is released after failure.
 const result=await convertNotability(resolve('tests/fixtures/notability/scribbles.ntb'),home,python);expect(result.kind).toBe('ntb');
});
