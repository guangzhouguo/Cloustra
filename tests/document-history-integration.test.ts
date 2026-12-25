import {afterEach,beforeEach,expect,it} from 'vitest';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';import {join,resolve} from 'node:path';import {tmpdir} from 'node:os';import {randomUUID} from 'node:crypto';import sharp from 'sharp';
import {UwDocuments} from '../src/server/uw/documents';import {matchRemoteCall} from '../src/shared/remote/registry';
const thread='11111111-1111-4111-8111-111111111111';let home:string,source:string,documents:UwDocuments;
const ink=(x:number)=>({version:1 as const,objects:[{id:'22222222-2222-4222-8222-222222222222',page:1,type:'ink' as const,color:'#ff0000',strokeWidth:2,points:[{x,y:.2},{x,y:.8}]}]});
beforeEach(async()=>{home=await mkdtemp(join(tmpdir(),'history-api-'));source=join(home,'photo.png');await writeFile(source,await sharp({create:{width:80,height:60,channels:3,background:'white'}}).png().toBuffer());documents=new UwDocuments({directory:join(home,'store'),python:resolve('.local/pdf-editor-venv/bin/python')});});
afterEach(async()=>{await rm(home,{recursive:true,force:true});});
it('explicit save updates the source and one history; rolling eviction keeps editable backgrounds',async()=>{
 let doc=await documents.open(thread,source);const before=await readFile(source);const initial=await documents.history(thread,doc.id);
 expect(initial.versions.map(v=>v.sequence)).toEqual([0]);
 for(let n=1;n<=6;n++){
  const history=await documents.history(thread,doc.id);doc=await documents.save(thread,doc.id,{requestId:randomUUID(),revision:doc.revision,edits:[],ink:ink(n/10),writeSource:true,expectedVersionId:history.currentVersionId});
 }
 expect(await readFile(source)).not.toEqual(before);const history=await documents.history(thread,doc.id);expect(history.versions.map(v=>v.sequence)).toEqual([6,5,4,3,2]);
 await expect(documents.get(thread,doc.id,0)).rejects.toMatchObject({status:410});await expect(documents.download(thread,doc.id,0)).rejects.toMatchObject({status:410});
 expect((await documents.png(thread,doc.id,1,0,true)).bytes.length).toBeGreaterThan(0);expect((await documents.get(thread,doc.id)).ink).toEqual(ink(.6));
 const reopened=await documents.open(thread,source);expect(reopened.id).toBe(doc.id);expect((await documents.refresh(thread)).items).toHaveLength(1);
});
it('restores a retained state as the next version and updates Mac without double annotation',async()=>{
 let doc=await documents.open(thread,source);await documents.history(thread,doc.id);
 for(let n=1;n<=3;n++){const h=await documents.history(thread,doc.id);doc=await documents.save(thread,doc.id,{requestId:randomUUID(),revision:doc.revision,edits:[],ink:ink(n/10),expectedVersionId:h.currentVersionId,writeSource:true});}
 const h=await documents.history(thread,doc.id),target=h.versions.find(v=>v.sequence===1)!,request={requestId:randomUUID(),expectedVersionId:h.currentVersionId,targetVersionId:target.versionId,writeSource:true};
 const restored=await documents.restore(thread,doc.id,request);expect(restored.revision).toBe(4);expect(restored.ink).toEqual(ink(.1));expect(await documents.restore(thread,doc.id,request)).toEqual(restored);
 expect((await documents.history(thread,doc.id)).versions[0]).toMatchObject({sequence:4,cause:'restore',restoredFrom:target.versionId});
 expect(await sharp(await readFile(source)).raw().toBuffer()).toEqual(await sharp((await documents.download(thread,doc.id,4)).bytes).raw().toBuffer());
});
it('legacy save and draft dispatch do not gain external writes, and sending never consumes a version',async()=>{
 let doc=await documents.open(thread,source);const before=await readFile(source);doc=await documents.save(thread,doc.id,{requestId:randomUUID(),revision:0,edits:[],ink:ink(.2)});expect(await readFile(source)).toEqual(before);
 const h=await documents.history(thread,doc.id);await documents.buildDispatch(thread,doc.id,doc.revision,{requestId:randomUUID(),draft:{edits:[],ink:ink(.4),comments:[]}});
 expect(await documents.history(thread,doc.id)).toEqual(h);expect(await readFile(source)).toEqual(before);
});
it('refuses external source changes and copied-space writeback',async()=>{
 const doc=await documents.open(thread,source),h=await documents.history(thread,doc.id),external=await sharp({create:{width:80,height:60,channels:3,background:'blue'}}).png().toBuffer();await writeFile(source,external);
 await expect(documents.save(thread,doc.id,{requestId:randomUUID(),revision:0,edits:[],ink:ink(.2),expectedVersionId:h.currentVersionId,writeSource:true})).rejects.toMatchObject({status:409});expect(await readFile(source)).toEqual(external);expect(await documents.history(thread,doc.id)).toEqual(h);
 const other=randomUUID(),copy=await documents.addFromLibrary(other,thread,doc.id),copyH=await documents.history(other,copy.id);
 await expect(documents.save(other,copy.id,{requestId:randomUUID(),revision:copy.revision,edits:[],ink:ink(.5),expectedVersionId:copyH.currentVersionId,writeSource:true})).rejects.toMatchObject({status:415});
 await expect(documents.history(other,doc.id)).rejects.toMatchObject({status:404});
});
it('recognizes history, restore and revisions beyond 100 in shared HTTP/direct contracts',()=>{
 const base=`/api/uw/codex/sessions/${thread}/documents/${randomUUID()}`;
 expect(matchRemoteCall('GET',base+'/history')).not.toBeNull();expect(matchRemoteCall('GET',base+'/history/'+randomUUID())).not.toBeNull();
 expect(matchRemoteCall('POST',base+'/history/restore',{requestId:randomUUID(),expectedVersionId:randomUUID(),targetVersionId:randomUUID(),writeSource:true})).not.toBeNull();
 expect(matchRemoteCall('GET',base+'?revision=101')).not.toBeNull();expect(matchRemoteCall('POST',base+'/save',{requestId:randomUUID(),revision:101,edits:[],ink:ink(.3),writeSource:true,expectedVersionId:randomUUID()})).not.toBeNull();
});
it('keeps text edits in the shared history without granting native source overwrite',async()=>{
 const path=join(home,'notes.txt');await writeFile(path,'before');let doc=await documents.open(thread,path);await documents.history(thread,doc.id);
 for(let n=1;n<=6;n++)doc=await documents.saveText(thread,doc.id,{requestId:randomUUID(),revision:doc.revision,text:'saved '+n});
 expect((await documents.history(thread,doc.id)).versions.map(v=>v.sequence)).toEqual([6,5,4,3,2]);expect((await documents.textContent(thread,doc.id)).text).toBe('saved 6');expect(await readFile(path,'utf8')).toBe('before');
 await expect(documents.textContent(thread,doc.id,0)).rejects.toMatchObject({status:410});
});
it('keeps rolling beyond 100 saves instead of reaching the old revision limit',async()=>{
 const path=join(home,'many.txt');await writeFile(path,'original');let doc=await documents.open(thread,path);await documents.history(thread,doc.id);
 for(let n=1;n<=102;n++)doc=await documents.saveText(thread,doc.id,{requestId:randomUUID(),revision:doc.revision,text:'state '+n});
 expect(doc.revision).toBe(102);expect((await documents.history(thread,doc.id)).versions.map(v=>v.sequence)).toEqual([102,101,100,99,98]);
 expect((await documents.textContent(thread,doc.id)).text).toBe('state 102');
},30000);
it('bounds the working revision metadata after rollover and keeps external refresh in the same timeline',async()=>{
 let doc=await documents.open(thread,source);await documents.history(thread,doc.id);
 for(let n=1;n<=12;n++){const h=await documents.history(thread,doc.id);doc=await documents.save(thread,doc.id,{requestId:randomUUID(),revision:doc.revision,edits:[],ink:ink((n+1)/15),expectedVersionId:h.currentVersionId,writeSource:true});}
 const manifest=JSON.parse(await readFile(join(home,'store',doc.id,'manifest.json'),'utf8'));expect(Object.keys(manifest.revisions).length).toBeLessThanOrEqual(10);
 const external=await sharp({create:{width:80,height:60,channels:3,background:'blue'}}).png().toBuffer();await writeFile(source,external);
 const refreshed=await documents.refresh(thread),latest=refreshed.items.find(d=>d.id===d.latestSourceId)!;expect(latest.id).not.toBe(doc.id);
 const h=await documents.history(thread,latest.id);expect(h.versions[0].cause).toBe('external');expect(h.versions).toHaveLength(5);
 await documents.save(thread,latest.id,{requestId:randomUUID(),revision:latest.revision,edits:[],ink:ink(.5),writeSource:true,expectedVersionId:h.currentVersionId});
},20000);
