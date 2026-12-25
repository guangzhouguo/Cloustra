import {afterEach,expect,it} from 'vitest';
import {createServer,request as httpRequest,type Server} from 'node:http';
import {realpath,mkdtemp,mkdir,rm,writeFile,symlink,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {crc32} from 'node:zlib';
import {createApp} from '../src/server/app';
import {Store} from '../src/server/store';
import {CodexAdapter} from '../src/server/adapters/codex';
import {PublicAccess} from '../src/server/public-access';
import {createPublicServer} from '../src/server/public-routes';
import {matchRemoteCall} from '../src/shared/remote/registry';
import type {LibraryEntry} from '../src/shared/host-library';
import {LIBRARY_WORKSPACE_ID,OFFICE_WORKSPACE_ID} from '../src/shared/office-workspace';
import {blankOfficeFile} from '../src/client/blank-office';
import {sign} from '../src/server/onlyoffice-protocol';
import {DesktopFileSync} from '../src/server/desktop-file-sync';
import {HttpSyncPeer} from '../src/server/file-sync-peer';
import {strFromU8,strToU8,unzipSync,zipSync} from 'fflate';
import {SYNC_BLOCK_BYTES} from '../src/shared/file-sync';
import {UwDocuments} from '../src/server/uw/documents';
import {SessionFileStore} from '../src/server/uw/session-files';
import {writeFileReferences} from '../src/server/uw/file-reference-store';

const cleanups:Array<()=>Promise<void>>=[];afterEach(async()=>{for(const close of cleanups.splice(0).reverse())await close();});
async function fixture(){
 const root=await realpath(await mkdtemp(join(tmpdir(),'file-center-http-'))),home=join(root,'home');await mkdir(home);await writeFile(join(home,'source.txt'),'原件');await mkdir(join(home,'.private'));await writeFile(join(home,'.private','secret.txt'),'secret');await symlink(join(root,'outside.txt'),join(home,'link.txt'));await writeFile(join(root,'outside.txt'),'outside');
 const store=new Store(join(root,'state.sqlite')),access=new PublicAccess({dataDir:root,origin:'https://library.example.test'}),denied=new Set<string>();
 const assertThread=async(id:string)=>{if(denied.has(id))throw Object.assign(Error('Session unavailable'),{status:403});};
 const sessionFiles=new SessionFileStore({dataDir:root,assertThread,readContext:async id=>({sessionId:id,cwd:home,projectRoots:[]})}),documents=new UwDocuments({directory:join(root,'documents'),sessionFiles,assertThread});
 const app=createApp({store,dataDir:root,projectRoot:root,hostFilesHome:home,uwDocuments:documents,adapter:new CodexAdapter({codexHome:join(root,'empty')}),publicAccess:access,token:'fixture-token',credentialConfigured:false,runtime:{send:async()=>{throw Error('No messages');},stop:async()=>{},close:async()=>{}}});
 const local=createServer(app),remote=createPublicServer(app);for(const server of [local,remote])await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 cleanups.push(async()=>{for(const server of [local,remote]){server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}await app.locals.closeUploadTransfers();await documents.close();sessionFiles.close();store.close();await rm(root,{recursive:true,force:true,maxRetries:3});});
 async function call(path:string,options:{method?:string;body?:unknown;bytes?:Buffer;cookie?:string;token?:string;remote?:boolean;name?:string}={}){
  const body=options.bytes??(options.body?Buffer.from(JSON.stringify(options.body)):undefined),server=options.remote?remote:local;
  return new Promise<{status:number;body:any;bytes:Buffer;headers:Record<string,any>}>((resolve,reject)=>{const request=httpRequest(`http://127.0.0.1:${(server.address() as {port:number}).port}${path}`,{method:options.method??'GET',headers:{...(options.remote?{Host:'library.example.test',Origin:'https://library.example.test'}:{}),...(options.cookie?{Cookie:options.cookie}:{}),...(options.token?{'X-Butler-Token':options.token}:{}),...(body?{'Content-Type':options.bytes?'application/octet-stream':'application/json','Content-Length':body.length}:{}),...(options.name?{'X-File-Name':encodeURIComponent(options.name)}:{})}},response=>{const chunks:Buffer[]=[];response.on('data',chunk=>chunks.push(Buffer.from(chunk)));response.on('end',()=>{const bytes=Buffer.concat(chunks);resolve({status:response.statusCode!,headers:response.headers,bytes,body:response.headers['content-type']?.includes('application/json')?JSON.parse(bytes.toString()):undefined});});response.on('error',reject);});request.on('error',reject);request.end(body);});
 }
 return {root,home,app,access,call,documents,sessionFiles,denied,localUrl:`http://127.0.0.1:${(local.address() as {port:number}).port}`};
}

it('backs up an Android MediaStore photo over the public host listener and resumes without duplicate files',async()=>{
 const {call,access}=await fixture();
 const grant=access.accountGrant({accountId:randomUUID(),sessionId:randomUUID(),deviceName:'MuMu fixture'});
 const auth={remote:true,cookie:'__Host-butler-public='+grant.token};
 const read=async(path:string)=>{
  const response=await call(path,auth);
  expect(response.status,path).toBe(200);
  return response.body;
 };
 const session=await read('/api/files/sync/session');
 expect(session).toMatchObject({protocol:1,csrfToken:grant.session.csrfToken});
 const write=async(path:string,body:object,expected=200)=>{
  const response=await call(path,{...auth,token:session.csrfToken,method:'POST',body});
  expect(response.status,path).toBe(expected);
  return response.body;
 };
 const create={requestId:randomUUID(),deviceId:randomUUID(),deviceSecret:'A'.repeat(43),name:'MuMu 相册',platform:'android',source:'photos',mode:'backup'};
 const binding=await write('/api/files/sync/bindings',create);
 const path='/api/files/sync/bindings/'+binding.id;
 const state=await read(path+'/state');
 expect(state).toMatchObject({rootId:binding.rootId,protocol:1,mode:'backup'});
 // A valid PNG with a large tEXt chunk forces a second upload block.
 const pixel=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGM4AAAAwgDBUl5XUQAAAABJRU5ErkJggg==','base64');
 const text=Buffer.concat([Buffer.from('tEXtComment\0'),Buffer.alloc(SYNC_BLOCK_BYTES,65)]);
 const length=Buffer.alloc(4),crc=Buffer.alloc(4);
 length.writeUInt32BE(text.length-4);crc.writeUInt32BE(crc32(text));
 const photo=Buffer.concat([pixel.subarray(0,-12),length,text,crc,pixel.subarray(-12)]);
 const chunks=[photo.subarray(0,SYNC_BLOCK_BYTES),photo.subarray(SYNC_BLOCK_BYTES)];
 const hash=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
 const manifest={requestId:randomUUID(),path:'照片/42-pixel.png',size:photo.length,sha256:hash(photo),blocks:chunks.map(hash)};
 const upload=path+'/uploads/'+manifest.requestId,commit={requestId:randomUUID()};
 await write(upload+'/commit',commit,404);
 const prepared=await write(path+'/uploads',manifest);
 expect(prepared).toMatchObject({uploadId:manifest.requestId,missing:[0,1]});
 for(const index of prepared.missing as number[]){
  const response=await call(upload+'/blocks/'+index,{...auth,token:session.csrfToken,method:'PUT',bytes:chunks[index]});
  expect(response.status).toBe(200);
 }
 const result=await write(upload+'/commit',commit);
 expect(result).toMatchObject({conflict:false,file:{path:manifest.path,sha256:manifest.sha256,revision:1}});
 expect(await write(upload+'/commit',commit)).toEqual(result);
 expect((await write('/api/files/sync/bindings',create)).id).toBe(binding.id);
 expect(await write(path+'/ack',{generation:state.generation,cursor:state.cursor})).toEqual({accepted:true});
 const next=await read(path+'/state');
 expect(await write(path+'/ack',{generation:next.generation,cursor:next.cursor})).toEqual({accepted:true});
 expect((await read('/api/files/sync')).bindings).toEqual([expect.objectContaining({id:binding.id,lastSyncAt:expect.any(String)})]);
 const roots=await read('/api/files?view=files');
 expect(roots.items).toEqual([expect.objectContaining({id:binding.rootId,name:create.name})]);
 const folders=await read('/api/files?parentId='+binding.rootId);
 expect(folders.items).toEqual([expect.objectContaining({kind:'folder',name:'照片'})]);
 const images=await read('/api/files?parentId='+folders.items[0].id);
 expect(images.items).toEqual([expect.objectContaining({id:result.file.id,name:'42-pixel.png',type:'image'})]);
 expect((await read('/api/files?view=photos')).items).toEqual(images.items);
 const entry='/api/files/'+result.file.id;
 expect(await read(entry+'/preview?revision=1')).toMatchObject({kind:'image',entry:{mime:'image/png'}});
 const downloaded=await call(entry+'/download?revision=1',auth);
 expect(downloaded.status).toBe(200);
 expect(downloaded.bytes.equals(photo)).toBe(true);
});

it('runs the full host-owned upload, rename, trash and restore flow with exact bytes and stable retry identity',async()=>{
 const {call}=await fixture(),id=randomUUID(),bytes=Buffer.from('hello <script> world');
 const uploaded=await call('/api/files/upload?requestId='+id,{method:'POST',bytes,name:'hello.html',token:'fixture-token'});expect(uploaded.status).toBe(201);const file=uploaded.body.items[0] as LibraryEntry;
 expect((await call('/api/files/upload?requestId='+id,{method:'POST',bytes,name:'hello.html',token:'fixture-token'})).body.items[0].id).toBe(file.id);
 expect((await call('/api/files')).body.total).toBe(1);expect((await call(`/api/files/${file.id}/preview?revision=1`)).body).toMatchObject({kind:'text',text:'hello <script> world'});
 const downloaded=await call(`/api/files/${file.id}/download?revision=1`);expect(downloaded.bytes).toEqual(bytes);expect(downloaded.headers['cache-control']).toBe('no-store');expect(downloaded.headers['content-disposition']).toContain('attachment');
 const renamed=await call('/api/files/actions',{method:'POST',token:'fixture-token',body:{action:'rename',requestId:randomUUID(),id:file.id,revision:file.revision,name:'renamed.html'}});expect(renamed.status).toBe(200);expect(renamed.body.items[0].id).toBe(file.id);
 const trashed=await call('/api/files/actions',{method:'POST',token:'fixture-token',body:{action:'trash',requestId:randomUUID(),items:[{id:file.id,revision:2}]}});expect(trashed.status).toBe(200);expect((await call(`/api/files/${file.id}/download?revision=3`)).status).toBe(404);
 expect((await call('/api/files/actions',{method:'POST',token:'fixture-token',body:{action:'restore',requestId:randomUUID(),items:[{id:file.id,revision:3}]}})).status).toBe(200);
 expect((await call(`/api/files/${file.id}/download?revision=4`)).bytes).toEqual(bytes);
});

it('enforces paired-device authentication, CSRF, revocation and the same contracts on direct calls',async()=>{
 const {call,access,app}=await fixture();expect((await call('/api/files',{remote:true})).status).toBe(401);
 const paired=await call('/api/mobile/pair',{remote:true,method:'POST',body:{invite:access.createInvite().token,deviceName:'fixture'}}),cookie=paired.headers['set-cookie'][0].split(';')[0],session=access.getSession(cookie)!;
 const body={action:'mkdir',requestId:randomUUID(),name:'远程文件夹'};
 expect((await call('/api/files/actions',{remote:true,method:'POST',cookie,body})).status).toBe(403);
 expect((await call('/api/files/actions',{remote:true,method:'POST',cookie,token:session.csrfToken,body})).status).toBe(200);
 expect((await call('/api/files',{remote:true,cookie})).body.items[0].name).toBe('远程文件夹');
 const context={accessMode:'local',principal:{computerId:'local',origin:'local',sessionId:'local',preview:false},csrfToken:'fixture-token',signal:new AbortController().signal,assertAuthorized(){}};
 const result=await app.locals.executeRemote(matchRemoteCall('POST','/api/files/actions',{action:'mkdir',requestId:randomUUID(),name:'直连文件夹'}),context);expect(result.status).toBe(200);expect(result.body.items[0].name).toBe('直连文件夹');
 access.revoke(session.id);expect((await call('/api/files',{remote:true,cookie})).status).toBe(401);expect((await call('/api/files/actions',{remote:true,method:'POST',cookie,token:session.csrfToken,body:{...body,requestId:randomUUID()}})).status).toBe(401);
});

it('imports only allowed host sources and recovers a completed import even after the source disappears',async()=>{
 const {call,home,root}=await fixture();
 for(const path of [join(root,'outside.txt'),join(home,'.private','secret.txt'),join(home,'link.txt')])expect((await call('/api/files/import',{method:'POST',token:'fixture-token',body:{requestId:randomUUID(),path}})).status).toBe(403);
 const body={requestId:randomUUID(),path:join(home,'source.txt')},imported=await call('/api/files/import',{method:'POST',token:'fixture-token',body});expect(imported.status).toBe(200);
 await rm(body.path);const retry=await call('/api/files/import',{method:'POST',token:'fixture-token',body});expect(retry.status).toBe(200);expect(retry.body.items[0].id).toBe(imported.body.items[0].id);expect((await call('/api/files')).body.total).toBe(1);
 expect((await call('/api/files/actions',{method:'POST',token:'fixture-token',body:{action:'mkdir',requestId:randomUUID(),name:'../escape'}})).status).toBe(400);
 const sources=await call('/api/files/sources');expect(sources.body.items.find((item:any)=>item.id==='photos').state).toBe('requires-client');
});

it('finalizes resumable binary transfers and recovers their domain receipts, including empty files',async()=>{
 const {app,call}=await fixture(),context={accessMode:'local',principal:{computerId:'local',origin:'local',sessionId:'local',preview:false},csrfToken:'fixture-token',signal:new AbortController().signal,assertAuthorized(){}};
 for(const text of ['分块文件内容','']){
  const bytes=Buffer.from(text),id=randomUUID(),requestId=randomUUID(),sha256=createHash('sha256').update(bytes).digest('hex'),name=text?'分块.txt':'empty.txt';
  const purpose={operation:'files.upload',params:{},query:{requestId,uploadId:id,name,mime:'application/octet-stream',category:'file'}};
  expect((await app.locals.directTransfers.createUpload(context,{id,purpose,name,mime:'application/octet-stream',size:bytes.length,sha256})).state).toBe('uploading');
  if(bytes.length)await app.locals.directTransfers.writeChunk(context,id,0,bytes,sha256);
  const result=await app.locals.directTransfers.completeUpload(context,id);expect(result.status).toBe(201);
  const recovered=await app.locals.directTransfers.status(context,id);expect(recovered.state).toBe('complete');expect(recovered.result).toEqual(result);
  const file=result.body.items[0];expect((await call(`/api/files/${file.id}/download?revision=${file.revision}`)).bytes).toEqual(bytes);
 }
 expect((await call('/api/files')).body.total).toBe(2);
});

it('keeps office originals separate and stages a versioned document in the intended session',async()=>{
 const {call,app,documents}=await fixture(),threadId=randomUUID();
 const store=app.locals.officeDocuments as UwDocuments;
 const original=await store.openBytes(OFFICE_WORKSPACE_ID,Buffer.from('sample'),'采购预算.csv',{convertToPages:false});
 const data=await call('/api/files/sessions?center=office&format=sheet');
 expect(data.status).toBe(200);
 expect(data.body.items).toMatchObject([{documentId:original.id,size:6,threadId:OFFICE_WORKSPACE_ID}]);
 expect((await call('/api/files/sessions?center=sessions')).body.items).toEqual([]);
 expect((await call('/api/files/sessions?center=recent&owner='+threadId)).body.items).toHaveLength(1);
 const item=data.body.items[0],source={kind:'session',id:item.id,version:item.fileVersion};
 const result=await call('/api/files/draft',{method:'POST',token:'fixture-token',body:{requestId:randomUUID(),threadId,source}});
 expect(result.status).toBe(200);expect(result.body.document.threadId).toBe(threadId);
 expect(result.body.document.id).not.toBe(original.id);
 expect((await documents.list(threadId)).items).toEqual([]);
 expect((await store.list(OFFICE_WORKSPACE_ID)).items.map(e=>e.id)).toEqual([original.id]);
 const wrong=await call('/api/files/draft',{method:'POST',token:'fixture-token',body:{requestId:randomUUID(),threadId:OFFICE_WORKSPACE_ID,source}});
 expect(wrong.status).toBe(400);
});

it('adds an exact library version or authorized session file to a draft without joining M or sending',async()=>{
 const {call,documents,denied,access}=await fixture(),threadId=randomUUID(),other=randomUUID();
 const grant=access.accountGrant({accountId:randomUUID(),sessionId:randomUUID(),deviceName:'Workspace fixture'});
 const auth={remote:true,cookie:'__Host-butler-public='+grant.token,token:grant.session.csrfToken};
 const upload=async(name:string,bytes:Buffer,backup=false)=>(await call('/api/files/upload?requestId='+randomUUID()+(backup?'&category=backup':''),{method:'POST',token:'fixture-token',bytes,name})).body.items[0];
 const doc=await upload('行程.txt',Buffer.from('travel')),backup=await upload('收据.txt',Buffer.from('backup'),true);
 const files=await call('/api/files?view=recent&pick=1&format=document',auth);
 expect(files.status).toBe(200);expect(files.body.items.map((f:LibraryEntry)=>f.name)).toEqual([doc.name]);
 const post=(body:object)=>call('/api/files/draft',{...auth,method:'POST',body});
 const attach=(entry:LibraryEntry)=>({requestId:randomUUID(),threadId,source:{kind:'library',id:entry.id,revision:entry.revision}});
 const body=attach(doc);
 expect((await post(attach(backup))).status).toBe(400);
 expect((await post(attach({...doc,revision:2}))).status).toBe(409);
 const ready=await post(body);
 expect(ready.status).toBe(200);expect(ready.body.document).toMatchObject({threadId,name:doc.name});
 expect((await post(body)).body.document.id).toBe(ready.body.document.id);
 expect((await post({...body,threadId:other})).status).toBe(409);
 expect((await documents.list(threadId)).items).toHaveLength(0);
 const catalog=await call('/api/files/sessions?center=sessions&owner='+threadId,auth);
 expect(catalog.status).toBe(200);
 const item=catalog.body.items.find((f:{name:string})=>f.name===doc.name);
 expect(item).toMatchObject({size:6,available:true});expect(item.fileVersion).toBeTruthy();
 const info=await call('/api/files/sessions?inspect='+encodeURIComponent(item.id),auth);
 expect(info.status).toBe(200);
 expect(info.body).toEqual({id:item.id,size:6,fileVersion:item.fileVersion});
 expect((await call('/api/files/sessions?inspect='+encodeURIComponent('/tmp/not-a-registered-file'),auth)).status).toBeGreaterThanOrEqual(400);
 const mark=await call('/api/files/bookmark',{...auth,method:'POST',body:{requestId:randomUUID(),id:item.id,enabled:true}});
 expect(mark.status).toBe(200);
 expect((await call('/api/files/sessions?center=favorites',auth)).body.items).toMatchObject([{favorite:true,id:item.id,inSpace:false}]);
 const copy={requestId:randomUUID(),threadId:other,source:{kind:'session',id:item.id,version:item.fileVersion}};
 expect((await post({...copy,source:{...copy.source,version:'0'.repeat(64)}})).status).toBe(409);
 const result=await post(copy);expect(result.status).toBe(200);
 expect(result.body.document.threadId).toBe(other);expect((await documents.list(other)).items).toHaveLength(0);
 denied.add(threadId);
 expect((await call('/api/files/sessions?center=favorites',auth)).body.items).toEqual([]);
 expect((await post({...copy,requestId:randomUUID()})).status).toBe(403);
 expect((await post(body)).status).toBe(403);
 const photo=await upload('view.png',Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGM4AAAAwgDBUl5XUQAAAABJRU5ErkJggg==','base64'));
 const image=await post({...attach(photo),threadId:other});
 expect(image.status).toBe(200);expect(image.body.attachment).toMatchObject({mimeType:'image/png'});
 expect((await documents.list(other)).items).toHaveLength(0);
});

it('copies a library file into a Session once and respects source-session revocation in the global catalog',async()=>{
 const {call,documents,denied}=await fixture(),thread=randomUUID(),id=randomUUID();
 const upload=await call('/api/files/upload?requestId='+id,{method:'POST',bytes:Buffer.from('work file'),name:'work.txt',token:'fixture-token'}),file=upload.body.items[0],body={requestId:randomUUID(),threadId:thread,revision:1};
 const attached=await call(`/api/files/${file.id}/session`,{method:'POST',token:'fixture-token',body});expect(attached.status).toBe(200);expect(attached.body.threadId).toBe(thread);expect(attached.body.name).toBe('work.txt');
 await call('/api/files/actions',{method:'POST',token:'fixture-token',body:{action:'rename',requestId:randomUUID(),id:file.id,revision:1,name:'renamed.txt'}});
 const retry=await call(`/api/files/${file.id}/session`,{method:'POST',token:'fixture-token',body});expect(retry.status).toBe(200);expect(retry.body.id).toBe(attached.body.id);expect((await documents.list(thread)).items).toHaveLength(1);
 const catalog=await call('/api/files/sessions');expect(catalog.status).toBe(200);const reference=catalog.body.items.find((item:any)=>item.documentId===attached.body.id);expect(reference).toBeDefined();
 denied.add(thread);expect((await call('/api/files/sessions')).body.items).toHaveLength(0);expect((await call('/api/files/session-download?id='+encodeURIComponent(reference.id))).status).toBe(403);
 expect((await call(`/api/files/${file.id}/session`,{method:'POST',token:'fixture-token',body})).status).toBe(403);
});

it('edits the original library workbook over a paired connection, publishes the sync change and restores the same file',async()=>{
 const {call,access,root,localUrl}=await fixture();
 const grant=access.accountGrant({accountId:randomUUID(),sessionId:randomUUID(),deviceName:'R5 fixture'});
 const auth={remote:true,cookie:'__Host-butler-public='+grant.token,token:grant.session.csrfToken};
 const read=async(path:string)=>{const r=await call(path,auth);expect(r.status,path).toBe(200);return r.body;};
 const post=async(path:string,body:object,status=200)=>{
  const r=await call(path,{...auth,method:'POST',body});expect(r.status,path+': '+JSON.stringify(r.body)).toBe(status);return r.body;
 };
 const binding=await post('/api/files/sync/bindings',{requestId:randomUUID(),deviceId:randomUUID(),name:'工作资料',mode:'two-way',source:'folder',platform:'windows'});
 const original=Buffer.from(await blankOfficeFile('excel').arrayBuffer());
 const uploaded=await call(`/api/files/upload?requestId=${randomUUID()}&parentId=${binding.rootId}`,{...auth,method:'POST',name:'报价表.xlsx',bytes:original});
 expect(uploaded.status).toBe(201);
 const {id,revision}=uploaded.body.items[0] as LibraryEntry, file=`/api/files/${id}`;
 const history=await read(file+'/history');
 const credentials={cookie:'',csrfToken:'fixture-token'},source=join(root,'synced');await mkdir(source);
 const peer=await HttpSyncPeer.create(localUrl+'/',credentials,{requestId:randomUUID(),deviceId:randomUUID(),name:'Second desktop',mode:'two-way',source:'folder',platform:'linux',rootId:binding.rootId});
 const desktop=new DesktopFileSync(source,join(root,'sync-state'),new HttpSyncPeer(localUrl+'/',credentials,peer.id));
 await desktop.runOnce();expect(await readFile(join(source,'报价表.xlsx'))).toEqual(original);
 const base=`/api/uw/codex/sessions/${LIBRARY_WORKSPACE_ID}/documents/${id}`;
 const open=await read(base+'?revision='+revision);
 expect(open).toMatchObject({id,threadId:LIBRARY_WORKSPACE_ID,revision,originalKind:'xlsx',name:'报价表.xlsx'});
 const save={revision,requestId:randomUUID(),changes:[{id:'sheet:1:cell:A1',text:'42',valueType:'number'}]};
 const saved=await post(base+'/content',save);
 expect(saved).toMatchObject({id,threadId:LIBRARY_WORKSPACE_ID,revision:revision+1});
 // Losing a reply must neither append another revision nor discard the original save.
 expect(await post(base+'/content',save)).toMatchObject({id,revision:saved.revision});
 expect((await read(file+'/history')).items).toHaveLength(2);
 const bytes=(await call(`${file}/download?revision=${saved.revision}`,auth)).bytes;
 expect(bytes.equals(original)).toBe(false);
 expect((await desktop.runOnce()).downloaded).toBe(1);
 expect(await readFile(join(source,'报价表.xlsx'))).toEqual(bytes);
 const reopened=await read(base+'?revision='+saved.revision);
 const sheet=await read(base+'/content?revision='+reopened.revision);
 expect(sheet.sections[0].blocks).toContainEqual(expect.objectContaining({address:'A1',text:'42'}));
 const restored=await post('/api/files/actions',{action:'restore-version',id,revision:saved.revision,versionId:history.items[0].id,requestId:randomUUID()});
 expect(restored.items).toMatchObject([{id,revision:saved.revision+1}]);
 const restoredRevision=restored.items[0].revision;
 await post(base+'/content',{...save,revision:saved.revision,requestId:randomUUID()},409);
 expect((await call(`${file}/download?revision=${restoredRevision}`,auth)).bytes).toEqual(original);
 await desktop.runOnce();expect(await readFile(join(source,'报价表.xlsx'))).toEqual(original);
 expect((await read('/api/files?parentId='+binding.rootId)).items).toMatchObject([{id,revision:restoredRevision}]);
 expect((await read(base+'/content?revision='+restoredRevision)).sections[0].blocks).not.toContainEqual(expect.objectContaining({address:'A1',text:'42'}));
},60000);

it('publishes the signed ONLYOFFICE result to the original library Word file and rejects a stale native save',async()=>{
 const {root,call,localUrl}=await fixture(),token='fixture-token';
 const bytes=Buffer.from(await blankOfficeFile('word').arrayBuffer());
 const parts=unzipSync(bytes);
 parts['word/document.xml']=strToU8(strFromU8(parts['word/document.xml']).replace('<w:p/>','<w:p><w:r><w:t>Approved report</w:t></w:r></w:p>'));
 const edited=Buffer.from(zipSync(parts));
 const engine=createServer((req,res)=>{
  if(req.url==='/healthcheck')res.end('true');else if(req.url==='/cache/files/edited.docx')res.end(edited);else res.writeHead(404).end();
 });
 await new Promise<void>(done=>engine.listen(0,'127.0.0.1',done));
 cleanups.push(async()=>{engine.closeAllConnections();await new Promise<void>(done=>engine.close(()=>done()));});
 const origin=`http://127.0.0.1:${(engine.address() as {port:number}).port}`,secret=randomUUID();
 await writeFile(join(root,'onlyoffice.json'),JSON.stringify({publicUrl:origin,jwtSecret:secret,callbackBaseUrl:localUrl}),{mode:0o600});
 const upload=await call('/api/files/upload?requestId='+randomUUID(),{method:'POST',name:'报告.docx',bytes,token});
 expect(upload.status).toBe(201);
 const {id,revision}=upload.body.items[0] as LibraryEntry;
 const open=await call('/api/onlyoffice/sessions',{method:'POST',token,body:{threadId:LIBRARY_WORKSPACE_ID,documentId:id,revision,requestId:randomUUID()}});
 expect(open.status,JSON.stringify(open.body)).toBe(200);
 const data={key:open.body.sessionId,status:2,filetype:'docx',url:origin+'/cache/files/edited.docx'};
 const response=await fetch(open.body.config.editorConfig.callbackUrl,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+sign({operation:'callback',payload:data},secret)},body:JSON.stringify(data)});
 expect(await response.json()).toEqual({error:0});
 const target='/api/files/'+id;
 expect((await call(target)).body).toMatchObject({id,name:'报告.docx',revision:revision+1});
 expect((await call(target+'/download?revision='+(revision+1))).bytes).toEqual(edited);
 const native=`/api/uw/codex/sessions/${LIBRARY_WORKSPACE_ID}/documents/${id}/native`;
 expect((await call(`${native}?revision=${revision}&requestId=${randomUUID()}`,{method:'POST',token,bytes,name:'报告.docx'})).status).toBe(409);
 expect((await call(target+'/history')).body.items).toHaveLength(2);
 const nativeSave=`${native}?revision=${revision+1}&requestId=${randomUUID()}`;
 const submit=()=>call(nativeSave,{method:'POST',token,bytes,name:'报告.docx'});
 expect((await submit()).body).toMatchObject({id,revision:revision+2});
 expect((await submit()).body).toMatchObject({id,revision:revision+2});
 expect((await call(target+'/download?revision='+(revision+2))).bytes).toEqual(bytes);
 expect((await call(target+'/history')).body.items).toHaveLength(3);
},60000);

