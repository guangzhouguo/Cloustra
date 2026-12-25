import { fixturePython } from './helpers/python.js';
import { afterEach,expect,it } from 'vitest';
import express from 'express';
import { createServer,type Server } from 'node:http';
import { mkdtemp,readFile,writeFile,rm,readdir,realpath,symlink,mkdir,rename } from 'node:fs/promises';
import { join,resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import {randomUUID} from 'node:crypto';
import sharp from 'sharp';
import { uwDocumentRoutes } from '../src/server/uw/document-routes';
import {SessionFileStore} from '../src/server/uw/session-files';
import { UwDocuments } from '../src/server/uw/documents';
import {BrowserNetworkPolicy} from '../src/server/browser/network';

const thread='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222';
const cleanup:Array<()=>Promise<void>>=[];
afterEach(async()=>{for(const remove of cleanup.splice(0))await remove();});
async function fixture(remoteNetwork?:BrowserNetworkPolicy,assertThread?:(id:string)=>Promise<void>,soffice?:string,managed=false){
  const directory=await mkdtemp(join(tmpdir(),'butler-preview-http-'));cleanup.push(()=>rm(directory,{recursive:true,force:true}));
  const source=join(directory,'source.png'),store=join(directory,'documents');
  await writeFile(source,await sharp({create:{width:100,height:100,channels:3,background:'white'}}).png().toBuffer());
  const sessionFiles=managed?new SessionFileStore({dataDir:directory,assertThread:()=>{},readContext:async id=>({sessionId:id,cwd:directory,projectRoots:[directory]})}):undefined;
  if(sessionFiles)cleanup.unshift(async()=>{sessionFiles.close();});
  const documents=new UwDocuments({directory:store,sessionFiles,python:resolve('.local/pdf-editor-venv/bin/python'),resolveCwd:async()=>directory,assertThread,soffice});
  const app=express();app.use(express.json());app.use('/api/uw',uwDocumentRoutes({documents,remoteNetwork,resolveSource:async(id,url)=>{
    if(id!==thread||!['/api/verified-source','/api/verified-bytes'].includes(url))throw Object.assign(Error('unknown'),{status:404});
    return {bytes:await readFile(source),name:'source.png',...(url==='/api/verified-source'?{sourcePath:source}:{})};
  }}));app.use((error:Error&{status?:number},_req:express.Request,res:express.Response,_next:express.NextFunction)=>res.status(error.status??400).json({error:error.message}));
  const server:Server=createServer(app);await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));
  cleanup.unshift(async()=>{server.closeAllConnections();await new Promise<void>(done=>server.close(()=>done()));});
  const address=server.address();if(!address||typeof address==='string')throw Error('No port');
  const origin=`http://127.0.0.1:${address.port}`,base=`/api/uw/codex/sessions/${thread}/documents`;
  const request=(path:string,body?:object)=>fetch(origin+path,{method:body?'POST':'GET',headers:body?{'Content-Type':'application/json'}:{},body:body?JSON.stringify(body):undefined});
  return {directory,source,store,documents,base,request};
}

it('checks current session access before opening a saved file from an older file list',async()=>{
  let allowed=true;
  const f=await fixture(undefined,async()=>{if(!allowed)throw Object.assign(Error('archived'),{status:403});});
  const doc=await f.documents.openBytes(thread,Buffer.from('report'),'report.txt');
  const path=f.base+'/'+doc.id;
  expect((await f.request(path)).status).toBe(200);
  allowed=false;
  expect((await f.request(path)).status).toBe(403);
  expect((await f.request(path+'?revision=0')).status).toBe(403);
});

