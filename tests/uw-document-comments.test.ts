import { fixturePython } from './helpers/python.js';
import {afterEach,beforeEach,expect,it} from 'vitest';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import sharp from 'sharp';
import {UwDocuments,documentSaveSchema} from '../src/server/uw/documents';
import type {UwDocumentComment,UwDocumentEdit} from '../src/shared/uw-documents';

const thread='11111111-1111-4111-8111-111111111111';
const python=resolve('.local/pdf-editor-venv/bin/python');
let home:string,pdf:string,documents:UwDocuments;
const high=(page=1):UwDocumentEdit=>({id:randomUUID(),page,type:'highlight',rect:{x:.1,y:.1,width:.3,height:.06}});
beforeEach(async()=>{
  home=await mkdtemp(join(tmpdir(),'uw-comments-'));pdf=join(home,'source.pdf');
  execFileSync(python,['-c',`import pymupdf,sys
d=pymupdf.open();p=d.new_page(width=600,height=800);p.insert_text((60,90),'Original text');a=p.add_text_annot((450,40),'Existing outside comment');d.new_page(width=600,height=800);d.save(sys.argv[1])`,pdf]);
  documents=new UwDocuments({directory:join(home,'private'),python});
});
afterEach(async()=>{await rm(home,{recursive:true,force:true});});

it('groups multiple pages and drawings into persistent comments without merging the next group',async()=>{
  const doc=await documents.open(thread,pdf),first=high(),second:UwDocumentEdit={id:randomUUID(),page:2,type:'ink',points:[{x:.2,y:.2},{x:.2,y:.5}]};
  const one:UwDocumentComment={id:randomUUID(),text:'请统一这两处标题',markIds:[first.id!,second.id!]};
  const saved=await documents.save(thread,doc.id,{requestId:randomUUID(),revision:0,edits:[first,second],comments:[one]});
  expect(saved.comments).toEqual([one]);expect(saved.marks).toHaveLength(2);
  expect(saved.marks![1].rect.width).toBeGreaterThan(0);expect(saved.marks![1]).not.toHaveProperty('points');
  const next=high(2),two={id:randomUUID(),text:'这处单独改为蓝色',markIds:[next.id!]};
  await documents.save(thread,doc.id,{requestId:randomUUID(),revision:1,edits:[next],comments:[one,two]});
  documents=new UwDocuments({directory:join(home,'private'),python});
  const reopened=await documents.open(thread,pdf);expect(reopened.comments).toEqual([one,two]);expect(reopened.marks).toHaveLength(3);
  expect((await documents.get(thread,doc.id,1)).comments).toEqual([one]);
  expect((await documents.list(thread)).items[0]).not.toHaveProperty('marks');
  const dispatch=await documents.buildDispatch(thread,doc.id,2,{requestId:randomUUID(),note:'按两条意见调整'});
  expect(dispatch.text).toContain('批注 1：请统一这两处标题');expect(dispatch.text).toContain('区域 2：第 2 页，圈画');
  expect(dispatch.text).toContain('批注 2：这处单独改为蓝色');expect(dispatch.text).toContain('左 10%、上 10%、宽 30%、高 6%');
});

it('updates a comment without painting again, keeps old versions and retries idempotently',async()=>{
  const doc=await documents.open(thread,pdf),mark=high(),group={id:randomUUID(),text:'初稿意见',markIds:[mark.id!]};
  await documents.save(thread,doc.id,{requestId:randomUUID(),revision:0,edits:[mark],comments:[group]});
  const png=(await documents.png(thread,doc.id,1,1)).bytes;
  const request={requestId:randomUUID(),revision:1,edits:[],comments:[{...group,text:'修改后的意见'}]};
  const saved=await documents.save(thread,doc.id,request);expect(saved.revision).toBe(2);
  expect((await documents.png(thread,doc.id,1,2)).bytes).toEqual(png);
  documents=new UwDocuments({directory:join(home,'private'),python});expect(await documents.save(thread,doc.id,request)).toEqual(saved);
  expect((await documents.get(thread,doc.id,1)).comments![0].text).toBe('初稿意见');
  const file=join(home,'annotated.pdf');await writeFile(file,(await documents.download(thread,doc.id,2)).bytes);
  const annotations=JSON.parse(execFileSync(python,['-c',`import pymupdf,json,sys
d=pymupdf.open(sys.argv[1]);print(json.dumps([{'text':a.info['content'],'id':a.info['id'],'subject':a.info['subject'],'rect':list(a.rect)} for p in d for a in p.annots() or []]))`,file],{encoding:'utf8'}));
  expect(annotations).toHaveLength(2);expect(annotations.some((a:{text:string})=>a.text==='Existing outside comment')).toBe(true);
  const attached=annotations.find((a:{id:string})=>a.id.startsWith('magic-space-comment:'));
  expect(attached).toMatchObject({text:'修改后的意见',subject:'批注 1'});
  // PDF square annotations expand their hit rectangle by a one-point margin.
  attached.rect.forEach((value:number,index:number)=>expect(Math.abs(value-[60,80,240,128][index])).toBeLessThanOrEqual(1));
  await expect(documents.save(thread,doc.id,{...request,comments:[group]})).rejects.toMatchObject({status:409});
  await documents.save(thread,doc.id,{requestId:randomUUID(),revision:2,edits:[],comments:[]});
  expect((await documents.get(thread,doc.id)).comments).toEqual([]);
  expect((await documents.png(thread,doc.id,1,3)).bytes).toEqual(png);
});

