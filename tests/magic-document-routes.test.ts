import { fixturePython } from './helpers/python.js';
import { afterEach,expect,it } from 'vitest';
import express from 'express';
import { createServer,request as httpRequest,type Server } from 'node:http';
import { mkdtemp,readFile,writeFile,rm } from 'node:fs/promises';
import { join,resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { uwDocumentRoutes } from '../src/server/uw/document-routes';
import { UwDocuments } from '../src/server/uw/documents';
const thread='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222';
const cleanup:Array<()=>Promise<void>>=[];
afterEach(async()=>{for(const remove of cleanup.splice(0))await remove();});
async function fixture(){
  const directory=await mkdtemp(join(tmpdir(),'magic-http-'));cleanup.push(()=>rm(directory,{recursive:true,force:true}));
  const source=join(directory,'source.png');
  await writeFile(source,await sharp({create:{width:100,height:100,channels:3,background:'white'}}).png().toBuffer());
  const documents=new UwDocuments({directory:join(directory,'documents'),python:resolve('.local/pdf-editor-venv/bin/python')});
  const app=express();app.use(express.json());app.use('/api/uw',uwDocumentRoutes({documents,resolveSource:async(_id,url)=>{
    if(url!=='/api/verified-source')throw Object.assign(Error('unknown'),{status:404});
    return {bytes:await readFile(source),name:'source.png',sourcePath:source};
  }}));app.use((error:Error&{status?:number},_req:express.Request,res:express.Response,_next:express.NextFunction)=>res.status(error.status??400).json({error:error.message}));
  const server:Server=createServer(app);await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));
  cleanup.unshift(async()=>{server.closeAllConnections();await new Promise<void>(done=>server.close(()=>done()));});
  const address=server.address();if(!address||typeof address==='string')throw Error('No port');
  const origin=`http://127.0.0.1:${address.port}`,base=`/api/uw/codex/sessions/${thread}/documents`;
  const request=(path:string,method='GET',body?:object|Buffer,headers:Record<string,string>={})=>new Promise<{status:number;headers:Record<string,unknown>;bytes:Buffer;json:()=>any}>((accept,reject)=>{
    const data=body===undefined?undefined:Buffer.isBuffer(body)?body:Buffer.from(JSON.stringify(body));
    const req=httpRequest(origin+path,{method,headers:{...(data?{'Content-Type':Buffer.isBuffer(body)?'application/octet-stream':'application/json','Content-Length':String(data.length)}:{}),...headers}},res=>{const parts:Buffer[]=[];res.on('data',part=>parts.push(part));res.on('end',()=>{const bytes=Buffer.concat(parts);accept({status:res.statusCode!,headers:res.headers,bytes,json:()=>JSON.parse(bytes.toString('utf8'))});});});req.on('error',reject);req.end(data);
  });
  return {directory,source,documents,base,request};
}
it('opens a verified session asset as a tracked source and refreshes its changed bytes over HTTP',async()=>{
  const {source,base,request}=await fixture();
  const opened=await request(base+'/open','POST',{url:'/api/verified-source'});expect(opened.status).toBe(200);const doc=opened.json();
  const blue=await sharp({create:{width:100,height:100,channels:3,background:'blue'}}).png().toBuffer();await writeFile(source,blue);
  const refreshed=await request(base+'/refresh','POST',{});expect(refreshed.status).toBe(200);
  const items=refreshed.json().items;expect(items).toHaveLength(2);expect(items.find((item:any)=>item.id===doc.id).latestSourceId).not.toBe(doc.id);
  const current=items.find((item:any)=>item.id!==doc.id);expect((await request(current.downloadUrl)).bytes).toEqual(blue);
});
it('removes a source card reversibly without deleting source bytes, annotations, revisions or result history',async()=>{
  const {source,documents,base,request}=await fixture();
  const first=(await request(base+'/open','POST',{path:source})).json(),original=await readFile(source);
  const foreign=await documents.open(other,source);
  const mark=randomUUID(),comment=randomUUID();
  const saved=await documents.save(thread,first.id,{requestId:randomUUID(),revision:0,edits:[{id:mark,page:1,type:'highlight',rect:{x:.1,y:.1,width:.2,height:.2}}],comments:[{id:comment,text:'Keep annotation',markIds:[mark]}]});
  const version=(await request(saved.downloadUrl)).bytes;
  const dispatch=await documents.buildDispatch(thread,first.id,1,{requestId:randomUUID()}),output=/^结果路径：(.+)$/m.exec(dispatch.text)![1];
  await writeFile(output,await sharp({create:{width:100,height:100,channels:3,background:'blue'}}).png().toBuffer());
  await documents.refresh(thread);expect((await documents.list(thread)).items).toHaveLength(2);
  const removed=await request(`${base}/${first.id}/membership`,'POST',{member:false});expect(removed.status).toBe(200);expect(removed.json()).toEqual({items:[]});
  const watching=await documents.syncSources();
  expect(watching).not.toContainEqual({threadId:thread,path:first.sourcePath});
  expect(watching).not.toContainEqual({threadId:thread,path:output});
  expect(watching).toContainEqual({threadId:other,path:foreign.sourcePath});
  expect((await documents.list(other)).items.map(item=>item.id)).toEqual([foreign.id]);
  expect((await request(`${base}/${first.id}/membership`,'POST',{member:false})).json()).toEqual({items:[]});
  expect((await request(base)).json()).toEqual({items:[]});
  expect((await request(base+'/resolve','POST',{path:source})).json()).toMatchObject({document:null,retainedDocument:{threadId:thread}});
  expect((await request(base+'/resolve','POST',{path:output})).json()).toMatchObject({document:null,retainedDocument:{threadId:thread}});
  await writeFile(output,await sharp({create:{width:100,height:100,channels:3,background:'green'}}).png().toBuffer());
  expect((await request(base+'/refresh','POST',{})).json()).toEqual({items:[]});
  await expect(documents.save(thread,first.id,{requestId:randomUUID(),revision:1,edits:[],comments:[{id:comment,text:'Saved after removal',markIds:[mark]}]})).rejects.toMatchObject({status:403});
  expect((await request(base)).json()).toEqual({items:[]});
  expect(await readFile(source)).toEqual(original);expect((await request(saved.downloadUrl)).bytes).toEqual(version);
  expect((await request(`${base}/${first.id}?revision=1`)).json()).toMatchObject({revision:1,comments:[{id:comment}],marks:[{id:mark}]});
  const restored=await request(`${base}/${first.id}/membership`,'POST',{member:true});expect(restored.status).toBe(200);expect(restored.json().items).toHaveLength(2);
  expect((await request(base+'/refresh','POST',{})).json().items).toHaveLength(3);
  await request(`${base}/${first.id}/membership`,'POST',{member:false});
  expect((await request(base+'/open','POST',{path:source})).status).toBe(200);
  expect((await request(base)).json().items).toHaveLength(3);
});
it('persists removed upload membership across service instances and restores it on an explicit upload',async()=>{
  const {directory,source,documents,base,request}=await fixture(),bytes=await readFile(source);
  const uploaded=(await request(base+'/upload','POST',bytes,{'X-File-Name':'upload.png'})).json();
  expect((await request(`${base}/${uploaded.id}/membership`,'POST',{member:false})).status).toBe(200);
  const reopened=new UwDocuments({directory:join(directory,'documents'),python:resolve('.local/pdf-editor-venv/bin/python')});
  expect(await reopened.list(thread)).toEqual({items:[]});expect(await reopened.resolveBytes(thread,bytes,'upload.png')).toBeNull();
  expect((await reopened.download(thread,uploaded.id,0)).bytes).toEqual(bytes);
  const sources=await documents.syncSources();expect(sources).toContainEqual({threadId:thread,path:join(directory,'documents','.membership',thread,`${uploaded.sourceKey}.json`)});
  const restored=await request(base+'/upload','POST',bytes,{'X-File-Name':'upload.png'});expect(restored.status).toBe(200);expect(restored.json().id).toBe(uploaded.id);
  expect((await reopened.list(thread)).items).toHaveLength(1);
});
it('scopes membership changes to the document session and validates the operation strictly',async()=>{
  const {source,base,request}=await fixture(),doc=(await request(base+'/open','POST',{path:source})).json();
  expect((await request(`${base.replace(thread,other)}/${doc.id}/membership`,'POST',{member:false})).status).toBe(404);
  for(const body of [{},{member:'false'},{member:false,delete:true}])expect((await request(`${base}/${doc.id}/membership`,'POST',body)).status).toBe(400);
  expect((await request(`${base}/${doc.id}/membership?delete=1`,'POST',{member:false})).status).toBe(400);
  expect((await request(base)).json().items).toHaveLength(1);
});
it('preserves editing and scoped original/native/PDF downloads for existing page-backed Word uploads',async()=>{
  const {directory,base,request,documents}=await fixture(),path=join(directory,'native.docx');
  const runtime=fixturePython;
  execFileSync(runtime,['-c',`from docx import Document\nimport sys\nd=Document();d.add_paragraph('Before');d.save(sys.argv[1])`,path]);const original=await readFile(path);
  // Existing converted files retain their editor when explicitly added again.
  const existing=await documents.openBytes(thread,original,'文档.docx');
  const uploaded=await request(base+'/upload','POST',original,{'X-File-Name':encodeURIComponent('文档.docx'),'Content-Type':'application/vnd.openxmlformats-officedocument.wordprocessingml.document'});
  expect(uploaded.status).toBe(200);const doc=uploaded.json();
  expect(doc.id).toBe(existing.id);expect(doc.originalKind).toBe('docx');
  const content=await request(base+`/${doc.id}/content?revision=0`);expect(content.status).toBe(200);
  const block=content.json().sections[0].blocks[0];
  const changed=await request(base+`/${doc.id}/content`,'POST',{requestId:randomUUID(),revision:0,changes:[{id:block.id,text:'After'}]});expect(changed.status).toBe(200);
  const saved=changed.json();expect(saved.revision).toBe(1);
  expect((await request(saved.originalDownloadUrl)).bytes).toEqual(original);
  const native=await request(saved.nativeDownloadUrl);expect(native.status).toBe(200);expect(native.headers['content-type']).toContain('wordprocessingml.document');expect(native.bytes).not.toEqual(original);
  const nativePath=`${base}/${doc.id}/native?requestId=${randomUUID()}&revision=1`;
  const binarySave=await request(nativePath,'POST',native.bytes,{'Content-Type':'application/octet-stream'});
  expect(binarySave.status).toBe(200);expect(binarySave.json().revision).toBe(2);
  expect((await request(nativePath,'POST',native.bytes,{'Content-Type':'application/octet-stream'})).json().revision).toBe(2);
  expect((await request(nativePath,'POST',original,{'Content-Type':'application/octet-stream'})).status).toBe(409);

  const libraryCopy=await documents.addFromLibrary(other,thread,doc.id);expect((await documents.downloadNative(other,libraryCopy.id)).bytes).toEqual(native.bytes);
  expect((await request(saved.downloadUrl)).bytes.subarray(0,5).toString()).toBe('%PDF-');
  expect((await request(saved.nativeDownloadUrl.replace(thread,other))).status).toBe(404);
},30000);