it('reads the latest Markdown bytes at the same path after an atomic save and keeps the first preview immutable',async()=>{
  const f=await fixture(), path=join(f.directory,'equations.md');
  const source={path};
  const open=async()=>{
    const response=await f.request(f.base+'/preview',source);
    expect(response.status).toBe(200);
    return response.json();
  };
  await writeFile(path,'# Revision A');
  const first=await open();
  await writeFile(path+'.tmp','# Revision B');
  await rename(path+'.tmp',path);
  const second=await open();
  expect(await (await f.request(second.downloadUrl)).text()).toBe('# Revision B');
  expect((await (await f.request(f.base+'/previews/'+second.id+'/text?revision=0')).json()).text).toBe('# Revision B');
  expect(await (await f.request(first.downloadUrl)).text()).toBe('# Revision A');
  expect(await f.documents.list(thread)).toEqual({items:[]});
});

it('resolves a project file to its linked M entry and keeps the original revision readable',async()=>{
  const f=await fixture(undefined,undefined,undefined,true);
  const path=join(f.directory,'equations.md');
  await writeFile(path,'former');
  const saved=await f.documents.open(thread,path);
  expect(saved.sourcePath).toBe(await realpath(path));
  await writeFile(path,'latest');
  const current=await (await f.request(f.base+'/'+saved.id)).json();
  expect(await (await f.request(current.downloadUrl)).text()).toBe('latest');
  for(const member of [true,false]){
    if(!member)await f.documents.setMembership(thread,saved.id,false);
    const result=await (await f.request(f.base+'/resolve',{path:'./equations.md'})).json();
    expect(result[member?'document':'retainedDocument'].id).toBe(saved.id);
    expect(result[member?'document':'retainedDocument']).not.toHaveProperty('separateSource');
  }
  const preview=await (await f.request(f.base+'/preview',{path})).json();
  expect(await (await f.request(preview.downloadUrl)).text()).toBe('latest');
  expect(await (await f.request(saved.downloadUrl)).text()).toBe('former');
});

it('previews a local image and verified session assets without adding any Magic Space document',async()=>{
  const f=await fixture();
  for(const source of [{path:'./source.png'},{url:'/api/verified-source'},{url:'/api/verified-bytes'}]){
    const response=await f.request(f.base+'/preview',source);expect(response.status).toBe(200);
    const doc=await response.json(),preview=`${f.base}/previews/${doc.id}`;
    expect(doc).toMatchObject({threadId:thread,kind:'image',pageCount:1,revision:0});
    expect(doc.downloadUrl).toBe(preview+'/download?revision=0');
    const page=await (await f.request(preview+'/pages/1?revision=0')).json();
    expect(page.imageUrl).toBe(preview+'/pages/1/image?revision=0');
    const image=await f.request(page.imageUrl);expect(image.status).toBe(200);expect(image.headers.get('content-type')).toContain('image/png');
    expect(await (await f.request(f.base)).json()).toEqual({items:[]});
    expect(await f.documents.list(thread)).toEqual({items:[]});
  }
  const added=await f.request(f.base+'/open',{path:f.source});expect(added.status).toBe(200);
  expect((await f.documents.list(thread)).items).toHaveLength(1);
});

it('resolves a retained file after its source disappears without enrolling it or exposing another session',async()=>{
  let revoked=false;
  const f=await fixture(undefined,async()=>{if(revoked)throw Object.assign(Error('Revoked'),{status:403});});
  const path=join(f.directory,'source.py');await writeFile(path,'print("retained")');
  const saved=await f.documents.open(thread,path);await f.documents.setMembership(thread,saved.id,false);await rm(path);
  const response=await f.request(f.base+'/resolve',{path});expect(response.status).toBe(200);
  const resolved=await response.json();expect(resolved).toMatchObject({document:null,retainedDocument:{id:saved.id,threadId:thread}});
  const preview=await f.request(f.base+'/preview',{url:resolved.retainedDocument.downloadUrl});expect(preview.status).toBe(200);
  expect(await (await f.request((await preview.json()).downloadUrl)).text()).toBe('print("retained")');
  expect(await f.documents.list(thread)).toEqual({items:[]});
  expect(await (await f.request(f.base.replace(thread,other)+'/resolve',{path})).json()).toEqual({document:null});
  expect((await f.request(f.base.replace(thread,other)+'/preview',{url:saved.downloadUrl})).status).toBe(404);
  revoked=true;expect((await f.request(f.base+'/resolve',{path})).status).toBe(403);
});