it('retains existing groups for old clients omitting comments and gives legacy drawings stable identities',async()=>{
  const doc=await documents.open(thread,pdf);
  await documents.save(thread,doc.id,{requestId:randomUUID(),revision:0,edits:[{page:1,type:'ink',points:[{x:.1,y:.2},{x:.5,y:.2}]}]});
  const manifest=join(home,'private',doc.id,'manifest.json'),record=JSON.parse(await readFile(manifest,'utf8'));
  delete record.revisions['1'].marks;delete record.revisions['1'].comments;delete record.revisions['1'].edits[0].id;
  await writeFile(manifest,JSON.stringify(record));
  const reopened=await documents.get(thread,doc.id),id=reopened.marks![0].id;
  documents=new UwDocuments({directory:join(home,'private'),python});expect((await documents.get(thread,doc.id)).marks![0].id).toBe(id);
  const comment={id:randomUUID(),text:'给旧圈画补意见',markIds:[id]};
  await documents.save(thread,doc.id,{requestId:randomUUID(),revision:1,edits:[],comments:[comment]});
  const next=await documents.save(thread,doc.id,{requestId:randomUUID(),revision:2,edits:[high()]});
  expect(next.comments).toEqual([comment]);expect(next.marks![0].id).toBe(id);
});

it('rejects dangling, duplicated or multiply assigned marks and empty comment text atomically',async()=>{
  const doc=await documents.open(thread,pdf),mark=high(),comment={id:randomUUID(),text:'意见',markIds:[mark.id!]};
  for(const comments of [
    [{...comment,markIds:[randomUUID()]}], [{...comment,markIds:[mark.id!,mark.id!]}],
    [comment,{...comment,id:randomUUID()}], [comment,{...comment,markIds:[]}], [{...comment,text:'   '}],
  ])await expect(documents.save(thread,doc.id,{requestId:randomUUID(),revision:0,edits:[mark],comments})).rejects.toBeTruthy();
  await expect(documents.save(thread,doc.id,{requestId:randomUUID(),revision:0,edits:[mark,mark],comments:[comment]})).rejects.toMatchObject({status:400});
  expect((await documents.get(thread,doc.id)).revision).toBe(0);
  expect(documentSaveSchema.safeParse({requestId:randomUUID(),revision:0,edits:[]}).success).toBe(false);
});

it('retains image comment geometry and text across saves without altering original or comment-only pixels',async()=>{
  const image=await sharp({create:{width:300,height:200,channels:3,background:'white'}}).png().toBuffer();
  const doc=await documents.openBytes(thread,image,'image.png'),mark=high(),group={id:randomUUID(),text:'请修这个区域',markIds:[mark.id!]};
  await documents.save(thread,doc.id,{requestId:randomUUID(),revision:0,edits:[mark]});
  const before=(await documents.download(thread,doc.id,1)).bytes;
  const saved=await documents.save(thread,doc.id,{requestId:randomUUID(),revision:1,edits:[],comments:[group]});
  expect(saved.comments).toEqual([group]);expect((await documents.download(thread,doc.id,2)).bytes).toEqual(before);
  expect((await documents.download(thread,doc.id,0)).bytes).toEqual(image);
  expect((await documents.buildDispatch(thread,doc.id,2,{requestId:randomUUID()})).text).toContain('批注 1：请修这个区域');
});

it('clears region groups when native content reflows but keeps the old annotated revision intact',async()=>{
  const runtime=fixturePython,file=join(home,'source.docx');
  execFileSync(runtime,['-c',`from docx import Document
import sys
d=Document();d.add_paragraph('Original');d.save(sys.argv[1])`,file]);
  const doc=await documents.open(thread,file),mark=high(),group={id:randomUUID(),text:'旧标题意见',markIds:[mark.id!]};
  await documents.save(thread,doc.id,{requestId:randomUUID(),revision:0,edits:[mark],comments:[group]});
  const block=(await documents.content(thread,doc.id,1)).sections[0].blocks[0];
  const edited=await documents.saveContent(thread,doc.id,{requestId:randomUUID(),revision:1,changes:[{id:block.id,text:'Updated layout'}]});
  expect(edited.marks).toEqual([]);expect(edited.comments).toEqual([]);
  expect((await documents.get(thread,doc.id,1)).comments).toEqual([group]);
},30000);
