import {it,expect} from 'vitest';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {UwDocuments} from '../src/server/uw/documents';
import {SessionFileStore} from '../src/server/uw/session-files';
import {textQuery} from '../src/shared/remote/documents';
const thread='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222';

it('saves large text in retryable parts, preserves encoding and commits exactly one complete revision',async()=>{
 const home=await mkdtemp(join(tmpdir(),'text-save-parts-')),docs=new UwDocuments({directory:home});
 try{
  const original=Buffer.concat([Buffer.from([255,254]),Buffer.from('# Original\r\n','utf16le')]),doc=await docs.openBytes(thread,original,'paper.md'),requestId=randomUUID(),parts=['# Updated\n\n','中文🙂 '.repeat(9000),'\n\n$$x^2$$\n'];
  for(let index=0;index<parts.length;index++){
   const request={requestId,revision:0,index,text:parts[index],final:index===parts.length-1};
   const result=await docs.saveTextPart(thread,doc.id,request);
   expect(await docs.saveTextPart(thread,doc.id,request)).toEqual(result);
   expect((await docs.get(thread,doc.id)).revision).toBe(request.final?1:0);
  }
  const saved=(await docs.download(thread,doc.id)).bytes;expect(saved.subarray(0,2)).toEqual(Buffer.from([255,254]));expect(saved.subarray(2).toString('utf16le')).toBe(parts.join('').replaceAll('\n','\r\n'));
  expect((await docs.downloadOriginal(thread,doc.id)).bytes).toEqual(original);
  await expect(docs.saveTextPart(thread,doc.id,{requestId,revision:0,index:0,text:'changed',final:false})).rejects.toMatchObject({status:409});
  await expect(docs.saveTextPart(other,doc.id,{requestId:randomUUID(),revision:0,index:0,text:'other',final:true})).rejects.toMatchObject({status:404});
  await expect(docs.saveTextPart(thread,doc.id,{requestId:randomUUID(),revision:0,index:0,text:'stale',final:true})).rejects.toMatchObject({status:409});
 }finally{await docs.close();await rm(home,{recursive:true,force:true});}
});

it('opens and reads Markdown beyond the former 50 MiB limit without a full-file response',async()=>{
 const home=await mkdtemp(join(tmpdir(),'text-large-open-')),files=new SessionFileStore({dataDir:home,readContext:async()=>({cwd:home,projectRoots:[home]}),assertThread:()=>{}}),docs=new UwDocuments({directory:join(home,'docs'),sessionFiles:files});
 try{const bytes=Buffer.alloc(50*1024*1024+1024,0x61),doc=await docs.openBytes(thread,bytes,'large.md',{convertToPages:false}),offset=50*1024*1024;
  expect(textQuery.parse({revision:0,offset}).offset).toBe(offset);
  const tail=await docs.textContent(thread,doc.id,0,offset);expect(tail.text).toBe('a'.repeat(1024));expect(tail.totalBytes).toBe(bytes.length);expect(tail.nextOffset).toBeUndefined();
  const saved=await docs.saveText(thread,doc.id,{requestId:randomUUID(),revision:0,text:bytes.toString('utf8')+'tail'});expect(saved.revision).toBe(1);expect((await files.get(thread,doc.sourceFileId!)).size).toBe(bytes.length+4);
 }finally{await docs.close();files.close();await rm(home,{recursive:true,force:true});}
},30000);

it('does not accept missing parts or reuse a part number for different text',async()=>{
 const home=await mkdtemp(join(tmpdir(),'text-save-order-')),docs=new UwDocuments({directory:home});
 try{const doc=await docs.openBytes(thread,Buffer.from('original'),'note.md'),requestId=randomUUID();
  await expect(docs.saveTextPart(thread,doc.id,{requestId,revision:0,index:1,text:'tail',final:true})).rejects.toMatchObject({status:409});
  await docs.saveTextPart(thread,doc.id,{requestId,revision:0,index:0,text:'head',final:false});
  await expect(docs.saveTextPart(thread,doc.id,{requestId,revision:0,index:0,text:'different',final:false})).rejects.toMatchObject({status:409});
  expect((await docs.get(thread,doc.id)).revision).toBe(0);expect((await docs.download(thread,doc.id)).bytes.toString()).toBe('original');
 }finally{await docs.close();await rm(home,{recursive:true,force:true});}
});