it('serves a bounded thumbnail for an indexed image without changing collection membership',async()=>{
  const f=await fixture();await writeFile(f.source,await sharp({create:{width:2400,height:1600,channels:3,background:'blue'}}).png().toBuffer());
  const doc=await f.documents.open(thread,f.source);await f.documents.setMembership(thread,doc.id,false);
  const response=await f.request(`${f.base}/${doc.id}/pages/1/image?revision=0&quality=thumbnail`);expect(response.status).toBe(200);
  const image=await sharp(Buffer.from(await response.arrayBuffer())).metadata();expect(image.width).toBe(400);expect(image.height).toBe(267);
  expect((await f.documents.list(thread)).items).toEqual([]);
});

it.each([[800,600],[2400,1600]])('keeps the %i by %i image preview smaller than its source and preserves original resolution',async(width,height)=>{
 const f=await fixture();await writeFile(f.source,await sharp({create:{width,height,channels:3,background:'blue'}}).png().toBuffer());
 const doc=await f.documents.open(thread,f.source),path=`${f.base}/${doc.id}/background/pages/1/image?revision=0`;
 const preview=await f.request(path);expect(preview.status).toBe(200);
 const dimensions=await sharp(Buffer.from(await preview.arrayBuffer())).metadata();
 expect(dimensions.width).toBeLessThanOrEqual(Math.min(width,1200));expect(dimensions.height).toBeLessThanOrEqual(Math.min(height,1200));
 const original=await f.request(path+'&quality=original');expect(original.status).toBe(200);
 expect(await sharp(Buffer.from(await original.arrayBuffer())).metadata()).toMatchObject({width,height});
});

it('adds the exact remote preview snapshot to M without downloading the URL again',async()=>{
  let hits=0,bytes=Buffer.from('first download\n');
  const remote=createServer((_req,res)=>{hits++;res.writeHead(200,{'Content-Type':'text/plain','Content-Disposition':'attachment; filename="remote.txt"'});res.end(bytes);});
  await new Promise<void>(done=>remote.listen(0,'127.0.0.1',done));
  cleanup.push(async()=>{remote.closeAllConnections();await new Promise<void>(done=>remote.close(()=>done()));});
  const origin=`http://127.0.0.1:${(remote.address() as {port:number}).port}`;
  const f=await fixture(new BrowserNetworkPolicy([origin])),source={url:origin+'/download'};
  expect(await (await f.request(f.base+'/resolve',source)).json()).toEqual({document:null});expect(hits).toBe(0);
  const response=await f.request(f.base+'/preview',source);expect(response.status).toBe(200);
  const doc=await response.json(),cached={url:`${f.base}/previews/${doc.id}/original/download`};
  expect(doc).toMatchObject({name:'remote.txt',kind:'file'});expect(hits).toBe(1);
  expect(await f.documents.list(thread)).toEqual({items:[]});
  bytes=Buffer.from('changed remotely');
  const added=await f.request(f.base+'/open',cached);expect(added.status).toBe(200);
  const item=await added.json();expect((await f.documents.list(thread)).items.map(value=>value.id)).toEqual([item.id]);
  expect(await (await f.request(item.downloadUrl)).text()).toBe('first download\n');expect(hits).toBe(1);
  expect((await f.request(f.base.replace(thread,other)+'/open',cached)).status).toBe(404);
  expect((await f.request(f.base+'/open',source)).status).toBe(409);expect(hits).toBe(1);
});