it('saves paired text edits with their encoding, rejects stale drafts, and restores the original bytes',async()=>{
 const {access,call}=await fixture(),grant=access.accountGrant({accountId:randomUUID(),sessionId:randomUUID(),deviceName:'paired editor'});
 const auth={remote:true,cookie:'__Host-butler-public='+grant.token,token:grant.session.csrfToken};
 const original=Buffer.concat([Buffer.from([0xff,0xfe]),Buffer.from('安排\r\n第一项\r\n','utf16le')]);
 const uploaded=await call('/api/files/upload?requestId='+randomUUID(),{...auth,method:'POST',name:'计划.md',bytes:original});
 expect(uploaded.status).toBe(201);
 const [{id,revision}]=uploaded.body.items,file='/api/files/'+id,doc='/api/uw/codex/sessions/'+LIBRARY_WORKSPACE_ID+'/documents/'+id;
 const old=(await call(file+'/history',auth)).body.items[0];
 expect((await call(doc+'/text?revision='+revision,auth)).body).toMatchObject({text:'安排\n第一项\n'});
 const save={requestId:randomUUID(),revision,text:'安排\n已完成\n'};
 const write=(body:object)=>call(doc+'/text',{...auth,method:'POST',body});
 expect((await write(save)).body).toMatchObject({id,revision:revision+1});
 expect((await write(save)).body.revision).toBe(revision+1);
 expect((await write({...save,requestId:randomUUID(),text:'过期内容'})).status).toBe(409);
 expect((await call(file+'/download?revision='+(revision+1),auth)).bytes)
 .toEqual(Buffer.concat([Buffer.from([0xff,0xfe]),Buffer.from('安排\r\n已完成\r\n','utf16le')]));
 expect((await call('/api/files/actions',{...auth,method:'POST',body:{action:'restore-version',requestId:randomUUID(),id,revision:revision+1,versionId:old.id}})).status).toBe(200);
 expect((await call(file+'/download?revision='+(revision+2),auth)).bytes).toEqual(original);
});

