import { fixturePython } from './helpers/python.js';
import {afterEach,beforeEach,expect,it} from 'vitest';
import {randomUUID,createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtemp,readFile,rm,writeFile,access,mkdir,realpath,symlink,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import sharp from 'sharp';
import {UwDocuments} from '../src/server/uw/documents';
import {groupMagicSpace} from '../src/client/magic-space-client';

const thread='11111111-1111-4111-8111-111111111111',python=resolve('.local/pdf-editor-venv/bin/python');
let home:string,source:string,documents:UwDocuments;
const pixels=(background:string)=>sharp({create:{width:160,height:100,channels:3,background}}).png().toBuffer();
function target(text:string){const path=/^结果路径：(.+)$/m.exec(text)?.[1];expect(path).toBeTruthy();return path!;}
async function legacyTarget(doc:{id:string;name:string;sourceKey?:string},bytes:Buffer){
  const folder=join(home,'private','.results',thread,doc.sourceKey!);await mkdir(folder,{recursive:true});
  const output=join(await realpath(folder),'result.png');
  await writeFile(output,bytes);
  const manifest=(id:string,content:Buffer)=>writeFile(join(folder,'manifest.json'),JSON.stringify({version:1,threadId:thread,sourceKey:doc.sourceKey,name:doc.name,kind:'image',targetPath:output,observedHash:createHash('sha256').update(content).digest('hex'),documentId:id}));
  await manifest(doc.id,bytes);return {output,manifest};
}

beforeEach(async()=>{home=await mkdtemp(join(tmpdir(),'magic-results-'));source=join(home,'palace.png');await writeFile(source,await pixels('red'));documents=new UwDocuments({directory:join(home,'private'),python});});
afterEach(async()=>{await rm(home,{recursive:true,force:true});});

it('updates the same asset from its explicit result path across two edit cycles, retaining original and annotation history',async()=>{
  const original=await readFile(source),doc=await documents.open(thread,source),mark=randomUUID();
  await documents.save(thread,doc.id,{requestId:randomUUID(),revision:0,edits:[{id:mark,page:1,type:'highlight',rect:{x:.1,y:.1,width:.5,height:.2}}],comments:[{id:randomUUID(),text:'这里改为下雪',markIds:[mark]}]});
  const annotated=(await documents.download(thread,doc.id,1)).bytes;
  const request={requestId:randomUUID(),note:'按批注处理'},dispatch=await documents.buildDispatch(thread,doc.id,1,request),output=target(dispatch.text);
  expect(output).toMatch(/\.results\/[^/]+\/[0-9a-f]{64}\/[0-9a-f-]{36}\/result\.png$/);
  expect((await documents.refresh(thread)).items).toHaveLength(1);
  await expect(access(output)).rejects.toMatchObject({code:'ENOENT'});
  const snow=await pixels('white');await writeFile(output,snow);
  const first=groupMagicSpace((await documents.refresh(thread)).items);
  expect(first).toHaveLength(1);expect(first[0].key).toBe(doc.sourceKey);expect(first[0].latest.id).not.toBe(doc.id);
  expect(first[0].history.map(item=>item.id)).toEqual([doc.id]);expect(first[0].latest.name).toBe(doc.name);
  expect((await documents.download(thread,first[0].latest.id,0)).bytes).toEqual(snow);
  expect((await documents.download(thread,doc.id,1)).bytes).toEqual(annotated);expect(await readFile(source)).toEqual(original);
  expect((await documents.open(thread,output)).id).toBe(first[0].latest.id);
  expect((await documents.list(thread)).items).toHaveLength(2);
  // Replayed handoffs neither reset the produced image nor create another dispatch path.
  expect(await documents.buildDispatch(thread,doc.id,1,request)).toEqual(dispatch);expect(await readFile(output)).toEqual(snow);
  const current=first[0].latest;
  await documents.save(thread,current.id,{requestId:randomUUID(),revision:0,edits:[{page:1,type:'ink',points:[{x:.2,y:.2},{x:.8,y:.8}]}]});
  const secondDispatch=await documents.buildDispatch(thread,current.id,1,{requestId:randomUUID(),note:'再改成夜景'});
  const secondOutput=target(secondDispatch.text);expect(secondOutput).not.toBe(output);await expect(access(secondOutput)).rejects.toMatchObject({code:'ENOENT'});expect(await readFile(output)).toEqual(snow);
  const night=await pixels('navy');await writeFile(secondOutput,night);
  documents=new UwDocuments({directory:join(home,'private'),python});
  const second=groupMagicSpace((await documents.refresh(thread)).items);
  expect(second).toHaveLength(1);expect(second[0].history).toHaveLength(2);
  expect((await documents.download(thread,second[0].latest.id,0)).bytes).toEqual(night);
  expect((await documents.get(thread,current.id)).revision).toBe(1);
  expect(groupMagicSpace((await documents.refresh(thread)).items)[0].latest.id).toBe(second[0].latest.id);
});

it('never promotes absent output or an unrelated file and retains the last good result during partial writes',async()=>{
  const doc=await documents.open(thread,source),output=target((await documents.buildDispatch(thread,doc.id,0,{requestId:randomUUID()})).text);
  await writeFile(join(home,'unrelated-latest.png'),await pixels('blue'));
  expect((await documents.refresh(thread)).items).toHaveLength(1);
  await writeFile(output,'incomplete image bytes');expect((await documents.refresh(thread)).items).toHaveLength(1);
  await writeFile(output,(await pixels('blue')).subarray(0,32));expect((await documents.refresh(thread)).items).toHaveLength(1);
  const pdf=join(home,'wrong.pdf');execFileSync(python,['-c',`import pymupdf,sys\nd=pymupdf.open();d.new_page();d.save(sys.argv[1])`,pdf]);
  await writeFile(output,await readFile(pdf));expect((await documents.refresh(thread)).items).toHaveLength(1);
  await writeFile(output,await pixels('blue'));expect((await documents.refresh(thread)).items).toHaveLength(2);
  await rm(output);const retained=groupMagicSpace((await documents.refresh(thread)).items);expect(retained[0].latest.id).not.toBe(doc.id);
});

it('continues original external-file synchronization without oscillating back to unchanged source or result',async()=>{
  const doc=await documents.open(thread,source),output=target((await documents.buildDispatch(thread,doc.id,0,{requestId:randomUUID()})).text);
  await writeFile(output,await pixels('blue'));
  const result=groupMagicSpace((await documents.refresh(thread)).items)[0].latest;
  for(let index=0;index<2;index++)expect(groupMagicSpace((await documents.refresh(thread)).items)[0].latest.id).toBe(result.id);
  const updated=await pixels('green');await writeFile(source,updated);
  const external=groupMagicSpace((await documents.refresh(thread)).items)[0].latest;expect(external.id).not.toBe(result.id);
  expect(external.sourceKey).toBe(doc.sourceKey);expect((await documents.download(thread,external.id,0)).bytes).toEqual(updated);
  expect(groupMagicSpace((await documents.refresh(thread)).items)[0].latest.id).toBe(external.id);
  await writeFile(source,await pixels('red'));
  expect(groupMagicSpace((await documents.refresh(thread)).items)[0].latest.id).toBe(doc.id);
  expect(groupMagicSpace((await documents.refresh(thread)).items)[0].latest.id).toBe(doc.id);
});

it('accepts an updated native Word file at the same bound result path and preserves original Office bytes',async()=>{
  const runtime=fixturePython,word=join(home,'report.docx');
  const make=(path:string,text:string)=>execFileSync(runtime,['-c',`from docx import Document\nimport sys\nd=Document();d.add_paragraph(sys.argv[2]);d.save(sys.argv[1])`,path,text]);
  make(word,'Original report');const original=await readFile(word),doc=await documents.open(thread,word);
  const output=target((await documents.buildDispatch(thread,doc.id,0,{requestId:randomUUID()})).text);expect(output.endsWith('result.docx')).toBe(true);
  make(output,'Returned edited report');
  const opened=await documents.open(thread,output);expect(opened.sourceKey).toBe(doc.sourceKey);expect(opened.originalKind).toBe('docx');
  expect((await documents.content(thread,opened.id,0)).sections[0].blocks[0].text).toBe('Returned edited report');
  const groups=groupMagicSpace((await documents.refresh(thread)).items);expect(groups).toHaveLength(1);expect(groups[0].latest.id).toBe(opened.id);
  expect((await documents.downloadOriginal(thread,doc.id)).bytes).toEqual(original);expect(await readFile(word)).toEqual(original);
},30000);

it('resolves original, annotation and returned links to the same current Magic Space file after editing',async()=>{
  const doc=await documents.open(thread,source);
  const dispatch=await documents.buildDispatch(thread,doc.id,0,{requestId:randomUUID(),note:'修改并覆盖这份文件'});
  expect(dispatch.text).toContain('此路径最初不存在');
  const output=target(dispatch.text),edited=await pixels('blue');
  await writeFile(output,edited);
  const groups=groupMagicSpace((await documents.refresh(thread)).items);
  expect(groups).toHaveLength(1);
  for(const path of [source,output]){
    const reopened=await documents.resolve(thread,path);
    expect(reopened?.id).toBe(groups[0].latest.id);
    expect(reopened?.sourceKey).toBe(doc.sourceKey);
    expect((await documents.download(thread,reopened!.id)).bytes).toEqual(edited);
  }
  const second=await documents.buildDispatch(thread,groups[0].latest.id,0,{requestId:randomUUID(),note:'再次修改'});
  expect(target(second.text)).not.toBe(output);
});

// A byte-deduplicated result identity would incorrectly reuse A's annotated revision.
it('adopts clean A, B, A occurrences while replay, no output and refresh preserve annotations and history',async()=>{
  const clean=await readFile(source),original=await documents.open(thread,source);
  const dispatch=await documents.buildDispatch(thread,original.id,0,{requestId:randomUUID()}),firstPath=target(dispatch.text);
  await writeFile(firstPath,clean);
  const a=groupMagicSpace((await documents.refresh(thread)).items)[0].latest;
  expect(a.id).not.toBe(original.id);expect(a.revision).toBe(0);
  await documents.save(thread,a.id,{requestId:randomUUID(),revision:0,edits:[{page:1,type:'highlight',rect:{x:.1,y:.1,width:.5,height:.2}}]});
  const annotation=(await documents.download(thread,a.id,1)).bytes;
  const pending={requestId:randomUUID(),note:'仅讨论内容'},chat=await documents.buildDispatch(thread,a.id,1,pending);
  await expect(access(target(chat.text))).rejects.toMatchObject({code:'ENOENT'});
  documents=new UwDocuments({directory:join(home,'private'),python});
  expect(groupMagicSpace((await documents.refresh(thread)).items)[0].latest).toMatchObject({id:a.id,revision:1});
  expect(await documents.buildDispatch(thread,a.id,1,pending)).toEqual(chat);
  await writeFile(target(chat.text),clean);
  const cleanAgain=groupMagicSpace((await documents.refresh(thread)).items)[0].latest;
  expect(cleanAgain.id).not.toBe(a.id);expect(cleanAgain.revision).toBe(0);
  expect((await documents.download(thread,cleanAgain.id)).bytes).toEqual(clean);
  let lastOutput='';
  for(const bytes of [await pixels('blue'),clean]){
    const output=target((await documents.buildDispatch(thread,cleanAgain.id,0,{requestId:randomUUID()})).text);
    lastOutput=output;await writeFile(output,bytes);
    const latest=groupMagicSpace((await documents.refresh(thread)).items)[0].latest;
    expect(latest.id).not.toBe(a.id);expect(latest.revision).toBe(0);
    expect((await documents.download(thread,latest.id)).bytes).toEqual(bytes);
  }
  const latest=groupMagicSpace((await documents.list(thread)).items)[0].latest;
  await documents.save(thread,latest.id,{requestId:randomUUID(),revision:0,edits:[{page:1,type:'rect',rect:{x:.1,y:.1,width:.2,height:.2}}]});
  expect(await documents.buildDispatch(thread,original.id,0,{requestId:dispatch.requestId})).toEqual(dispatch);
  await writeFile(lastOutput,clean);
  const count=(await documents.list(thread)).items.length;
  await Promise.all([documents.refresh(thread),documents.refresh(thread)]);
  expect((await documents.list(thread)).items).toHaveLength(count);
  expect(groupMagicSpace((await documents.list(thread)).items)[0].latest).toMatchObject({id:latest.id,revision:1});
  expect((await documents.download(thread,a.id,1)).bytes).toEqual(annotation);
  expect((await documents.download(thread,a.id,0)).bytes).toEqual(clean);expect(await readFile(source)).toEqual(clean);
});

it('orders overlapping requests persistently so late writes and explicit old-path opens cannot replace the newer result',async()=>{
  const doc=await documents.open(thread,source);
  const old=target((await documents.buildDispatch(thread,doc.id,0,{requestId:randomUUID()})).text);
  const newer=target((await documents.buildDispatch(thread,doc.id,0,{requestId:randomUUID()})).text);
  expect(old).not.toBe(newer);
  await writeFile(newer,await pixels('blue'));
  const accepted=groupMagicSpace((await documents.refresh(thread)).items)[0].latest;
  await documents.save(thread,accepted.id,{requestId:randomUUID(),revision:0,edits:[{page:1,type:'highlight',rect:{x:.1,y:.1,width:.3,height:.2}}]});
  await writeFile(old,await pixels('green'));
  // Clock ties cannot order occurrences. Persisted request order must survive restart.
  for(const id of await readdir(join(home,'private'))){
    if(!/^[0-9a-f-]{36}$/.test(id))continue;
    const path=join(home,'private',id,'manifest.json'),record=JSON.parse(await readFile(path,'utf8'));
    record.sourceSeenAt=record.updatedAt='2026-01-01T00:00:00.000Z';await writeFile(path,JSON.stringify(record));
  }
  documents=new UwDocuments({directory:join(home,'private'),python});
  expect((await documents.open(thread,old))).toMatchObject({id:accepted.id,revision:1});
  await Promise.all([documents.refresh(thread),documents.refresh(thread)]);
  for(const path of [source,old,newer,join(home,'private',doc.id,'original.image')]){
    expect(await documents.resolve(thread,path)).toMatchObject({id:accepted.id,revision:1});
    expect(await documents.open(thread,path)).toMatchObject({id:accepted.id,revision:1});
  }
  expect(groupMagicSpace((await documents.list(thread)).items)[0].latest.id).toBe(accepted.id);
  expect(await documents.syncSources()).toEqual(expect.arrayContaining([{threadId:thread,path:old},{threadId:thread,path:newer}]));
});

it('reads a legacy result manifest without resetting its accepted annotation',async()=>{
  const doc=await documents.open(thread,source),folder=join(home,'private','.results',thread,doc.sourceKey!);
  await mkdir(folder,{recursive:true});const output=join(await realpath(folder),'result.png'),bytes=await readFile(source);
  await writeFile(output,bytes);
  const {createHash}=await import('node:crypto');
  await writeFile(join(folder,'manifest.json'),JSON.stringify({version:1,threadId:thread,sourceKey:doc.sourceKey,name:doc.name,kind:'image',targetPath:output,observedHash:createHash('sha256').update(bytes).digest('hex'),documentId:doc.id}));
  await documents.save(thread,doc.id,{requestId:randomUUID(),revision:0,edits:[{page:1,type:'rect',rect:{x:.1,y:.1,width:.2,height:.2}}]});
  expect((await documents.open(thread,output))).toMatchObject({id:doc.id,revision:1});
  expect(groupMagicSpace((await documents.refresh(thread)).items)[0].latest).toMatchObject({id:doc.id,revision:1});
  const fresh=target((await documents.buildDispatch(thread,doc.id,1,{requestId:randomUUID()})).text);
  expect(fresh).not.toBe(output);await expect(access(fresh)).rejects.toMatchObject({code:'ENOENT'});
  await writeFile(fresh,bytes);expect(groupMagicSpace((await documents.refresh(thread)).items)[0].latest).toMatchObject({revision:0});
});

it('does not change current selection when dispatching an older external snapshot',async()=>{
  const old=await documents.open(thread,source);await writeFile(source,await pixels('blue'));
  const current=groupMagicSpace((await documents.refresh(thread)).items)[0].latest;
  await documents.buildDispatch(thread,old.id,0,{requestId:randomUUID(),note:'讨论旧版本'});
  expect(groupMagicSpace((await documents.refresh(thread)).items)[0].latest.id).toBe(current.id);
});

it.each(['request','legacy'])('keeps %s output replaced during real worker inspection unpublished',async(format)=>{
  const doc=await documents.open(thread,source);
  const output=format==='legacy'?(await legacyTarget(doc,await readFile(source))).output:target((await documents.buildDispatch(thread,doc.id,0,{requestId:randomUUID()})).text);
  await writeFile(output,await pixels('blue'));
  const worker=join(home,'changing-worker.py');
  await writeFile(worker,`import json,subprocess,sys\nr=json.load(sys.stdin)\np=subprocess.run([sys.executable,${JSON.stringify(resolve('scripts/uw-document-worker.py'))}],input=json.dumps(r),capture_output=True,text=True)\nif r.get('action')=='inspect':\n    open(${JSON.stringify(output)},'wb').write(b'incomplete')\nsys.stdout.write(p.stdout)\n`);
  documents=new UwDocuments({directory:join(home,'private'),python,worker});
  const items=(await documents.refresh(thread)).items;
  expect(items).toHaveLength(1);expect(items[0].id).toBe(doc.id);
});

it('rejects foreign-thread and symlink result paths without adding a second asset',async()=>{
  const doc=await documents.open(thread,source),output=target((await documents.buildDispatch(thread,doc.id,0,{requestId:randomUUID()})).text);
  await writeFile(output,await pixels('blue'));
  await expect(documents.open('22222222-2222-4222-8222-222222222222',output)).rejects.toMatchObject({status:404});
  await rm(output);await symlink(source,output);
  await expect(documents.open(thread,output)).rejects.toMatchObject({status:404});
  expect((await documents.refresh(thread)).items).toHaveLength(1);
});

it('accepts changed outputs on one request without resurrecting an annotated earlier byte match',async()=>{
  const doc=await documents.open(thread,source),clean=await readFile(source),output=target((await documents.buildDispatch(thread,doc.id,0,{requestId:randomUUID()})).text);
  await writeFile(output,clean);const a=groupMagicSpace((await documents.refresh(thread)).items)[0].latest;
  await documents.save(thread,a.id,{requestId:randomUUID(),revision:0,edits:[{page:1,type:'rect',rect:{x:.1,y:.1,width:.2,height:.2}}]});
  const annotated=(await documents.download(thread,a.id,1)).bytes;
  await writeFile(output,await pixels('blue'));await documents.refresh(thread);
  documents=new UwDocuments({directory:join(home,'private'),python});
  await writeFile(output,clean);const again=groupMagicSpace((await documents.refresh(thread)).items)[0].latest;
  expect(again.id).not.toBe(a.id);expect(again.revision).toBe(0);expect((await documents.download(thread,again.id)).bytes).toEqual(clean);
  expect((await documents.download(thread,a.id,1)).bytes).toEqual(annotated);
});

it('does not let a delayed observer roll back a newer accepted observation after a byte cycle',async()=>{
  const doc=await documents.open(thread,source),a=await readFile(source),b=await pixels('blue');
  const output=target((await documents.buildDispatch(thread,doc.id,0,{requestId:randomUUID()})).text);
  await writeFile(output,a);await documents.refresh(thread);
  const worker=join(home,'delayed-worker.py'),ready=join(home,'ready'),release=join(home,'release');
  await writeFile(worker,`import json,subprocess,sys,os,time\nr=json.load(sys.stdin)\np=subprocess.run([sys.executable,${JSON.stringify(resolve('scripts/uw-document-worker.py'))}],input=json.dumps(r),capture_output=True,text=True)\nif r.get('action')=='inspect':\n    open(${JSON.stringify(ready)},'w').close()\n    while not os.path.exists(${JSON.stringify(release)}): time.sleep(0.01)\nsys.stdout.write(p.stdout)\n`);
  const delayed=new UwDocuments({directory:join(home,'private'),python,worker});
  await writeFile(output,b);const pending=delayed.open(thread,output);
  try{
    const deadline=Date.now()+5000;
    while(!await access(ready).then(()=>true,()=>false)){
      if(Date.now()>deadline)throw Error('Worker did not become ready');
      await new Promise(done=>setTimeout(done,10));
    }
    await writeFile(output,await pixels('green'));await documents.refresh(thread);
    await writeFile(output,a);const accepted=groupMagicSpace((await documents.refresh(thread)).items)[0].latest;
    await writeFile(output,b);await writeFile(release,'');
    expect((await pending).id).toBe(accepted.id);
    expect(groupMagicSpace((await documents.list(thread)).items)[0].latest.id).toBe(accepted.id);
  }finally{await writeFile(release,'');await pending.catch(()=>{});}
});

it('adopts clean legacy A after B while preserving established legacy annotations and history across restart',async()=>{
  const original=await documents.open(thread,source),aBytes=await pixels('blue'),bBytes=await pixels('green');
  const {output,manifest}=await legacyTarget(original,await readFile(source));
  await writeFile(output,aBytes);const a=groupMagicSpace((await documents.refresh(thread)).items)[0].latest;
  await documents.save(thread,a.id,{requestId:randomUUID(),revision:0,edits:[{page:1,type:'rect',rect:{x:.1,y:.1,width:.2,height:.2}}]});
  const annotatedA=(await documents.download(thread,a.id,1)).bytes;
  await writeFile(output,bBytes);const b=groupMagicSpace((await documents.refresh(thread)).items)[0].latest;
  await documents.save(thread,b.id,{requestId:randomUUID(),revision:0,edits:[{page:1,type:'highlight',rect:{x:.2,y:.2,width:.2,height:.2}}]});
  const annotatedB=(await documents.download(thread,b.id,1)).bytes;
  // Simulate the established v1 manifest an older installed backend left on disk.
  await manifest(b.id,bBytes);documents=new UwDocuments({directory:join(home,'private'),python});
  expect(groupMagicSpace((await documents.refresh(thread)).items)[0].latest).toMatchObject({id:b.id,revision:1});
  await writeFile(output,aBytes);const items=(await documents.refresh(thread)).items,current=groupMagicSpace(items)[0].latest;
  expect(current.id).not.toBe(a.id);expect(current.revision).toBe(0);expect((await documents.download(thread,current.id)).bytes).toEqual(aBytes);
  expect(items.map(item=>item.id)).toEqual(expect.arrayContaining([original.id,a.id,b.id,current.id]));
  expect((await documents.download(thread,a.id,1)).bytes).toEqual(annotatedA);expect((await documents.download(thread,b.id,1)).bytes).toEqual(annotatedB);
  documents=new UwDocuments({directory:join(home,'private'),python});
  expect(groupMagicSpace((await documents.refresh(thread)).items)[0].latest.id).toBe(current.id);
  expect((await documents.list(thread)).items).toHaveLength(4);
});