it('checks session access before fetching a remote file',async()=>{
  let hits=0;
  const remote=createServer((_req,res)=>{hits++;res.end('must not fetch');});
  await new Promise<void>(done=>remote.listen(0,'127.0.0.1',done));
  cleanup.push(async()=>{remote.closeAllConnections();await new Promise<void>(done=>remote.close(()=>done()));});
  const origin=`http://127.0.0.1:${(remote.address() as {port:number}).port}`;
  const f=await fixture(new BrowserNetworkPolicy([origin]),async()=>{throw Object.assign(Error('Unknown session'),{status:404});});
  for(const suffix of ['/resolve','/preview'])expect((await f.request(f.base+suffix,{url:origin+'/file.txt'})).status).toBe(404);
  expect(hits).toBe(0);
});

it('streams a real numbered PDF page from an extensionless remote file',async()=>{
  let bytes:Buffer;
  const remote=createServer((_request,response)=>{
    response.writeHead(200,{'Content-Type':'application/pdf'});
    response.end(bytes);
  });
  await new Promise<void>(done=>remote.listen(0,'127.0.0.1',done));
  cleanup.unshift(async()=>{remote.closeAllConnections();await new Promise<void>(done=>remote.close(()=>done()));});
  const origin=`http://127.0.0.1:${(remote.address() as {port:number}).port}`;
  const f=await fixture(new BrowserNetworkPolicy([origin])),path=join(f.directory,'remote.pdf');
  execFileSync(resolve('.local/pdf-editor-venv/bin/python'),['-c','import fitz,sys\nd=fitz.open()\nfor i in range(20):\n p=d.new_page(); p.insert_text((72,72), f"PDF reference page {i+1}")\nd.save(sys.argv[1])',path]);
  bytes=await readFile(path);
  const response=await f.request(f.base+'/preview',{url:origin+'/pdf/2401.01234'});
  expect(response.status).toBe(200);
  const doc=await response.json(),preview=f.base+'/previews/'+doc.id;
  expect(doc).toMatchObject({name:'2401.01234.pdf',kind:'pdf',pageCount:20});
  const page=await (await f.request(preview+'/pages/19?revision=0')).json();
  expect(page.blocks.map((block:{text:string})=>block.text).join(' ')).toContain('PDF reference page 19');
  expect((await f.request(preview+'/pages/19/image?revision=0')).headers.get('content-type')).toContain('image/png');
  expect(await f.documents.list(thread)).toEqual({items:[]});
});

it.each(['数据.csv','archive.zip','source.py','README','custom.future-format','report.docx','slides.pptx','data.xlsx','drawing.note','drawing.ntb'])('previews and explicitly adds %s to M without changing the original bytes',async name=>{
  const f=await fixture(),path=join(f.directory,name),bytes=Buffer.from('原文件内容\n\u0000\u0001');
  await writeFile(path,bytes);
  const response=await f.request(f.base+'/preview',{path});expect(response.status).toBe(200);
  const preview=await response.json();expect(preview).toMatchObject({name,kind:'file',pageCount:0});
  expect(Buffer.from(await (await f.request(`${f.base}/previews/${preview.id}/original/download`)).arrayBuffer())).toEqual(bytes);
  expect(await f.documents.list(thread)).toEqual({items:[]});
  const added=await f.request(f.base+'/open',{path});expect(added.status).toBe(200);
  const document=await added.json();expect(document).toMatchObject({name,kind:'file'});
  expect((await f.documents.list(thread)).items.map(item=>item.id)).toEqual([document.id]);
  const resolved=await (await f.request(f.base+'/resolve',{path})).json();expect(resolved.document.id).toBe(document.id);
  expect(Buffer.from(await (await f.request(document.downloadUrl)).arrayBuffer())).toEqual(bytes);
});