it('keeps the same image entry and original format, and declines unsafe disguised image input',async()=>{
 const {call}=await fixture(),token='fixture-token';
 const sharp=(await import('sharp')).default;
 const image=(color:string)=>sharp({create:{width:3,height:2,channels:3,background:color}}).png().toBuffer();
 const original=await image('#ff0000'),edited=await image('#00ff00');
 const upload=async(name:string,bytes:Buffer)=>(await call('/api/files/upload?requestId='+randomUUID(),{method:'POST',token,name,bytes})).body.items[0];
 const {id,revision}=await upload('颜色.png',original),file='/api/files/'+id,document=(id:string)=>'/api/uw/codex/sessions/'+LIBRARY_WORKSPACE_ID+'/documents/'+id;
 const old=(await call(file+'/history')).body.items[0];
 const path=document(id)+'/native?revision='+revision+'&requestId='+randomUUID();
 const save=()=>call(path,{method:'POST',token,name:'颜色.png',bytes:edited});
 expect((await save()).body).toMatchObject({id,revision:revision+1});
 expect((await save()).body.revision).toBe(revision+1);
 const next=(await call(file+'/download?revision='+(revision+1))).bytes;
 expect((await sharp(next).metadata()).format).toBe('png');
 expect((await sharp(next).removeAlpha().raw().toBuffer()).subarray(0,3)).toEqual(Buffer.from([0,255,0]));
 expect((await call('/api/files/actions',{method:'POST',token,body:{action:'restore-version',requestId:randomUUID(),id,revision:revision+1,versionId:old.id}})).status).toBe(200);
 expect((await call(file+'/download?revision='+(revision+2))).bytes).toEqual(original);
 const fake=await upload('伪装.png',Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="3" height="2"></svg>'));
 expect((await call(document(fake.id))).status).toBe(415);
 expect((await call('/api/files/'+fake.id+'/history')).body.items).toHaveLength(1);
});

it('reuses same-session files, copies external versions and rejects stale or revoked Mspace sources',async()=>{
 const {call,documents,denied}=await fixture(),threadId=randomUUID(),other=randomUUID();
 const local=await documents.attachBytes(threadId,Buffer.from('same'),'当前.csv',{convertToPages:false});
 const own='/api/files/sessions?center=sessions&projectOf='+threadId;
 const external=await documents.openBytes(other,Buffer.from('other'),'外部.csv',{convertToPages:false});
 const project=(await call(own)).body;
 expect(project.projectOf).toBe(threadId);
 expect(project.items.map((item:{documentId:string})=>item.documentId)).toEqual([local.id]);
 const prepare=(item:{id:string;fileVersion:string})=>({threadId,requestId:randomUUID(),source:{kind:'session',id:item.id,version:item.fileVersion}});
 const join=(body:object)=>call('/api/files/space',{method:'POST',token:'fixture-token',body});
 const same=prepare(project.items[0]);
 expect((await join(same)).body.document.id).toBe(local.id);
 const replay=await join(same);expect(replay.status,JSON.stringify(replay.body)).toBe(200);expect(replay.body.document.id).toBe(local.id);
 const files=(await call('/api/files/sessions?center=sessions&owner='+other)).body;
 const copy=prepare(files.items[0]);
 expect((await join({...copy,source:{...copy.source,version:'0'.repeat(64)}})).status).toBe(409);
 const added=(await join(copy)).body.document;
 expect(added.threadId).toBe(threadId);expect(added.id).not.toBe(external.id);
 expect((await join(copy)).body.document.id).toBe(added.id);
 expect((await documents.list(threadId)).items).toHaveLength(2);
 denied.add(other);
 expect((await join(copy)).status).toBe(403);
 expect((await call('/api/files/sessions?center=sessions&projectOf='+other)).status).toBe(403);
 expect((await documents.list(threadId)).items).toHaveLength(2);
});

it('filters agent work before counting and pagination, preserving attachments and user choices',async()=>{
 const {root,home,documents,call,denied}=await fixture(),threadId=randomUUID(),other=randomUUID();
 await documents.attachBytes(threadId,Buffer.from('user'),'user.py',{convertToPages:false});
 const directory=join(root,'file-manager.json.sources');
 const refs=Array.from({length:66},(_,i)=>{
  const name=i===0?'deliver.pdf':'work-'+i+'.pdf';
  return {name,sourcePath:join(home,name),kind:'file',available:true,delivered:i===0,updatedAt:new Date(i*1000).toISOString()};
 });
 await Promise.all(refs.map(f=>writeFile(f.sourcePath,'file')));
 await writeFileReferences(directory,threadId,refs,true);
 await writeFileReferences(directory,other,[refs[0]],true);
 const base='/api/files/sessions?center=sessions&owner='+threadId;
 const page=(await call(base+'&picker=normal')).body;
 expect(page).toMatchObject({total:2,nextOffset:null,processCount:65,picker:'normal'});
 expect(page.items.map((i:{name:string})=>i.name).sort()).toEqual(['deliver.pdf','user.py']);
 expect(page.sessions.find((s:{threadId:string})=>s.threadId===threadId).count).toBe(2);
 expect((await call(base+'&picker=normal&q=work-')).body).toMatchObject({total:0,items:[],processCount:65});
 const expanded=(await call(base+'&picker=all')).body;
 expect(expanded).toMatchObject({total:67,nextOffset:60});
 expect(expanded.items[2].processFile).toBe(true);
 expect((await call(base+'&picker=all&offset=60')).body.items).toHaveLength(7);
 expect((await call(base)).body.total).toBe(67);
 const id=expanded.items[2].id;
 expect((await call('/api/files/bookmark',{method:'POST',token:'fixture-token',body:{requestId:randomUUID(),id,enabled:true}})).status).toBe(200);
 expect((await call(base+'&picker=normal')).body.items).toContainEqual(expect.objectContaining({id,favorite:true}));
 denied.add(other);
 expect((await call('/api/files/sessions?center=search&picker=normal&q=deliver')).body.total).toBe(1);
});

it('orders M Space recents by explicit visits across sessions, never by modification, background download or readback',async()=>{
 const {call,documents,denied}=await fixture(),first=randomUUID(),second=randomUUID();
 const a=await documents.openBytes(first,Buffer.from('a'),'a.txt',{convertToPages:false});
 const b=await documents.openBytes(second,Buffer.from('b'),'b.txt',{convertToPages:false});
 const aid='saved:'+first+':'+a.id,bid='saved:'+second+':'+b.id;
 const latest=async()=>((await call('/api/files/sessions?center=recent&picker=normal')).body.items as {id:string}[]).map(f=>f.id);
 const mark=(id:string,requestId=randomUUID())=>call('/api/files/used',{method:'POST',token:'fixture-token',body:{requestId,id}});
 expect((await call('/api/files/session-download?id='+aid)).status).toBe(200);
 expect(await latest()).toEqual([]);
 const request=randomUUID();
 expect((await mark(bid,request)).status).toBe(200);
 expect((await mark(aid)).status).toBe(200);
 expect((await mark(bid,request)).status).toBe(200);
 expect(await latest()).toEqual([aid,bid]);
 await documents.openBytes(second,Buffer.from('c'),'c.txt',{convertToPages:false});
 expect(await latest()).toEqual([aid,bid]);
 denied.add(second);
 expect((await mark(bid)).status).toBe(403);
 expect(await latest()).toEqual([aid]);
});

it('preserves favorites and recent use when an assistant link becomes an attachment and then joins M Space',async()=>{
 const {call,documents,sessionFiles,root,denied}=await fixture(),thread=randomUUID(),other=randomUUID();
 const name='report.txt',path=join((await sessionFiles.scope(thread)).directory,name);
 await writeFile(path,'report');
 const ref={name,sourcePath:path,kind:'file',available:true,delivered:true};
 for(const id of [thread,other])await writeFileReferences(join(root,'file-manager.json.sources'),id,[ref],true);
 const list=async(center:string)=>(await call('/api/files/sessions?picker=normal&center='+center)).body.items;
 const mark=async(id:string,enabled?:boolean)=>{
  const action=enabled===undefined?'used':'bookmark';
  expect((await call('/api/files/'+action,{method:'POST',token:'fixture-token',body:{requestId:randomUUID(),id,enabled}})).status).toBe(200);
 };
 const link=(await list('sessions')).find((f:{threadId:string})=>f.threadId===thread);
 await mark(link.id,true);await mark(link.id);
 const admitted=await sessionFiles.admitPath(thread,path,{requestId:randomUUID(),purpose:'file'});
 const attachment='session:'+thread+':'+admitted.id;
 expect(await list('favorites')).toMatchObject([{id:attachment}]);
 expect(await list('recent')).toMatchObject([{id:attachment}]);
 await mark(attachment);
 expect(await list('favorites')).toMatchObject([{id:attachment}]);
 await mark(attachment,false);
 expect(await list('favorites')).toEqual([]);
 await mark(attachment,true);
 const doc=await documents.enroll(thread,admitted.id,randomUUID()),saved='saved:'+thread+':'+doc.id;
 expect(await list('favorites')).toMatchObject([{id:saved}]);
 expect((await call('/api/files/sessions?center=sessions&picker=normal&mspace=1')).body.items).toMatchObject([{id:saved,favorite:true}]);
 await mark(saved);
 expect(await list('recent')).toMatchObject([{id:saved,favorite:true}]);
 await mark(saved,false);await mark(saved);
 expect(await list('favorites')).toEqual([]);
 denied.add(thread);
 expect(await list('recent')).toEqual([]);
});

it('projects prior collection keys onto admitted files without rewriting settings or undoing manual removal',async()=>{
 const {call,documents,sessionFiles,root}=await fixture(),thread=randomUUID();
 const name='plans.txt',path=join((await sessionFiles.scope(thread)).directory,name);
 await writeFile(path,'plans');
 await writeFileReferences(join(root,'file-manager.json.sources'),thread,[{name,sourcePath:path,kind:'file',available:true,delivered:true}],true);
 const endpoint='/api/files/sessions?center=sessions&picker=normal&owner='+thread;
 const initial=(await call(endpoint)).body,prior=initial.items[0].key;
 const manual={id:randomUUID(),name:'Manual',mode:'manual',keywords:[],directory:'',app:'',type:'all',included:[prior],excluded:[]};
 const rules={...manual,id:randomUUID(),name:'Rules',mode:'rules',keywords:['plans'],included:[],excluded:[prior]};
 const save=async(body:object)=>expect((await call('/api/uw/codex/sessions/'+thread+'/documents/manager/settings',{method:'POST',token:'fixture-token',body})).status).toBe(200);
 await save({...initial.settings,collections:[manual,rules]});
 const stored=()=>readFile(join(root,'file-manager.json'),'utf8'),before=await stored();
 const file=await sessionFiles.admitPath(thread,path,{requestId:randomUUID(),purpose:'file'});
 const current=(await call(endpoint)).body.items[0].key;
 expect(current).not.toBe(prior);
 const list=async(id:string)=>(await call(endpoint+'&collection='+id)).body;
 expect((await list(manual.id)).items).toMatchObject([{key:current}]);
 expect((await list(rules.id)).items).toEqual([]);
 await documents.enroll(thread,file.id,randomUUID());
 const page=await list(manual.id);
 expect(page.items).toMatchObject([{key:current,inSpace:true}]);
 expect((await call(endpoint+'&mspace=1&collection='+manual.id)).body.items).toMatchObject([{key:current}]);
 expect(page.settings.collections).toMatchObject([{included:[current]},{excluded:[current]}]);
 expect(await stored()).toBe(before);
 await save({...page.settings,collections:[{...manual,included:[prior,current]},{...rules,excluded:[prior,current]}]});
 const next=(await list(manual.id)).settings;
 expect(next.collections).toMatchObject([{included:[current]},{excluded:[current]}]);
 next.collections[0].included=[];
 await save(next);
 expect((await list(manual.id)).items).toEqual([]);
});

it('intersects M Space origin, project and owner filters before counting combined views',async()=>{
 const {call,documents,app,denied}=await fixture(),thread=randomUUID(),other=randomUUID();
 const office=app.locals.officeDocuments as UwDocuments;
 for(const id of [thread,other,OFFICE_WORKSPACE_ID]){
  const doc=await (id===OFFICE_WORKSPACE_ID?office:documents).openBytes(id,Buffer.from('origin'),'note.txt',{convertToPages:false});
  for(const action of ['used','bookmark']){
   const body={requestId:randomUUID(),id:'saved:'+id+':'+doc.id,...(action==='bookmark'?{enabled:true}:{})};
   expect((await call('/api/files/'+action,{method:'POST',token:'fixture-token',body})).status).toBe(200);
  }
 }
 for(const center of ['recent','favorites','search']){
  const url='/api/files/sessions?center='+center;
  const query=async(params:string)=>(await call(url+'&picker=normal&'+params)).body;
  expect(await query('fileOrigin=office')).toMatchObject({total:1,items:[{threadId:OFFICE_WORKSPACE_ID}],sessions:[]});
  expect(await query('fileOrigin=sessions')).toMatchObject({total:2});
  expect(await query('fileOrigin=sessions&owner='+other)).toMatchObject({total:1,items:[{threadId:other}]});
  expect(await query('fileOrigin=sessions&projectOf='+thread)).toMatchObject({total:1,projectOf:thread,items:[{threadId:thread}]});
  for(const fields of ['fileOrigin=sessions','picker=normal','picker=normal&fileOrigin=office','picker=normal&fileOrigin=sessions&owner='+thread]){
   expect((await call(url+'&'+fields+'&projectOf='+thread)).status).toBe(400);
  }
 }
 const current='/api/files/sessions?center=sessions&picker=normal&owner='+thread;
 expect((await call(current)).body.sessions).toHaveLength(2);
 expect((await call(current+'&fileOrigin=sessions')).body.sessions).toMatchObject([{threadId:thread}]);
 denied.add(thread);
 expect((await call('/api/files/sessions?center=search&picker=normal&fileOrigin=sessions&projectOf='+thread)).status).toBe(403);
});

it('keeps library visits separate from sync and shares one manual classification with M Space',async()=>{
 const {call,documents}=await fixture(),threadId=randomUUID(),token='fixture-token';
 const lib='/api/files?view=recent&picker=normal&pick=1';
 const upload=await call('/api/files/upload?requestId='+randomUUID(),{method:'POST',token,bytes:Buffer.from('example'),name:'plan.csv'});
 const {id}=upload.body.items[0];
 await call('/api/files/'+id+'/preview?revision=1');
 expect((await call(lib)).body.items).toEqual([]);
 expect((await call('/api/files/used',{method:'POST',token,body:{requestId:randomUUID(),id}})).status).toBe(200);
 const recent=(await call(lib)).body.items;
 expect(recent).toHaveLength(1);
 expect(recent[0].collectionKey).toMatch(/^[0-9a-f]{64}$/);
 await documents.attachBytes(threadId,Buffer.from('schedule'),'schedule.csv',{convertToPages:false});
 const url='/api/files/sessions?center=sessions&picker=normal&owner='+threadId;
 const {items,settings}=(await call(url)).body;
 const collection={id:randomUUID(),mode:'manual',name:'Plans',keywords:[],directory:'',app:'',type:'all',included:[items[0].key,recent[0].collectionKey],excluded:[]};
 const saved=await call('/api/uw/codex/sessions/'+threadId+'/documents/manager/settings',{method:'POST',token,body:{...settings,collections:[collection]}});
 expect(saved.status).toBe(200);
 expect((await call(url+'&collection='+collection.id)).body.total).toBe(1);
 expect((await call(lib+'&collection='+collection.id)).body.total).toBe(1);
 expect((await call(lib+'&collection='+randomUUID())).status).toBe(404);
});