it('lists saved library records and adds by scoped ID, rejecting paths and malformed requests',async()=>{
 const {documents,base,request}=await fixture();
 const doc=await documents.openBytes(other,Buffer.from('library file'),'library.txt');
 const listed=await request(base+'/library?q=library');expect(listed.status).toBe(200);expect(listed.json().items).toHaveLength(1);
 const id=listed.json().items[0].id,added=await request(base+'/library/add','POST',{id});
 expect(added.status).toBe(200);expect(added.json().threadId).toBe(thread);expect((await request(added.json().downloadUrl)).bytes.toString()).toBe('library file');
 for(const body of [{path:'/tmp/not-allowed.txt'},{id,path:'/tmp/not-allowed.txt'},{id:23}])expect((await request(base+'/library/add','POST',body)).status).toBe(400);
 expect((await request(base+'/library?offset=-1')).status).toBe(400);
 expect((await request(base+'/library/add','POST',{id:`saved:${thread}:${doc.id}`})).status).toBe(404);
});

it('admits new Notability uploads as native files without creating editable PDFs',async()=>{
 const {base,request}=await fixture(),bytes=await readFile('tests/fixtures/notability/scribbles.ntb');
 const uploaded=await request(base+'/upload','POST',bytes,{'X-File-Name':encodeURIComponent('手机笔记.ntb')});expect(uploaded.status).toBe(200);const doc=uploaded.json();
 expect(doc).toMatchObject({kind:'file',pageCount:0});expect(doc.notabilityFormat).toBeUndefined();
 expect((await request(doc.downloadUrl)).bytes).toEqual(bytes);
 expect((await request(`${base}/${doc.id}/pages/1?revision=0`)).status).toBe(415);
 expect((await request(`${base}/${doc.id}/save`,'POST',{requestId:randomUUID(),revision:0,edits:[{page:1,type:'highlight',rect:{x:.1,y:.1,width:.2,height:.1}}]})).status).toBe(415);
});