it('provides all PDF pages while keeping preview routes read only and scoped to their session',async()=>{
  const f=await fixture(),path=join(f.directory,'four-pages.pdf');
  execFileSync(fixturePython,['-c','from reportlab.pdfgen import canvas\nimport sys\nc=canvas.Canvas(sys.argv[1])\nfor i in range(4):\n c.drawString(50,700,str(i+1)); c.showPage()\nc.save()',path]);
  const response=await f.request(f.base+'/preview',{path});expect(response.status).toBe(200);const doc=await response.json(),preview=`${f.base}/previews/${doc.id}`;
  expect(doc.pageCount).toBe(4);expect((await (await f.request(preview+'/page-sizes?revision=0')).json()).pages).toHaveLength(4);
  expect((await f.request(preview+'/pages/4/image?revision=0')).status).toBe(200);
  expect((await f.request(preview.replace(thread,other))).status).toBe(404);
  expect((await f.request(preview+'/pages/1/image?revision=1')).status).toBe(400);
  expect((await f.request(`${f.base}/${doc.id}`)).status).toBe(404);
  const simultaneous=await Promise.all([f.request(preview+'/pages/1/image'),f.request(preview+'/pages/2/image'),f.request(f.base+'/preview',{path})]);
  expect(simultaneous.map(result=>result.status)).toEqual([200,200,200]);
  for(const suffix of ['/save','/send','/content','/refresh'])expect((await f.request(preview+suffix,{})).status).toBe(404);
  expect((await f.request(preview+'/content')).status).toBe(404);
  const original=await f.request(preview+'/original/download');expect(Buffer.from(await original.arrayBuffer())).toEqual(await readFile(path));
  expect(original.headers.get('cache-control')).toBe('no-store');
  expect(await f.documents.list(thread)).toEqual({items:[]});
});

it.each(['docx','pptx','xlsx'] as const)('keeps native %s outside Magic Space and preserves older annotated page documents',async kind=>{
  const f=await fixture(),path=join(f.directory,`native.${kind}`);
  const python=fixturePython;
  const script=kind==='docx'?'from docx import Document\nimport sys\nd=Document();d.add_paragraph("Preview");d.save(sys.argv[1])':kind==='pptx'?'from pptx import Presentation\nimport sys\nd=Presentation();s=d.slides.add_slide(d.slide_layouts[1]);s.shapes.title.text="Preview";d.save(sys.argv[1])':'from openpyxl import Workbook\nimport sys\nd=Workbook();d.active["A1"]="Preview";d.save(sys.argv[1])';
  execFileSync(python,['-c',script,path]);
  const response=await f.request(f.base+'/preview',{path});expect(response.status).toBe(200);const doc=await response.json();
  expect(doc).toMatchObject({kind:'pdf',pageCount:1,revision:0,originalKind:kind});
  expect(doc.originalDownloadUrl).toBe(`${f.base}/previews/${doc.id}/original/download`);
  expect(Buffer.from(await (await f.request(doc.originalDownloadUrl)).arrayBuffer())).toEqual(await readFile(path));
  expect((await f.request(`${f.base}/previews/${doc.id}/pages/1/image?revision=0`)).status).toBe(200);
  expect(await f.documents.list(thread)).toEqual({items:[]});
  const managed=await f.documents.open(thread,path),original=await readFile(path);
  const annotated=await f.documents.save(thread,managed.id,{requestId:randomUUID(),revision:0,edits:[{page:1,type:'text',text:'Saved annotation',fontSize:12,rect:{x:.1,y:.6,width:.8,height:.1}}]});
  await f.documents.setMembership(thread,managed.id,false);await rm(path);
  const source={url:annotated.downloadUrl};
  expect(await(await f.request(f.base+'/resolve',source)).json()).toEqual({document:null});
  const savedPreview=await f.request(f.base+'/preview',source);expect(savedPreview.status).toBe(200);const saved=await savedPreview.json();
  expect(saved).toMatchObject({name:`native.${kind}`,originalKind:kind});
  expect(Buffer.from(await(await f.request(saved.originalDownloadUrl)).arrayBuffer())).toEqual(original);
  const page=await(await f.request(`${f.base}/previews/${saved.id}/pages/1?revision=0`)).json();
  expect(page.blocks.map((block:{text:string})=>block.text).join(' ')).toContain('Saved annotation');
  expect((await f.request(f.base.replace(thread,other)+'/preview',source)).status).toBe(404);
  expect((await f.request(f.base.replace(thread,other)+'/resolve',source)).status).toBe(404);
  expect(await f.documents.list(thread)).toEqual({items:[]});
},30000);

