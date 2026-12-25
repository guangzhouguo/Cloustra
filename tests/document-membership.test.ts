import { fixturePython } from './helpers/python.js';
import { afterEach,expect,it } from 'vitest';
import express from 'express';
import { createServer } from 'node:http';
import { mkdtemp,readFile,writeFile,rm,readdir,mkdir,symlink } from 'node:fs/promises';
import { join,resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import sharp from 'sharp';
import { uwDocumentRoutes } from '../src/server/uw/document-routes';
import { UwDocuments } from '../src/server/uw/documents';
import {groupMagicSpace} from '../src/client/magic-space-client';

const thread='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222';
const cleanup:Array<()=>Promise<void>>=[];
afterEach(async()=>{for(const remove of cleanup.splice(0))await remove();});
const pixels=(background:string)=>sharp({create:{width:100,height:100,channels:3,background}}).png().toBuffer();
async function snapshot(directory:string):Promise<Record<string,string>>{
  const result:Record<string,string>={};
  for(const item of await readdir(directory,{withFileTypes:true}).catch(()=>[])){
    const path=join(directory,item.name);
    if(item.isDirectory())for(const [name,value] of Object.entries(await snapshot(path)))result[join(item.name,name)]=value;
    else if(item.isFile())result[item.name]=(await readFile(path)).toString('base64');
  }
  return result;
}
async function fixture(){
  const directory=await mkdtemp(join(tmpdir(),'document-membership-'));cleanup.push(()=>rm(directory,{recursive:true,force:true}));
  const source=join(directory,'source.png'),store=join(directory,'documents'),bytes=await pixels('white');await writeFile(source,bytes);
  const options={directory:store,python:resolve('.local/pdf-editor-venv/bin/python'),resolveCwd:async()=>directory};
  const documents=new UwDocuments(options);
  // Lookup has no rendering dependency, even when an Office source is already in the collection.
  const readonlyDocuments=new UwDocuments({...options,python:join(directory,'no-worker'),soffice:join(directory,'no-converter')});
  const app=express();app.use(express.json());app.use('/api/uw',uwDocumentRoutes({documents:readonlyDocuments,resolveSource:async(id,url)=>{
    if(id!==thread)throw Object.assign(Error('unknown source'),{status:404});
    if(url==='/api/verified-source')return {sourcePath:source,bytes:await readFile(source),name:'source.png'};
    if(url==='/api/verified-bytes')return {bytes,name:'source.png'};
    throw Object.assign(Error('unknown source'),{status:404});
  }}));
  app.use((error:Error&{status?:number},_req:express.Request,res:express.Response,_next:express.NextFunction)=>res.status(error.status??400).json({error:error.message}));
  const server=createServer(app);await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));
  cleanup.unshift(async()=>{server.closeAllConnections();await new Promise<void>(done=>server.close(()=>done()));});
  const address=server.address();if(!address||typeof address==='string')throw Error('No port');
  const origin=`http://127.0.0.1:${address.port}`,base=`/api/uw/codex/sessions/${thread}/documents`;
  const request=(body:object,endpoint=base+'/resolve')=>fetch(origin+endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const lookup=async(body:object)=>{const response=await request(body);const result=await response.json();expect(response.status,result.error).toBe(200);return result.document;};
  return {directory,source,store,bytes,documents,base,origin,request,lookup};
}