it('keeps original downloads separate from editable PDFs for existing Notability records',async()=>{
 const {base,request,documents}=await fixture(),bytes=await readFile('tests/fixtures/notability/scribbles.ntb');
 const existing=await documents.openBytes(thread,bytes,'手机笔记.ntb');
 const fetched=await request(`${base}/${existing.id}`);expect(fetched.status).toBe(200);const doc=fetched.json();expect(doc.notabilityFormat).toBe('ntb');
 expect((await request(doc.originalDownloadUrl)).bytes).toEqual(bytes);
 expect((await request(doc.downloadUrl)).headers['content-type']).toContain('application/pdf');
 const saved=await request(`${base}/${doc.id}/save`,'POST',{requestId:randomUUID(),revision:0,edits:[{page:1,type:'highlight',rect:{x:.1,y:.1,width:.2,height:.1}}]});expect(saved.status).toBe(200);expect(saved.json().revision).toBe(1);
 expect((await request(saved.json().originalDownloadUrl)).bytes).toEqual(bytes);
 expect((await request(doc.originalDownloadUrl.replace(thread,other))).status).toBe(404);
},15000);

it('serves an identical clean PDF result over HTTP for both preview and download after annotated and text-only dispatches',async()=>{
  const {directory,documents,base,request}=await fixture(),pdf=join(directory,'clean.pdf');
  execFileSync(resolve('.local/pdf-editor-venv/bin/python'),['-c',"import pymupdf,sys\nd=pymupdf.open();p=d.new_page();p.insert_text((72,72),'Clean result A');d.save(sys.argv[1])",pdf]);
  const clean=await readFile(pdf),original=(await request(base+'/open','POST',{path:pdf})).json();
  const output=async(id:string,revision:number,note?:string)=>/^结果路径：(.+)$/m.exec((await documents.buildDispatch(thread,id,revision,{requestId:randomUUID(),note})).text)![1];
  const first=await output(original.id,0);await writeFile(first,clean);
  const items=(await request(base+'/refresh','POST',{})).json().items;
  const a=items.find((item:any)=>item.id===items[0].latestSourceId);
  const cleanPreview=await request(`${base}/${a.id}/pages/1/image?revision=0`);expect(cleanPreview.status).toBe(200);
  await documents.save(thread,a.id,{requestId:randomUUID(),revision:0,edits:[{page:1,type:'rect',rect:{x:.1,y:.1,width:.3,height:.2},color:'#ff0000'}]});
  const annotated=await request(`${base}/${a.id}/download?revision=1`),annotatedPreview=await request(`${base}/${a.id}/pages/1/image?revision=1`);
  expect(annotated.bytes).not.toEqual(clean);expect(annotatedPreview.bytes).not.toEqual(cleanPreview.bytes);
  const next=await output(a.id,1,'仅解释一下');
  const untouched=(await request(base+'/refresh','POST',{})).json().items;expect(untouched.find((item:any)=>item.id===untouched[0].latestSourceId)).toMatchObject({id:a.id,revision:1});
  await writeFile(next,clean);
  const refreshed=(await request(base+'/refresh','POST',{})).json().items,current=refreshed.find((item:any)=>item.id===refreshed[0].latestSourceId);
  expect(current.id).not.toBe(a.id);expect(current.revision).toBe(0);
  expect((await request(current.downloadUrl)).bytes).toEqual(clean);
  const page=await request(`${base}/${current.id}/pages/1?revision=0`);expect(page.status).toBe(200);
  expect((await request(page.json().imageUrl)).bytes).toEqual(cleanPreview.bytes);
  expect((await request(`${base}/${a.id}/download?revision=1`)).bytes).toEqual(annotated.bytes);expect(await readFile(pdf)).toEqual(clean);
});