it('keeps the native Notability download separate from its saved display snapshot',async()=>{
 const f=await fixture(),bytes=await readFile('tests/fixtures/notability/scribbles.ntb');
 const path=join(f.directory,'drawing.ntb');await writeFile(path,bytes);
 const direct=await f.request(f.base+'/preview',{path});expect(direct.status).toBe(200);
 const doc=await direct.json();expect(doc).toMatchObject({name:'drawing.ntb',kind:'pdf'});
 expect(doc.pageCount).toBeGreaterThan(0);
 expect(Buffer.from(await(await f.request(doc.originalDownloadUrl)).arrayBuffer())).toEqual(bytes);
 expect(await f.documents.list(thread)).toEqual({items:[]});
 const managed=await f.documents.openBytes(thread,bytes,'drawing.ntb');
 const response=await f.request(f.base+'/preview',{url:managed.downloadUrl});expect(response.status).toBe(200);
 const preview=await response.json();expect(preview).toMatchObject({name:'drawing.ntb',kind:'pdf'});
 expect(Buffer.from(await(await f.request(preview.originalDownloadUrl)).arrayBuffer())).toEqual(bytes);
});

it('resolves an already imported native Notability file by its exact bytes without conversion',async()=>{
 const f=await fixture(),bytes=await readFile('tests/fixtures/notability/scribbles.ntb');
 const native=await f.documents.openBytes(thread,bytes,'drawing.ntb',{convertToPages:false});
 expect(native.kind).toBe('file');expect(await f.documents.resolveBytes(thread,bytes,'drawing.ntb')).toMatchObject({id:native.id});
 expect((await f.documents.list(thread)).items).toHaveLength(1);
});

it('imports native Word bytes even when its optional preview converter is unavailable',async()=>{
 const f=await fixture(undefined,undefined,'/missing/word-preview-converter'),path=join(f.directory,'report.docx');
 execFileSync(fixturePython,['-c','from docx import Document\nimport sys\nd=Document();d.add_paragraph("Native Word");d.save(sys.argv[1])',path]);
 const original=await readFile(path);
 const response=await f.request(f.base+'/open',{path});expect(response.status).toBe(200);
 const doc=await response.json();expect(doc).toMatchObject({name:'report.docx',kind:'file',pageCount:0});
 expect(Buffer.from(await(await f.request(doc.downloadUrl)).arrayBuffer())).toEqual(original);
 const listed=await(await f.request(f.base)).json();expect(listed.items.map((item:{id:string})=>item.id)).toEqual([doc.id]);
 expect((await readdir(join(f.store,doc.id))).some(name=>name.endsWith('.png')||name.endsWith('.pdf'))).toBe(false);
 expect(await readFile(path)).toEqual(original);
});

it('keeps a native Word file native when its external source updates and enters history',async()=>{
 const f=await fixture(),path=join(f.directory,'tracked.docx');
 const write=(text:string)=>execFileSync(fixturePython,['-c','from docx import Document\nimport sys\nd=Document();d.add_paragraph(sys.argv[2]);d.save(sys.argv[1])',path,text]);
 write('First');const added=await(await f.request(f.base+'/open',{path})).json();expect(added.kind).toBe('file');
 expect((await f.request(`${f.base}/${added.id}/history`)).status).toBe(200);
 write('Second');const bytes=await readFile(path),refreshed=await(await f.request(f.base+'/refresh',{})).json();
 const current=refreshed.items.find((item:{id:string})=>item.id!==added.id);expect(current).toMatchObject({kind:'file',pageCount:0,sourceKey:added.sourceKey});
 expect(Buffer.from(await(await f.request(current.downloadUrl)).arrayBuffer())).toEqual(bytes);
 const history=await(await f.request(`${f.base}/${current.id}/history`)).json();expect(history.versions).toHaveLength(2);
});

