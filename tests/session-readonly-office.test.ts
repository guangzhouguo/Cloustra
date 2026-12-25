import {fixtureSoffice} from './helpers/office';
import {it,expect} from 'vitest';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fixturePython} from './helpers/python';
import {UwDocuments} from '../src/server/uw/documents';

it.each(['pptx','docx','xlsx'])('renders %s from chat by path and bytes while M stays empty',async ext=>{
 const home=await mkdtemp(join(tmpdir(),'chat-office-')),thread=randomUUID();
 const docs=new UwDocuments({directory:join(home,'docs'),python:resolve('.local/pdf-editor-venv/bin/python')});
 try{
  const path=join(home,'报告.'+ext);
  const source=ext==='pptx'?'from pptx import Presentation\nd=Presentation();d.slides.add_slide(d.slide_layouts[6]);d.slides.add_slide(d.slide_layouts[6])':ext==='docx'?'from docx import Document\nd=Document();d.add_paragraph("Hello")':'from openpyxl import Workbook\nd=Workbook();d.active["A1"]="Hello"';
  execFileSync(fixturePython,['-c','import sys\n'+source+'\nd.save(sys.argv[1])',path]);
  const raw=await readFile(path),store=docs.createPreviewStore();
  for(const item of [await store.open(thread,path),await store.openBytes(thread,raw,'附件.'+ext)]){
   expect(item).toMatchObject({kind:'pdf',originalKind:ext,pageCount:ext==='pptx'?2:1});
   expect((await store.downloadOriginal(thread,item.id)).bytes.equals(raw)).toBe(true);
   expect((await store.page(thread,item.id,item.pageCount)).width).toBeGreaterThan(0);
  }
  expect((await store.open(thread,path)).kind).toBe('pdf');
  expect((await docs.list(thread)).items).toHaveLength(0);
  expect(await docs.library()).toHaveLength(0);
  expect((await readFile(path)).equals(raw)).toBe(true);
 }finally{await docs.close();await rm(home,{recursive:true,force:true});}
},90000);

it('keeps an unrenderable presentation downloadable without admitting it to M',async()=>{
 const home=await mkdtemp(join(tmpdir(),'chat-broken-')),thread=randomUUID(),docs=new UwDocuments({directory:join(home,'docs')});
 try{
  const store=docs.createPreviewStore(),path=join(home,'broken.pptx');
  await writeFile(path,'broken presentation');
  const doc=await store.open(thread,path);
  expect(doc.kind).toBe('file');
  expect((await store.downloadOriginal(thread,doc.id)).bytes.toString()).toBe('broken presentation');
  expect(await docs.library()).toEqual([]);
 }finally{await docs.close();await rm(home,{recursive:true,force:true});}
});

it.skipIf(process.platform==='win32')('renders a legacy PowerPoint document and keeps the binary source available',async()=>{
 const home=await mkdtemp(join(tmpdir(),'chat-slides-')),thread=randomUUID(),docs=new UwDocuments({directory:join(home,'docs'),python:resolve('.local/pdf-editor-venv/bin/python')});
 try{
  const path=join(home,'legacy.pptx');
  execFileSync(fixturePython,['-c','from pptx import Presentation\nimport sys\nd=Presentation();d.slides.add_slide(d.slide_layouts[6]);d.save(sys.argv[1])',path]);
  execFileSync(fixtureSoffice,['-env:UserInstallation=file://'+join(home,'profile'),'--headless','--convert-to','ppt:MS PowerPoint 97','--outdir',home,path],{timeout:30000,stdio:'ignore'});
  const file=join(home,'legacy.ppt'),raw=await readFile(file),store=docs.createPreviewStore();
  const preview=await store.open(thread,file);
  expect(preview).toMatchObject({kind:'pdf',originalKind:'ppt',pageCount:1});
  const native=await store.downloadOriginal(thread,preview.id);
  expect(native.mime).toBe('application/vnd.ms-powerpoint');
  expect(native.bytes.equals(raw)).toBe(true);
  expect(await docs.library()).toEqual([]);
  const saved=await docs.open(thread,file);
  expect(saved).toMatchObject({kind:'pdf',originalKind:'ppt',pageCount:1});
  await expect(docs.content(thread,saved.id)).rejects.toMatchObject({status:415});
  await expect(docs.openBytes(thread,raw,'wrong.doc')).rejects.toMatchObject({status:415});
 }finally{await docs.close();await rm(home,{recursive:true,force:true});}
},75000);

it('rechecks access to a cached preview after losing permission for its session',async()=>{
 const home=await mkdtemp(join(tmpdir(),'chat-access-')),thread=randomUUID();
 let allowed=true;
 const docs=new UwDocuments({directory:join(home,'docs'),assertThread:async()=>{if(!allowed)throw Object.assign(Error('archived'),{status:403});}});
 try{
  const store=docs.createPreviewStore(),doc=await store.openBytes(thread,Buffer.from('draft'),'notes.txt');
  allowed=false;
  await expect(store.get(thread,doc.id)).rejects.toMatchObject({status:403});
  await expect(store.downloadOriginal(thread,doc.id)).rejects.toMatchObject({status:403});
 }finally{await docs.close();await rm(home,{recursive:true,force:true});}
});

it('lets a saved preview be read while importing another attachment',async()=>{
 const home=await mkdtemp(join(tmpdir(),'chat-concurrent-')),thread=randomUUID(),other=randomUUID();
 let unblock!:()=>void,markStarted!:()=>void;
 const waiting=new Promise<void>(resolve=>{unblock=resolve;}),started=new Promise<void>(resolve=>{markStarted=resolve;});
 const docs=new UwDocuments({directory:join(home,'docs'),assertThread:async id=>{
  if(id===other){markStarted();await waiting;}
 }});
 try{
  const store=docs.createPreviewStore(),doc=await store.openBytes(thread,Buffer.from('ready'),'notes.txt');
  const opening=store.openBytes(other,Buffer.from('pending'),'other.txt');
  try{
   await started;
   expect((await store.downloadOriginal(thread,doc.id)).bytes.toString()).toBe('ready');
  }finally{unblock();await opening;}
 }finally{await docs.close();await rm(home,{recursive:true,force:true});}
});