it('keeps the newest admission first after edits, refresh and duplicate adds, including paginated cards',async()=>{
  const f=await fixture();
  const first=await f.documents.openBytes(thread,Buffer.from('first'),'first.md');
  // Older implicit members have only the original document directory for admission time.
  const manifestPath=join(f.store,first.id,'manifest.json');
  const manifest=JSON.parse(await readFile(manifestPath,'utf8'));
  delete manifest.createdAt;
  await writeFile(manifestPath,JSON.stringify(manifest));
  const second=await f.documents.openBytes(thread,Buffer.from('second'),'second.md');
  await f.documents.saveText(thread,first.id,{requestId:randomUUID(),revision:0,text:'first edited'});
  const list=async()=>{
    const result=await (await fetch(f.origin+f.base+'?pages=true')).json();
    return groupMagicSpace(result.items).map(group=>group.latest.id);
  };
  expect(await list()).toEqual([second.id,first.id]);
  await f.documents.refresh(thread);
  await f.documents.setMembership(thread,first.id,true);
  expect(await list()).toEqual([second.id,first.id]);
  await f.documents.setMembership(thread,first.id,false);
  await f.documents.setMembership(thread,first.id,true);
  expect(await list()).toEqual([first.id,second.id]);
});

it('returns null for an unadded file without creating snapshots or preview caches',async()=>{
  const f=await fixture();
  expect(await f.lookup({path:f.source})).toBeNull();
  expect(await f.lookup({path:'missing.png'})).toBeNull();
  expect(await f.lookup({url:'/api/verified-source'})).toBeNull();
  expect(await f.lookup({url:'/api/verified-bytes'})).toBeNull();
  expect(await readdir(f.directory)).toEqual(['source.png']);
});

it('resolves canonical and relative paths to the same saved editor revision and annotations without writes',async()=>{
  const f=await fixture(),original=await f.documents.open(thread,f.source),mark=randomUUID(),comment=randomUUID();
  await f.documents.save(thread,original.id,{requestId:randomUUID(),revision:0,edits:[{id:mark,page:1,type:'highlight',rect:{x:.1,y:.1,width:.3,height:.2}}],comments:[{id:comment,text:'Keep this comment',markIds:[mark]}]});
  const before=await snapshot(f.store);await symlink(f.source,join(f.directory,'alias.png'));
  for(const path of [f.source,'./source.png','alias.png']){
    expect(await f.lookup({path})).toMatchObject({id:original.id,revision:1,latestSourceId:original.id,marks:[{id:mark}],comments:[{id:comment,text:'Keep this comment',markIds:[mark]}]});
  }
  expect(await f.lookup({url:'/api/verified-source'})).toMatchObject({id:original.id,revision:1,comments:[{id:comment}]});
  expect(await snapshot(f.store)).toEqual(before);
});

it('does not confuse same-name files, identical bytes at another path, or another session',async()=>{
  const f=await fixture();await f.documents.open(thread,f.source);
  const elsewhere=join(f.directory,'other');await mkdir(elsewhere);const otherPath=join(elsewhere,'source.png');await writeFile(otherPath,f.bytes);
  expect(await f.lookup({path:otherPath})).toBeNull();
  expect(await f.lookup({url:'/api/verified-bytes'})).toBeNull();
  const response=await f.request({path:f.source},f.base.replace(thread,other)+'/resolve');
  expect(response.status).toBe(200);expect(await response.json()).toEqual({document:null});
});

it('resolves a deleted source from recorded identity without refreshing or marking the stored snapshot',async()=>{
  const f=await fixture(),doc=await f.documents.open(thread,f.source),before=await snapshot(f.store);await rm(f.source);
  expect(await f.lookup({path:f.source})).toMatchObject({id:doc.id,sourceMissing:false});
  expect(await f.lookup({path:'source.png'})).toMatchObject({id:doc.id});
  expect(await snapshot(f.store)).toEqual(before);
});

it('selects the current source snapshot for old managed paths without importing changed source bytes',async()=>{
  const f=await fixture(),old=await f.documents.open(thread,f.source);
  await writeFile(f.source,await pixels('blue'));const current=await f.documents.open(thread,f.source);
  await f.documents.save(thread,old.id,{requestId:randomUUID(),revision:0,edits:[{page:1,type:'rect',rect:{x:.1,y:.1,width:.3,height:.2}}]});
  const oldFolder=join(f.store,old.id),oldFiles=await readdir(oldFolder),before=await snapshot(f.store);await writeFile(f.source,await pixels('red'));
  const paths=[f.source,...oldFiles.filter(name=>name!=='manifest.json').map(name=>join(oldFolder,name))];
  for(const path of paths)expect(await f.lookup({path})).toMatchObject({id:current.id,latestSourceId:current.id,revision:0});
  expect(await snapshot(f.store)).toEqual(before);expect((await f.documents.list(thread)).items).toHaveLength(2);
});