it('removes expired previews without deleting source files or persistent documents',async()=>{
  const f=await fixture();
  const response=await f.request(f.base+'/preview',{path:f.source});expect(response.status).toBe(200);const doc=await response.json();
  const added=await f.documents.open(thread,f.source),original=await readFile(f.source);
  const manifest=join(f.store,'.previews',doc.id,'manifest.json'),record=JSON.parse(await readFile(manifest,'utf8'));
  record.updatedAt=record.sourceSeenAt=new Date(Date.now()-25*60*60*1000).toISOString();await writeFile(manifest,JSON.stringify(record));
  const {DatabaseSync}=await import('node:sqlite'),cache=new DatabaseSync(join(f.store,'.preview-cache','cache.sqlite'));cache.prepare("UPDATE assets SET accessed=? WHERE quality='snapshot'").run(Date.now()-25*60*60*1000);cache.close();await f.documents.collectPreviewCache();
  expect((await f.request(`${f.base}/previews/${doc.id}`)).status).toBe(404);
  expect(await readdir(join(f.store,'.previews'))).not.toContain(doc.id);
  expect(await readFile(f.source)).toEqual(original);expect((await f.documents.get(thread,added.id)).id).toBe(added.id);
  expect((await f.request(f.base+'/preview',{path:f.source})).status).toBe(200);
});

it('rejects a linked preview-cache directory without writing through it',async()=>{
  const f=await fixture(),outside=join(f.directory,'outside');await mkdir(outside);await mkdir(f.store);await symlink(outside,join(f.store,'.previews'));
  expect((await f.request(f.base+'/preview',{path:f.source})).status).toBe(503);
  expect(await readdir(outside)).toEqual([]);expect(await f.documents.list(thread)).toEqual({items:[]});
});

it('refuses a linked preview record without reading or altering the persistent document',async()=>{
  const f=await fixture(),doc=await f.documents.open(thread,f.source),manifest=join(f.store,doc.id,'manifest.json');
  const before=await readFile(manifest);await mkdir(join(f.store,'.previews'));await symlink(join(f.store,doc.id),join(f.store,'.previews',doc.id));
  expect((await f.request(`${f.base}/previews/${doc.id}/original/download`)).status).toBe(503);
  expect((await f.request(f.base+'/preview',{path:f.source})).status).toBe(503);
  expect(await readFile(manifest)).toEqual(before);expect((await f.documents.list(thread)).items).toHaveLength(1);
});

it('advertises the immutable image length and serves a compact preview separately from its exact original',async()=>{
  const f=await fixture();
  const bytes=await sharp({create:{width:1536,height:1024,channels:3,background:'seagreen'}}).jpeg().toBuffer();
  const path=join(f.directory,'photo.jpg');await writeFile(path,bytes);
  const doc=await f.documents.open(thread,path),base=f.base+'/'+doc.id+'/background';
  const sizes=await (await f.request(base+'/page-sizes?revision=0')).json();
  expect(sizes.pages[0].sourceBytes).toBe(bytes.length);
  const compact=await f.request(base+'/pages/1/image?revision=0&quality=compact');
  expect(compact.status).toBe(200);
  expect((await sharp(Buffer.from(await compact.arrayBuffer())).metadata()).width).toBeLessThanOrEqual(1200);
  const original=await f.request(base+'/pages/1/image?revision=0&quality=original');
  expect(Buffer.from(await original.arrayBuffer())).toEqual(bytes);
});
