import {MobileAccess} from '../src/server/mobile-access.js';
import {SessionFileStore} from '../src/server/uw/session-files';
import {SessionFileInputs} from '../src/server/uw/session-file-inputs';
import {CodexImages} from '../src/server/codex-images';
import express from 'express';
import {paintLayeredRoutes,type LayeredPaint} from '../src/server/paint-layered.js';
import {paintRegionRoutes} from '../src/server/paint-regions.js';
import type {PaintSpace} from '../src/server/paint-space.js';
import {createDomainUploadFinalizer} from '../src/server/remote/domain.js';
import {createServer} from 'node:http';
import {mkdtemp,mkdir,realpath,rm,writeFile,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {afterEach,expect,it} from 'vitest';
import sharp from 'sharp';
import {randomUUID,createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {UwDocuments} from '../src/server/uw/documents.js';
import {fixturePython} from './helpers/python.js';
import {BrowserService} from '../src/server/browser/service.js';
import {BrowserStore} from '../src/server/browser/store.js';
import type {BrowserDecision,BrowserSnapshot} from '../src/shared/browser.js';
import {createApp,type CodexSyncPort} from '../src/server/app.js';
import {Store} from '../src/server/store.js';
import {CodexAdapter} from '../src/server/adapters/codex.js';
import {matchRemoteCall,REMOTE_CONTRACTS,REMOTE_ROUTE_CLASSIFICATIONS} from '../src/shared/remote/registry.js';
import type {RemoteContext,RemoteOutcome} from '../src/server/remote/types.js';
const context:RemoteContext={accessMode:'local',csrfToken:'fixture',signal:new AbortController().signal,assertAuthorized(){}};
const cleanup:Array<()=>Promise<void>>=[];
afterEach(async()=>{for(const close of cleanup.splice(0))await close();});
it('advertises every classified document, paint and browser business route with an executable contract',()=>{
 const expected=REMOTE_ROUTE_CLASSIFICATIONS.filter(x=>x.category==='business'&&/^\/api\/(?:paint|browser|uw)\//.test(x.path));
 expect(expected.length).toBeGreaterThan(60);
 for(const route of expected)expect(REMOTE_CONTRACTS.some(c=>c.method===route.method&&c.path===route.path),route.method+' '+route.path).toBe(true);
});
async function fixture(withDocuments=false,browserFactory?:(root:string)=>BrowserService,codexSync?:CodexSyncPort,sessionOwned=false){
 const root=await realpath(await mkdtemp(join(tmpdir(),'domain-parity-'))),home=join(root,'home'),dataDir=join(root,'private');await mkdir(home);await mkdir(dataDir,{mode:0o700});
 const store=new Store(join(dataDir,'state.sqlite'));
 const sessionFiles=sessionOwned?new SessionFileStore({dataDir,assertThread:()=>{},readContext:async threadId=>({sessionId:threadId,cwd:home,projectRoots:[home]})}):undefined;
 const documents=withDocuments?new UwDocuments({directory:join(dataDir,'documents'),sessionFiles,python:resolve('.local/pdf-editor-venv/bin/python')}):undefined;
 const browser=browserFactory?.(root);
 const sessionInputs=sessionFiles&&documents?new SessionFileInputs({dataDir,files:sessionFiles,documents,images:new CodexImages({dataDir,store,sessionFiles})}):undefined;
 const app=createApp({uwDocuments:documents,sessionFiles,sessionInputs,browser,codexSync,store,adapter:new CodexAdapter({codexHome:join(root,'empty')}),dataDir,paintHome:home,projectRoot:resolve('.'),credentialConfigured:false,token:'fixture',runtime:{send:async(input:any)=>store.createTask(input).task,stop:async()=>{},close:async()=>{}}});
 const server=createServer(app);await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));const origin=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
 cleanup.push(async()=>{server.closeAllConnections();await new Promise<void>(done=>server.close(()=>done()));app.locals.closeUploadTransfers();sessionFiles?.close();store.close();await rm(root,{recursive:true,force:true});});
 const call=async(method:string,path:string,body?:unknown):Promise<RemoteOutcome>=>{const call=matchRemoteCall(method,path,body);expect(call,path).not.toBeNull();return app.locals.executeRemote(call,context);};
 const http=(method:string,path:string,body?:unknown)=>fetch(origin+path,{method,headers:{'X-Butler-Token':'fixture',...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
 return {app,home,dataDir,documents,browser,call,http};
}
it('shares actual paint library state, exact file bytes and forbidden-source errors between HTTP and direct',async()=>{
 const f=await fixture(),path=join(f.home,'source.png'),bytes=await sharp({create:{width:8,height:8,channels:4,background:'blue'}}).png().toBuffer();await writeFile(path,bytes);
 const opened=await f.call('POST','/api/paint/library/open',{path});expect(opened).toMatchObject({kind:'json',status:201});const entry=(opened as any).body;
 expect(await(await f.http('GET','/api/paint/library')).json()).toEqual((await f.call('GET','/api/paint/library') as any).body);
 const file=await f.call('GET',entry.downloadUrl);expect(file.kind).toBe('file');if(file.kind==='file')expect(file.file.bytes?Buffer.from(file.file.bytes):await readFile(file.file.path!)).toEqual(bytes);
 expect(Buffer.from(await(await f.http('GET',entry.downloadUrl)).arrayBuffer())).toEqual(bytes);
 for(const badPath of [join(f.dataDir,'state.sqlite'),join(f.home,'.hidden.png')]){const direct=await f.call('POST','/api/paint/library/open',{path:badPath}),http=await f.http('POST','/api/paint/library/open',{path:badPath});expect(direct).toEqual({kind:'json',status:http.status,body:await http.json()});}
});
it('shares unavailable browser and floating-document errors and preserves verification HTTP compatibility routes',async()=>{
 const f=await fixture(),id='11111111-1111-4111-8111-111111111111';
 for(const path of ['/api/browser/jobs','/api/browser/jobs/'+id,'/api/uw/codex/sessions/'+id]){const direct=await f.call('GET',path),http=await f.http('GET',path);expect(direct).toEqual({kind:'json',status:http.status,body:await http.json()});}
 for(const [method,path] of [['GET',`/api/browser/jobs/${id}/verification?verificationId=${id}`],['GET',`/api/paint/library/${id}/file?revision=${'a'.repeat(64)}`],['GET',`/api/uw/codex/sessions/${id}/documents/${id}/native/download?revision=1`],['GET',`/api/uw/codex/sessions/${id}/documents/${id}/original/download`]])expect(matchRemoteCall(method,path),path).not.toBeNull();
});
it('finalizes staged files into deferred M/paint destinations and rejects nonbinary purposes and oversized uploads',async()=>{
 const f=await fixture(true),id='11111111-1111-4111-8111-111111111111',bytes=await sharp({create:{width:8,height:8,channels:4,background:'blue'}}).png().toBuffer(),path=join(f.dataDir,'staged');await writeFile(path,bytes);
 const destinations=[`/api/uw/codex/sessions/${id}/documents/upload?membership=deferred`,'/api/paint/library/upload?membership=deferred','/api/paint/canvas?library=1&membership=deferred'];
 for(const destination of destinations){const call=matchRemoteCall('POST',destination)!;expect(call).not.toBeNull();const result=await f.app.locals.finalizeRemoteStagedUpload(call,{path,name:'临时 %.png',mime:'image/png',size:bytes.length},context);expect(result.status).toBe(destination.includes('/paint/')?201:200);const entry=result.body.entry??result.body;if(destination.includes('/paint/'))expect(entry.member).toBe(false);const file=await f.call('GET',entry.downloadUrl);expect(file.kind).toBe('file');if(file.kind==='file')expect(Buffer.from(file.file.bytes!)).toEqual(bytes);}
 expect((await f.call('GET',`/api/uw/codex/sessions/${id}/documents`) as any).body.items).toEqual([]);expect((await f.call('GET','/api/paint/library') as any).body.items).toEqual([]);
 expect((await f.app.locals.finalizeRemoteStagedUpload(matchRemoteCall('GET','/api/paint/library'),{path,name:'x.png',mime:'image/png',size:bytes.length},context)).status).toBe(400);
 const upload=matchRemoteCall('POST','/api/paint/library/upload')!;expect((await f.app.locals.finalizeRemoteStagedUpload(upload,{path,name:'x.png',mime:'image/png',size:50*1024*1024+1},context)).status).toBe(413);
});
it('shares M preview, save, revision conflicts, membership and clean result restoration with exact immutable downloads',async()=>{
 const f=await fixture(true),thread='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222',base=`/api/uw/codex/sessions/${thread}/documents`,path=join(f.home,'original.png'),bytes=await sharp({create:{width:100,height:100,channels:4,background:'white'}}).png().toBuffer();await writeFile(path,bytes);
 const preview=(await f.call('POST',base+'/preview',{path}) as any).body;expect(preview.sourcePath).toBe('');expect(Buffer.from((await f.call('GET',preview.originalDownloadUrl) as any).file.bytes)).toEqual(bytes);expect((await f.call('GET',base) as any).body.items).toEqual([]);
 const doc=(await f.call('POST',base+'/open',{path}) as any).body,save={requestId:randomUUID(),revision:0,edits:[{page:1,type:'rect',rect:{x:.1,y:.1,width:.3,height:.2},color:'#ff0000'}]};
 const saved=(await f.call('POST',`${base}/${doc.id}/save`,save) as any).body;expect(saved.revision).toBe(1);
 const stale={...save,requestId:randomUUID()},direct=await f.call('POST',`${base}/${doc.id}/save`,stale),http=await f.http('POST',`${base}/${doc.id}/save`,stale);expect(direct).toEqual({kind:'json',status:409,body:await http.json()});
 const dispatch=await f.documents!.buildDispatch(thread,doc.id,1,{requestId:randomUUID()}),resultPath=/^结果路径：(.+)$/m.exec(dispatch.text)![1];await writeFile(resultPath,bytes);
 const refreshed=(await f.call('POST',base+'/refresh',{}) as any).body.items,current=refreshed.find((item:any)=>item.id===refreshed[0].latestSourceId);expect(current.revision).toBe(0);expect(current.id).not.toBe(doc.id);expect((await f.call('GET',`${base}/${current.id}`) as any).body.marks).toEqual([]);
 for(const url of [`${base}/${current.id}/download?revision=0`,`${base}/${current.id}/original/download`]){const outcome=await f.call('GET',url);expect(Buffer.from((outcome as any).file.bytes)).toEqual(bytes);expect(Buffer.from(await(await f.http('GET',url)).arrayBuffer())).toEqual(bytes);}
 expect((await f.call('POST',`${base}/${doc.id}/membership`,{member:false}) as any).body.items).toEqual([]);await f.call('POST',`${base}/${doc.id}/membership`,{member:true});expect((await f.call('GET',base) as any).body.items.length).toBeGreaterThan(0);
 const forbidden=await f.call('GET',`${base}/${current.id}/original/download`.replace(thread,other)),forbiddenHttp=await f.http('GET',`${base}/${current.id}/original/download`.replace(thread,other));expect(forbidden).toEqual({kind:'json',status:404,body:await forbiddenHttp.json()});expect(await readFile(path)).toEqual(bytes);
},30000);
it('preserves existing page-backed Word editing and Unicode original, PDF and revision downloads',async()=>{
 const f=await fixture(true),thread='11111111-1111-4111-8111-111111111111',base=`/api/uw/codex/sessions/${thread}/documents`,path=join(f.home,'文档.docx');execFileSync(fixturePython,['-c',"from docx import Document\nimport sys\nd=Document();d.add_paragraph('Before');d.save(sys.argv[1])",path]);
 // Simulate a page-backed record created before native-only file admission.
 const existing=await f.documents!.open(thread,path);
 const doc=(await f.call('POST',base+'/open',{path}) as any).body;expect(doc.id).toBe(existing.id);expect(doc.originalKind).toBe('docx');
 const content=(await f.call('GET',`${base}/${doc.id}/content?revision=0`) as any).body,body={requestId:randomUUID(),revision:0,changes:[{id:content.sections[0].blocks[0].id,text:'After'}]};
 const saved=(await f.call('POST',`${base}/${doc.id}/content`,body) as any).body;expect(saved.revision).toBe(1);expect((await(await f.http('GET',`${base}/${doc.id}/content?revision=1`)).json()).sections[0].blocks[0].text).toBe('After');
 for(const url of [saved.originalDownloadUrl,saved.nativeDownloadUrl,saved.downloadUrl]){const result=await f.call('GET',url);expect(result.kind).toBe('file');if(result.kind==='file'){expect(result.file.name).toContain('文档');expect(Buffer.from(result.file.bytes!)).toEqual(Buffer.from(await(await f.http('GET',url)).arrayBuffer()));}}
},30000);
it('validates domain query and body schemas before matching upload or business destinations',()=>{
 const id='11111111-1111-4111-8111-111111111111';
 expect(matchRemoteCall('GET',`/api/uw/codex/sessions/${id}/documents/${id}?revision=101`)).not.toBeNull();
 for(const [method,path,body] of [
  ['GET',`/api/uw/codex/sessions/${id}/documents/${id}?revision=2147483648`,undefined],
  ['GET',`/api/paint/library/${id}/file?revision=bad`,undefined],
  ['GET','/api/paint/files?offset=-1',undefined],
  ['GET','/api/paint/files?extra=1',undefined],
  ['POST',`/api/uw/codex/sessions/${id}/documents/upload?membership=member`,undefined],
  ['POST',`/api/uw/codex/sessions/${id}/documents/${id}/membership`,{member:false,delete:true}],
  ['POST','/api/browser/jobs',{requestId:id,text:'x',model:'deepseek-v4-flash',script:'x'}],
 ] as const)expect(matchRemoteCall(method,path,body),path).toBeNull();
});
it('shares real browser jobs, responses, download ownership and Unicode file metadata across HTTP and direct',async()=>{
 let browserStore:BrowserStore|undefined;
 const bytes=Buffer.from('synthetic download bytes'),name='浏览结果 %.pdf',fileId=randomUUID();
 const snapshot:BrowserSnapshot={id:'page-one',url:'https://example.test/source',title:'Fixture',text:'Fixture download',observedAt:'2026-10-17',truncated:false,elements:[{id:'link',kind:'link',label:'Download',href:'https://example.test/result.pdf'}]};
 const decisions:BrowserDecision[]=[{kind:'navigate',url:snapshot.url},{kind:'present',title:'File',summary:'Choose download',cards:[{kind:'download',title:'Result',elementId:'link'}]},{kind:'present',title:'Done',summary:'Downloaded',cards:[]}];
 const f=await fixture(false,root=>{
  browserStore=new BrowserStore(join(root,'browser.sqlite'));
  const service=new BrowserService({store:browserStore,projectRoot:root,dataDir:root,isConfigured:()=>true,engine:{navigate:async()=>snapshot,read:async()=>snapshot,act:async()=>snapshot,download:async()=>{const path=join(root,'physical-file-without-user-name');await writeFile(path,bytes);return {id:fileId,path,name,mimeType:'application/pdf',size:bytes.length};},closePage:async()=>{},close:async()=>{}},driverFactory:async()=>({decide:async()=>{const result=decisions.shift();if(!result)throw Error('No decision');return result;},close:async()=>{}})});
  cleanup.push(async()=>{await service.close();browserStore!.close();});return service;
 });
 const request={requestId:randomUUID(),text:'Open fixture download',model:'deepseek-v4-flash'},started=await f.call('POST','/api/browser/jobs',request);expect(started.status).toBe(202);const id=(started as any).body.id;
 await f.browser!.idle();const ready=(await f.call('GET',`/api/browser/jobs/${id}`) as any).body;expect(ready.status).toBe('waiting');expect(await(await f.http('GET',`/api/browser/jobs/${id}`)).json()).toEqual(ready);
 const response={requestId:randomUUID(),cardId:ready.view.cards[0].id,action:'download'},accepted=await f.http('POST',`/api/browser/jobs/${id}/respond`,response);expect(accepted.status).toBe(202);await f.browser!.idle();
 expect((await f.call('POST',`/api/browser/jobs/${id}/respond`,response)).status).toBe(202);await f.browser!.idle();
 const file=await f.call('GET',`/api/browser/jobs/${id}/downloads/${fileId}`);expect(file.kind).toBe('file');if(file.kind==='file'){expect(file.file.name).toBe(name);expect(await readFile(file.file.path!)).toEqual(bytes);expect(file.file.mime).toBe('application/octet-stream');}
 const http=await f.http('GET',`/api/browser/jobs/${id}/downloads/${fileId}`);expect(http.headers.get('content-disposition')).toContain(encodeURIComponent(name));expect(Buffer.from(await http.arrayBuffer())).toEqual(bytes);
 const foreign=`/api/browser/jobs/${randomUUID()}/downloads/${fileId}`,directError=await f.call('GET',foreign),httpError=await f.http('GET',foreign);expect(directError).toEqual({kind:'json',status:404,body:await httpError.json()});expect(browserStore!.record(id)!.files).toHaveLength(1);
});
it('shares paint source, region composition, expected revision conflicts and file bytes',async()=>{
 const f=await fixture(),path=join(f.home,'linked.png'),bytes=await sharp({create:{width:8,height:8,channels:4,background:'blue'}}).png().toBuffer();await writeFile(path,bytes);
 const entry=(await f.call('POST','/api/paint/library/open',{path}) as any).body,sourcePath='/api/paint/source?source='+encodeURIComponent(JSON.stringify(entry.source));
 const source=(await f.call('GET',sourcePath) as any).body;expect(await(await f.http('GET',sourcePath)).json()).toEqual(source);
 const region=(await f.call('POST','/api/paint/regions',{source:entry.source,revision:entry.revision,rect:{x:1,y:2,width:3,height:3},syncOriginal:true}) as any).body,patch=await sharp({create:{width:3,height:3,channels:4,background:'red'}}).png().toBuffer(),call=matchRemoteCall('POST',`/api/paint/regions/${region.id}/compose?expectedRevision=${entry.revision}`)!;
 const saved=await f.app.locals.finalizeRemoteStagedUpload(call,{bytes:patch,name:'region.png',mime:'image/png',size:patch.length},context);expect(saved.status).toBe(200);expect(saved.body.entry.id).toBe(entry.id);expect([...await sharp(path).extract({left:1,top:2,width:1,height:1}).raw().toBuffer()]).toEqual([255,0,0,255]);
 const wrong=matchRemoteCall('POST',`/api/paint/regions/${region.id}/compose?expectedRevision=${'0'.repeat(64)}`)!;expect((await f.app.locals.finalizeRemoteStagedUpload(wrong,{bytes:patch,name:'region.png',mime:'image/png',size:patch.length},context)).status).toBe(409);
 const file=await f.call('GET',entry.downloadUrl);expect(Buffer.from((file as any).file.bytes)).toEqual(await readFile(path));expect(Buffer.from(await(await f.http('GET',entry.downloadUrl)).arrayBuffer())).toEqual(await readFile(path));
 const bad=`/api/paint/library/${entry.id}/file?revision=${entry.revision}`,direct=await f.call('GET',bad),http=await f.http('GET',bad);expect(direct).toEqual({kind:'json',status:409,body:await http.json()});
});
it('keeps M source URL SSRF checks and send errors identical across transports',async()=>{
 const f=await fixture(true),thread='11111111-1111-4111-8111-111111111111',base=`/api/uw/codex/sessions/${thread}/documents`;
 for(const url of ['http://127.0.0.1/private.pdf','http://169.254.169.254/latest.pdf']){const direct=await f.call('POST',base+'/preview',{url}),http=await f.http('POST',base+'/preview',{url});expect(direct).toEqual({kind:'json',status:http.status,body:await http.json()});expect(direct.status).toBe(400);}
 const path=join(f.home,'send.png');await writeFile(path,await sharp({create:{width:8,height:8,channels:4,background:'blue'}}).png().toBuffer());const doc=(await f.call('POST',base+'/open',{path}) as any).body,body={requestId:randomUUID(),revision:0,note:'Review fixture'};
 const direct=await f.call('POST',`${base}/${doc.id}/send`,body),http=await f.http('POST',`${base}/${doc.id}/send`,body);expect(direct).toEqual({kind:'json',status:409,body:await http.json()});
});
it('shares layered paint exports as authorized file sources and preserves their original download names',async()=>{
 const previous=process.env.UW_PDF_PYTHON;process.env.UW_PDF_PYTHON=resolve('.local/pdf-editor-venv/bin/python');
 try{
  const f=await fixture(),path=join(f.home,'分层 %.psd'),bytes=Buffer.alloc(40+8*8*3);bytes.write('8BPS');bytes.writeUInt16BE(1,4);bytes.writeUInt16BE(3,12);bytes.writeUInt32BE(8,14);bytes.writeUInt32BE(8,18);bytes.writeUInt16BE(8,22);bytes.writeUInt16BE(3,24);bytes.fill(220,40);await writeFile(path,bytes);
  const opened=await f.call('POST','/api/paint/library/open',{path,layered:true});expect(opened.status).toBe(201);const entry=(opened as any).body;
  const start=await f.call('POST',`/api/paint/layered/${entry.id}/export`,{});expect(start.status).toBe(202);let status:any;
  for(let index=0;index<100;index++){status=(await f.call('GET',`/api/paint/layered/${entry.id}/export`) as any).body;if(status.state!=='running')break;await new Promise(done=>setTimeout(done,30));}
  expect(status.state).toBe('ready');const outcome=await f.call('GET',status.url);expect(outcome.kind).toBe('file');if(outcome.kind==='file'){expect(outcome.file.name).toBe('分层 %.psd');expect(await readFile(outcome.file.path!)).toEqual(bytes);}
  const http=await f.http('GET',status.url);expect(http.headers.get('content-disposition')).toContain(encodeURIComponent('分层 %.psd'));expect(Buffer.from(await http.arrayBuffer())).toEqual(bytes);expect(await readFile(path)).toEqual(bytes);
 }finally{if(previous===undefined)delete process.env.UW_PDF_PYTHON;else process.env.UW_PDF_PYTHON=previous;}
},30000);
it('dispatches one persistent M revision request identically through direct and HTTP',async()=>{
 const receiptDirectory=await mkdtemp(join(tmpdir(),'domain-send-'));cleanup.push(()=>rm(receiptDirectory,{recursive:true,force:true}));
 const transport:CodexSyncPort={status:async()=>({state:'ready',canSend:true,reason:'Fixture'}),list:()=>[],send:async(threadId,request)=>{const path=join(receiptDirectory,request.requestId+'.json');try{return JSON.parse(await readFile(path,'utf8'));}catch{const receipt={...request,id:randomUUID(),threadId,status:'accepted' as const,turnId:null,createdAt:'2026-10-17',updatedAt:'2026-10-17',error:null};await writeFile(path,JSON.stringify(receipt));return receipt;}}};
 const f=await fixture(true,undefined,transport),thread='11111111-1111-4111-8111-111111111111',base=`/api/uw/codex/sessions/${thread}/documents`,path=join(f.home,'dispatch.png');await writeFile(path,await sharp({create:{width:8,height:8,channels:4,background:'white'}}).png().toBuffer());
 const doc=(await f.call('POST',base+'/open',{path}) as any).body,body={requestId:randomUUID(),revision:0,note:'Inspect the fixture'},direct=await f.call('POST',`${base}/${doc.id}/send`,body),http=await f.http('POST',`${base}/${doc.id}/send`,body);expect(direct.status).toBe(202);expect(direct).toEqual({kind:'json',status:http.status,body:await http.json()});
 const receipt=JSON.parse(await readFile(join(receiptDirectory,body.requestId+'.json'),'utf8'));expect(receipt.text).toContain('Inspect the fixture');const snapshotPath=/\]\(<([^>]+)>\)/.exec(receipt.text)![1];expect(await readFile(snapshotPath)).toEqual(await readFile(path));expect(receipt.requestId).toBe(body.requestId);expect(receipt.status).toBe('accepted');
});

it('passes flat binary compositions through standalone layered and region routers with original bytes intact',async()=>{
 const f=await fixture(),path=join(f.home,'standalone.png'),original=await sharp({create:{width:8,height:8,channels:4,background:'blue'}}).png().toBuffer();await writeFile(path,original);
 const source={path},meta=(await f.call('GET','/api/paint/source?source='+encodeURIComponent(JSON.stringify(source))) as any).body;
 const region=(await f.call('POST','/api/paint/regions',{source,revision:meta.revision,rect:{x:1,y:2,width:3,height:3},syncOriginal:true}) as any).body;
 const app=express(),layered={hasRegion:async()=>false} as unknown as LayeredPaint;
 app.use('/api/paint',paintLayeredRoutes(layered,{} as PaintSpace));
 app.use('/api/paint',paintRegionRoutes({dataDir:f.dataDir,projectRoot:resolve('.'),home:f.home}));
 const server=createServer(app);await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));cleanup.unshift(async()=>{server.closeAllConnections();await new Promise<void>(done=>server.close(()=>done()));});
 const patch=await sharp({create:{width:3,height:3,channels:4,background:'red'}}).png().toBuffer();
 const response=await fetch(`http://127.0.0.1:${(server.address() as {port:number}).port}/api/paint/regions/${region.id}/compose?expectedRevision=${meta.revision}`,{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:new Uint8Array(patch)});
 expect(response.status).toBe(200);expect(await response.json()).toMatchObject({path,syncsOriginal:true});
 expect([...await sharp(path).extract({left:1,top:2,width:1,height:1}).raw().toBuffer()]).toEqual([255,0,0,255]);expect([...await sharp(path).extract({left:0,top:0,width:1,height:1}).raw().toBuffer()]).toEqual([0,0,255,255]);
});
it('rejects absent final outcomes in the assembled binary finalizer',async()=>{
 const call=matchRemoteCall('POST','/api/paint/regions/11111111-1111-4111-8111-111111111111/compose')!;
 const finalize=createDomainUploadFinalizer({[call.operation]:async()=>undefined});
 expect(await finalize(call,new Uint8Array([1,2,3,4]),context)).toEqual({status:500,body:{error:'Invalid upload result'}});
});

import {DatabaseSync} from 'node:sqlite';
import {RemoteReceipts} from '../src/server/remote/receipts.js';
import {createReceiptResultReader} from '../src/server/remote/receipt-results.js';
import {createRemoteDispatcher} from '../src/server/remote/dispatcher.js';
import {executableHandlers} from '../src/server/remote/domain.js';
import {createPaintHandlers} from '../src/server/remote/paint.js';
it('resolves an unchanged mutable paint result, fences changed results, and returns the fixed original commit after later painting',async()=>{
 const f=await fixture(),principal={computerId:randomUUID(),sessionId:randomUUID(),origin:'https://fixture.invalid',preview:false};let authorized=true;
 const receipts=new RemoteReceipts(join(f.dataDir,'locator-receipts.sqlite'),{authorize(){if(!authorized)throw Object.assign(Error('revoked'),{status:403});},resultReader:createReceiptResultReader({dataDir:f.dataDir,projectRoot:resolve('.'),paintHome:f.home})});
 cleanup.unshift(async()=>receipts.close());const handlers=createPaintHandlers({dataDir:f.dataDir,projectRoot:resolve('.'),home:f.home}),execute=createRemoteDispatcher(executableHandlers(handlers),receipts),finalize=createDomainUploadFinalizer(handlers,receipts),trusted={...context,principal};
 const source=join(f.home,'receipt-source.png');await writeFile(source,await sharp({create:{width:8,height:8,channels:4,background:'blue'}}).png().toBuffer());
 const open={...matchRemoteCall('POST','/api/paint/library/open',{path:source})!,requestId:randomUUID()},opened=await execute(open,trusted);expect(opened.status).toBe(201);expect(await execute(open,trusted)).toEqual(opened);
 const entry=(opened as any).body,region=(await execute(matchRemoteCall('POST','/api/paint/regions',{source:entry.source,revision:entry.revision,rect:{x:0,y:0,width:2,height:2},syncOriginal:true})!,context) as any).body;
 const patch=await sharp({create:{width:2,height:2,channels:4,background:'red'}}).png().toBuffer(),purpose={...matchRemoteCall('POST',`/api/paint/regions/${region.id}/compose?expectedRevision=${entry.revision}`)!,requestId:randomUUID()};
 const first=await finalize(purpose,patch,trusted);expect(first.status).toBe(200);
 expect(await receipts.lookup(principal,open.requestId)).toMatchObject({status:409,body:{state:'uncertain'}});
 // The old flat-paint domain commit retains its exact original result even
 // though the current source bytes/revision now change again.
 await writeFile(source,await sharp({create:{width:8,height:8,channels:4,background:'green'}}).png().toBuffer());
 expect(await finalize(purpose,patch,trusted)).toEqual(first);expect([...await sharp(source).extract({left:0,top:0,width:1,height:1}).raw().toBuffer()]).toEqual([0,128,0,255]);
 await rm(join(f.dataDir,'paint-regions',region.id,`commit-${createHash('sha256').update(patch).digest('hex')}.json`));
 expect(await finalize(purpose,patch,trusted)).toMatchObject({status:409,body:{state:'uncertain'}});
 const saved=new DatabaseSync(join(f.dataDir,'locator-receipts.sqlite'));const rows=JSON.stringify(saved.prepare('SELECT result FROM remote_mutation_receipts').all());saved.close();expect(rows).not.toContain(source);expect(rows).not.toContain('backupPath');
 authorized=false;await expect(receipts.lookup(principal,purpose.requestId)).rejects.toMatchObject({status:403});
},30000);
it('preserves the resolved attachment filename when preview storage uses an opaque host path',async()=>{
 const f=await fixture(true),thread=randomUUID(),path=join(f.home,randomUUID()),name='原稿 %.txt',bytes=Buffer.from('synthetic TXT');await writeFile(path,bytes);
 const {createDocumentHandlers}=await import('../src/server/remote/documents');
 const handlers=createDocumentHandlers({documents:f.documents!,resolveSource:async()=>({bytes,name,sourcePath:path})}),execute=createRemoteDispatcher(executableHandlers(handlers));
 const preview=await execute(matchRemoteCall('POST',`/api/uw/codex/sessions/${thread}/documents/preview`,{url:`/api/attachments/${randomUUID()}`})!,context);
 expect(preview).toMatchObject({kind:'json',status:200,body:{name,kind:'file',revision:0}});
 const original=await execute(matchRemoteCall('GET',(preview as any).body.originalDownloadUrl)!,context);expect(original).toMatchObject({kind:'file',file:{name}});expect(Buffer.from((original as any).file.bytes)).toEqual(bytes);
});
it('serves every independently persisted M and paint item to a pinned legacy client on the same new host after paged reads',async()=>{
 const f=await fixture(true),thread=randomUUID(),base=`/api/uw/codex/sessions/${thread}/documents`,documentIds:string[]=[],paintIds:string[]=[],image=await sharp({create:{width:2,height:2,channels:4,background:'blue'}}).png().toBuffer();
 for(let n=0;n<125;n++){
  documentIds.push((await f.documents!.openBytes(thread,Buffer.from('ordinary '+n),'ordinary-'+n+'.txt')).id);
  const path=join(f.home,'ordinary-'+n+'.png');await writeFile(path,image);paintIds.push((await f.call('POST','/api/paint/library/open',{path}) as any).body.id);
 }
 const {readCollectionWindow}=await import('../src/client/collection-pages');
 for(const [path,ids] of [[base,documentIds],['/api/paint/library',paintIds]] as const){
  const legacy=await(await f.http('GET',path)).json();expect(legacy.items.map((r:any)=>r.id).sort()).toEqual([...ids].sort());
  const first=await(await f.http('GET',path+'?pages=true')).json();expect(first.items).toHaveLength(100);expect(first.nextCursor).toBeTruthy();
  const current=await readCollectionWindow<{id:string}>(path,2,undefined,undefined,async url=>{const response=await f.http('GET',url);expect(response.status).toBe(200);return response.json();});expect(current.items.map(r=>r.id).sort()).toEqual([...ids].sort());expect(current.nextCursor).toBeNull();
  // Frontend-only rollback: no host/state restart or migration between readers.
  expect((await(await f.http('GET',path)).json()).items.map((r:any)=>r.id).sort()).toEqual([...ids].sort());
 }
 expect((await(await f.http('POST',base+'/refresh',{})).json()).items.map((r:any)=>r.id).sort()).toEqual([...documentIds].sort());
 expect((await(await f.http('POST',`${base}/${documentIds[0]}/membership`,{member:true})).json()).items).toHaveLength(125);
},30000);

it('shares Session-bound staged uploads and input preparation across domain and HTTP handlers',async()=>{
 const f=await fixture(true,undefined,undefined,true),thread='11111111-1111-4111-8111-111111111111',base=`/api/uw/codex/sessions/${thread}/documents`,path=join(f.home,'input.docx');await writeFile(path,'native bytes');
 const call=matchRemoteCall('POST',base+'/upload?membership=deferred')!;const saved=await f.app.locals.finalizeRemoteStagedUpload(call,{path,name:'input.docx',mime:'application/octet-stream',size:12},context);expect(saved.status,JSON.stringify(saved.body)).toBe(200);expect(saved.body.sourcePath).toContain('/chat-files/');
 const capability=base+'/inputs/capabilities';expect((await f.call('GET',capability) as any).body).toEqual(await(await f.http('GET',capability)).json());
 const body={requestId:randomUUID(),messageRequestId:randomUUID(),imageIds:[],documentIds:[saved.body.id]},direct=await f.call('POST',base+'/inputs',body),http=await f.http('POST',base+'/inputs',body);expect(direct).toEqual({kind:'json',status:http.status,body:await http.json()});
 const receipt=base+'/inputs/'+body.requestId;expect((await f.call('GET',receipt) as any).body).toEqual(await(await f.http('GET',receipt)).json());expect((await f.documents!.list(thread)).items).toEqual([]);
});

it.each(['local','remote'] as const)('finalizes %s WebSocket document/paint uploads under the server-derived receipt owner',async mode=>{
 const f=await fixture(),access=new MobileAccess({dataDir:f.dataDir});let sessionId:string|undefined;
 if(mode==='remote'){access.configure({host:'fixture.test.ts.net',ownerLogin:'fixture@example.test'});access.setFixedCode('12345678');sessionId=access.pair('12345678','Fixture').session.id;}
 const principal=f.app.locals.fileSocketPrincipal(sessionId?{sessionId}:{},false),ctx:RemoteContext={...context,accessMode:mode,principal};
 const bytes=await sharp({create:{width:8,height:8,channels:4,background:'blue'}}).png().toBuffer(),id=randomUUID();
 const purpose={operation:'paint.postPaintLibraryUpload',params:{},query:{},requestId:id};
 const service=f.app.locals.directTransfers,sha256=createHash('sha256').update(bytes).digest('hex');
 await expect(service.createUpload(ctx,{id,purpose,name:'fixture.png',mime:'image/png',size:bytes.length,sha256})).resolves.toMatchObject({confirmedBytes:0});
 await service.writeChunk(ctx,id,0,bytes,sha256);const result=await service.completeUpload(ctx,id);expect(result.status).toBe(201);
 expect(await service.completeUpload(ctx,id)).toEqual(result);
 if(sessionId){access.revoke(sessionId);expect(f.app.locals.fileSocketPrincipal({sessionId},false)).toBeNull();await expect(f.app.locals.remoteReceipts.lookup(principal,id)).rejects.toMatchObject({status:403});}
 for(const invalid of [{...principal,sessionId:'remote:revoked'},{...principal,preview:true},{...principal,origin:'https://foreign.invalid'}])await expect(f.app.locals.remoteReceipts.lookup(invalid,id)).rejects.toMatchObject({status:403});
});