it('follows result-card lineage to its current source while preserving previous results and pending output',async()=>{
  const f=await fixture(),original=await f.documents.open(thread,f.source);
  const dispatch=await f.documents.buildDispatch(thread,original.id,0,{requestId:randomUUID()}),output=/^结果路径：(.+)$/m.exec(dispatch.text)![1];
  expect(await f.lookup({path:output})).toMatchObject({id:original.id});
  await writeFile(output,await pixels('blue'));const result=await f.documents.open(thread,output);
  await writeFile(f.source,await pixels('green'));const current=await f.documents.open(thread,f.source);
  await writeFile(output,await pixels('red'));const pending=await readFile(output),before=await snapshot(f.store);
  for(const path of [f.source,output,join(f.store,original.id,'original.image'),join(f.store,result.id,'original.image')])expect(await f.lookup({path})).toMatchObject({id:current.id,sourceKey:original.sourceKey});
  expect(await snapshot(f.store)).toEqual(before);expect(await readFile(output)).toEqual(pending);
  expect((await f.documents.list(thread)).items).toHaveLength(3);
});

it('matches a bytes-only asset by the exact scoped import identity and preserves edits',async()=>{
  const f=await fixture(),doc=await f.documents.openBytes(thread,f.bytes,'source.png');
  await f.documents.save(thread,doc.id,{requestId:randomUUID(),revision:0,edits:[{page:1,type:'rect',rect:{x:.1,y:.1,width:.2,height:.2}}]});
  const before=await snapshot(f.store);
  expect(await f.lookup({url:'/api/verified-bytes'})).toMatchObject({id:doc.id,revision:1});
  expect(await f.lookup({path:f.source})).toBeNull();
  expect(await snapshot(f.store)).toEqual(before);
  const unknown=await f.request({url:'/api/unknown'});expect(unknown.status).toBe(404);
});

it('recognizes recorded Office original and native revision paths without conversion',async()=>{
  const f=await fixture(),path=join(f.directory,'native.docx');
  const python=fixturePython;
  execFileSync(python,['-c',`from docx import Document\nimport sys\nd=Document();d.add_paragraph('Before');d.save(sys.argv[1])`,path]);
  const doc=await f.documents.open(thread,path),block=(await f.documents.content(thread,doc.id)).sections[0].blocks[0];
  await f.documents.saveContent(thread,doc.id,{requestId:randomUUID(),revision:0,changes:[{id:block.id,text:'After'}]});
  const folder=join(f.store,doc.id),before=await snapshot(f.store);
  const filenames=(await readdir(folder)).filter(name=>/\.(docx|pdf)$/.test(name));expect(filenames.length).toBeGreaterThan(2);
  for(const name of filenames)expect(await f.lookup({path:join(folder,name)})).toMatchObject({id:doc.id,revision:1,originalKind:'docx'});
  expect(await snapshot(f.store)).toEqual(before);
},30000);

it('rejects ambiguous payloads, query options and cross-session asset URLs',async()=>{
  const f=await fixture();
  for(const body of [{path:f.source,url:'/api/verified-source'},{},{url:'javascript:alert(1)'},{url:'https://user:secret@example.com/file.png'},{path:'\0'}])expect((await f.request(body)).status).toBe(400);
  expect(await f.lookup({url:'https://example.com/file.png'})).toBeNull();
  expect((await f.request({path:f.source},f.base+'/resolve?refresh=1')).status).toBe(400);
  expect((await f.request({url:'/api/verified-source'},f.base.replace(thread,other)+'/resolve')).status).toBe(404);
});
