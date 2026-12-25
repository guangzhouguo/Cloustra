import {afterEach,expect,it} from 'vitest';
import {mkdtemp,rm,writeFile,stat,symlink,link} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {strToU8,zipSync} from 'fflate';
import {compileFileIndexQuery} from '../src/server/file-search-builtin-predicate.js';
import {builtinFileTypes,readBuiltinFileContent,verifiedBuiltinFileTypes} from '../src/server/file-search-builtin-content.js';
import {minimalPdf} from './helpers/minimal-pdf.js';

const roots:string[]=[];
afterEach(async()=>{for(const dir of roots.splice(0)) await rm(dir,{recursive:true,force:true});});
async function file(name:string,bytes:string|Uint8Array) {
  const dir=await mkdtemp(join(tmpdir(),'butler-builtin-fields-'));
  roots.push(dir);
  const path=join(dir,name);
  await writeFile(path,bytes);
  return path;
}
const signal=()=>new AbortController().signal;
const fields={name:'Résumé — 星云*?「α′」.pdf',types:['com.adobe.pdf','public.item']};
const match=(expression:string,extra={})=>compileFileIndexQuery(expression).match({...fields,...extra});

it('preserves escaped globs, punctuation and Unicode while honoring literal, case, diacritic and word flags',()=>{
  expect(match(String.raw`kMDItemFSName == "*resume — 星云\*\?「α′」*"cd`)).toBe(true);
  expect(match(String.raw`kMDItemFSName == "*星云\*\?*"cd`,{name:'星云abc'})).toBe(false);
  expect(match(String.raw`kMDItemTitle == "*a\"b\\c\'d*"cd`,{title:'A"B\\C\'D'})).toBe(true);
  expect(match('kMDItemFSName == "*.PDF"c')).toBe(true);
  expect(match('kMDItemFSName == "*.PDF"')).toBe(false);
  expect(match('kMDItemTextContent == "lock"cdw',{text:'blocking'})).toBe(false);
  expect(match('kMDItemTextContent == "lock"cdw',{text:'字 α′ (LOCK)!'})).toBe(true);
  expect(match('kMDItemTextContent == "cosmology"cdw',{text:'论证string cosmology修正'})).toBe(true);
  expect(match('kMDItemFSName == "a?c*d"c',{name:'a🌿c_123d'})).toBe(true);
  expect(match('kMDItemFSName == "*α′*"cd',{name:"α title"})).toBe(false);
});

it('short-circuits anonymous metadata requests through grouped OR, AND and negation',()=>{
  const name='kMDItemFSName == "*.pdf"c',type='kMDItemContentTypeTree == "public.image"',by='kMDItemAuthors == "*li*"cd';
  expect(match('('+by+' || '+name+') && !('+type+')')).toBe(true);
  expect(match('('+by+' || '+type+') && '+name)).toBe('needs_content');
  expect(match(by+' && '+type)).toBe(false);
  expect(match('kMDItemAuthors != "*li*"cd',{authors:['Xu','Lin']})).toBe(false);
  expect(match('kMDItemAuthors != "*li*"cd',{authors:[]})).toBe(true);
  expect(match('kMDItemTextContent != "*opal*"cd',{text:'truncated pages',limited:true})).toBe('needs_content');
  expect(match('kMDItemTextContent != "*opal*"cd',{text:'an opal',limited:true})).toBe(false);
  expect(match('!('+by+')')).toBe('needs_content');
  expect(match(type+' && '+by+' || '+name)).toBe(true);
  expect(compileFileIndexQuery(name).needsContent).toBe(false);
  expect(compileFileIndexQuery(by).usesText).toBe(false);
  expect(compileFileIndexQuery('kMDItemTextContent == "dust"cdw').usesText).toBe(true);
  for(const bad of ['','kMDItemURL == "*"','kMDItemFSName == "*"cc','kMDItemFSName == "x" OR true','('+by,'()','kMDItemFSName = ""','kMDItemTitle == "x" || '])
    expect(()=>compileFileIndexQuery(bad)).toThrow();
});

it('reads bounded real text (including UTF-16), reports clipped and unreadable data, and rejects stale identity',async()=>{
  const md=await file('note.md',Buffer.concat([Buffer.from([255,254]),Buffer.from('# 星云手记\r\nalpha α′','utf16le')]));
  const original=await stat(md);
  expect(await readBuiltinFileContent(md,original,signal())).toEqual({text:'# 星云手记\nalpha α′',title:'星云手记',authors:[],limited:false});
  await writeFile(md,'different bytes');
  expect(await readBuiltinFileContent(md,original,signal())).toEqual({text:'',title:'',authors:[],limited:true});
  const oversized=await file('wide.txt','猫'.repeat(100000));
  const clipped=await readBuiltinFileContent(oversized,await stat(oversized),signal());
  expect(clipped.limited).toBe(true);expect(clipped.text.startsWith('猫猫')).toBe(true);
  const binary=await file('text.txt',Buffer.from([1,2,0,4]));
  expect((await readBuiltinFileContent(binary,await stat(binary),signal())).text).toBe('');
});

