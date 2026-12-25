import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,toNamespacedPath} from 'node:path';
import {officeContentWorker,readOfficeContent} from '../src/server/uw/office-content';
import {UwDocuments} from '../src/server/uw/documents';
import {secureDirectory} from '../src/shared/private-files.mjs';
import {fixturePython} from './helpers/python';

describe.runIf(process.platform==='win32')('Windows document UTF-8 worker protocols',()=>{
 let home:string,documents:UwDocuments|undefined;
 const thread='11111111-1111-4111-8111-111111111111',original='中文预算段落',changed='轻量保存中文与表情🙂';
 beforeEach(async()=>{
  home=await mkdtemp(join(tmpdir(),'office-encoding-'));secureDirectory(home);
  // Production workers must override a legacy parent encoding, including when
  // the test runner itself was started with UTF-8 enabled.
  vi.stubEnv('PYTHONUTF8','0');vi.stubEnv('PYTHONIOENCODING','cp936');
 });
 afterEach(async()=>{try{await documents?.close();documents=undefined;await rm(home,{recursive:true,force:true,maxRetries:3});}finally{vi.unstubAllEnvs();}});
 function createOffice(kind:'docx'|'xlsx',path:string){
  const script=kind==='docx'?'from docx import Document\nimport sys\nd=Document();d.add_paragraph(sys.argv[2]);d.save(sys.argv[1])':'from openpyxl import Workbook\nimport sys\nw=Workbook();w.active.title="预算";w.active["A1"]=sys.argv[2];w.active.print_area="A1:B2";w.save(sys.argv[1])';
  execFileSync(fixturePython,['-c',script,toNamespacedPath(path),original],{windowsHide:true});
 }
 it.each(['docx','xlsx'] as const)('round-trips real %s Chinese text and long output paths with a CP936 parent',async kind=>{
  const input=join(home,'input.'+kind),folder=join(home,'深层目录-'+ 'long-path-'.repeat(19));await mkdir(folder);createOffice(kind,input);
  const before=await readOfficeContent(fixturePython,input,kind,0),block=before.sections[0].blocks[0];
  expect(block.text).toBe(original);if(kind==='xlsx')expect(before.sections[0].title).toBe('预算');
  const output=join(folder,'中文编辑结果.'+kind);expect(output.length).toBeGreaterThan(260);
  await officeContentWorker(fixturePython,{action:'save',input,output,kind,changes:[{id:block.id,text:changed,valueType:'string'}]});
  expect((await readOfficeContent(fixturePython,output,kind,1)).sections[0].blocks[0].text).toBe(changed);
  expect((await readOfficeContent(fixturePython,input,kind,0)).sections[0].blocks[0].text).toBe(original);
 });
 it.each(['docx','xlsx'] as const)('commits a Chinese %s lightweight edit and reopens its native revision',async kind=>{
  const input=join(home,'中文文件.'+kind);createOffice(kind,input);
  documents=new UwDocuments({directory:join(home,'中文文档根-'+ 'nested-'.repeat(12)),python:fixturePython});
  const document=await documents.openBytes(thread,await readFile(input),'中文文件.'+kind);expect(document.originalKind).toBe(kind);
  const content=await documents.content(thread,document.id),block=content.sections[0].blocks[0];expect(block.text).toBe(original);
  const request={requestId:randomUUID(),revision:0,changes:[{id:block.id,text:changed,valueType:'string' as const}]};
  const saved=await documents.saveContent(thread,document.id,request);expect(saved.revision).toBe(1);
  expect((await documents.content(thread,document.id,1)).sections[0].blocks[0].text).toBe(changed);
  expect((await documents.content(thread,document.id,0)).sections[0].blocks[0].text).toBe(original);
  expect((await documents.saveContent(thread,document.id,request)).revision).toBe(1);
  const exported=join(home,'exported.'+kind);await writeFile(exported,(await documents.downloadNative(thread,document.id)).bytes);
  expect((await readOfficeContent(fixturePython,exported,kind,1)).sections[0].blocks[0].text).toBe(changed);
 },90000);
 it('returns real PDF Chinese page text over the document worker pipe',async()=>{
  const input=join(home,'中文页面.pdf');
  execFileSync(fixturePython,['-c','import pymupdf,sys\nd=pymupdf.open();p=d.new_page();p.insert_text((40,50),sys.argv[2],fontname="china-s");d.save(sys.argv[1])',input,original],{windowsHide:true});
  documents=new UwDocuments({directory:join(home,'documents'),python:fixturePython});const document=await documents.openBytes(thread,await readFile(input),'中文页面.pdf');
  expect((await documents.page(thread,document.id,1)).blocks.map(block=>block.text).join('').replace(/\s/g,'')).toBe(original);
 });
});