it('reads actual PDF Info title, author and text; scan-only or truncated scopes remain limited',async()=>{
  const base=minimalPdf(['Opal diffraction at the boundary.']);
  const source=base.toString(),prev=Number(/startxref\s+(\d+)/u.exec(source)![1]);
  const id=Number(/trailer\s*<< \/Size (\d+)/u.exec(source)![1]);
  const obj=id+' 0 obj\n<< /Title (Silt matrices) /Author (Aster Vale) >>\nendobj\n';
  const xref='xref\n'+id+' 1\n'+String(base.length).padStart(10,'0')+' 00000 n \ntrailer\n<< /Size '+(id+1)+' /Root 1 0 R /Prev '+prev+' /Info '+id+' 0 R >>\nstartxref\n'+(base.length+Buffer.byteLength(obj))+'\n%%EOF\n';
  const pdf=await file('opaque.pdf',Buffer.concat([base,Buffer.from(obj+xref)]));
  const doc=await readBuiltinFileContent(pdf,await stat(pdf),signal());
  expect(doc).toMatchObject({title:'Silt matrices',authors:['Aster Vale'],limited:false});
  expect(doc.text).toContain('Opal diffraction at the boundary.');
  expect(await readBuiltinFileContent(pdf,await stat(pdf),signal(),true)).toEqual({title:doc.title,authors:doc.authors,text:'',limited:false});
  const blank=await file('blank.pdf',minimalPdf(['']));
  expect((await readBuiltinFileContent(blank,await stat(blank),signal())).limited).toBe(true);
  const bounded=await file('many.pdf',minimalPdf([...Array<string>(16).fill('in scope'),'outside the bounded pages']));
  const subset=await readBuiltinFileContent(bounded,await stat(bounded),signal());
  expect(subset.limited).toBe(true);expect(subset.text).not.toContain('outside');
});

it('extracts OOXML metadata separately from the visible text, preserving adjacent mixed-language runs',async()=>{
  const rel='http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const doc=await file('opaque.docx',zipSync({
    '[Content_Types].xml':strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
    '_rels/.rels':strToU8('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="'+rel+'/officeDocument" Target="word/document.xml"/></Relationships>'),
    'docProps/core.xml':strToU8('<core xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>双曲弦</dc:title><dc:creator>林云</dc:creator></core>'),
    'word/document.xml':strToU8('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>α′修</w:t></w:r><w:r><w:t>正</w:t></w:r></w:p><w:del><w:r><w:t>removed</w:t></w:r></w:del></w:body></w:document>'),
  }));
  expect(await readBuiltinFileContent(doc,await stat(doc),signal())).toEqual({title:'双曲弦',authors:['林云'],text:'α′修正\n',limited:false});
  expect(await readBuiltinFileContent(doc,await stat(doc),signal(),true)).toEqual({title:'双曲弦',authors:['林云'],text:'',limited:false});
});

it('reads slide text and referenced spreadsheet cells without indexing unused shared strings',async()=>{
  const rel='http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const sheets='http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  for(const kind of ['pptx','xlsx']){
    const xls=kind==='xlsx',part=xls?'xl/workbook.xml':'ppt/presentation.xml';
    const media=xls?'spreadsheetml.sheet':'presentationml.presentation';
    const parts:Record<string,Uint8Array>={
      '[Content_Types].xml':strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/'+part+'" ContentType="application/vnd.openxmlformats-officedocument.'+media+'.main+xml"/></Types>'),
      '_rels/.rels':strToU8('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="'+rel+'/officeDocument" Target="'+part+'"/></Relationships>'),
      [part]:strToU8('<root/>'),
    };
    if(xls){
      parts['xl/sharedStrings.xml']=strToU8('<sst xmlns="'+sheets+'"><si><t>研究主题</t></si><si><t>orphan secret</t></si></sst>');
      parts['xl/worksheets/sheet1.xml']=strToU8('<worksheet xmlns="'+sheets+'"><sheetData><row><c t="s"><v>0</v></c></row></sheetData></worksheet>');
    }else parts['ppt/slides/slide1.xml']=strToU8('<a:p xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:r><a:t>研究主题</a:t></a:r></a:p>');
    const path=await file('fixture.'+kind,zipSync(parts));
    const content=await readBuiltinFileContent(path,await stat(path),signal());
    expect(content.limited).toBe(false);expect(content.text.trim()).toBe('研究主题');
  }
});

it('checks the actual header and fixed version before returning an openable type',async()=>{
  expect(builtinFileTypes('/App.app',true)).toContain('com.apple.application-bundle');
  expect(builtinFileTypes('/folder',true)).toContain('public.folder');
  const disguised=await file('fake.jpg','not an image');
  expect(await verifiedBuiltinFileTypes(disguised,await stat(disguised),signal())).toEqual([]);
  const command=await file('script.pdf','#!/bin/sh\n');
  expect(await verifiedBuiltinFileTypes(command,await stat(command),signal())).toContain('public.script');
  const pdf=await file('valid.pdf',minimalPdf());
  expect(await verifiedBuiltinFileTypes(pdf,await stat(pdf),signal())).toContain('com.adobe.pdf');
  const pointer=pdf+'.link';await symlink(pdf,pointer);
  expect(await verifiedBuiltinFileTypes(pointer,await stat(pdf),signal())).toEqual([]);
  const linked=pdf+'.copy';await link(pdf,linked);
  expect(await verifiedBuiltinFileTypes(pdf,await stat(pdf),signal())).toEqual([]);
  const cancel=new AbortController();cancel.abort();
  await expect(readBuiltinFileContent(pdf,await stat(pdf),cancel.signal)).rejects.toThrow();
});
