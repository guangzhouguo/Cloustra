import {expect,it} from 'vitest';
import {createHash,randomUUID} from 'node:crypto';
import {createServer,request as httpRequest,type Server} from 'node:http';
import {readFile,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
import {createApp} from '../src/server/app';
import {Store} from '../src/server/store';
import {CodexAdapter} from '../src/server/adapters/codex';
import {PublicAccess} from '../src/server/public-access';
import {createPublicServer} from '../src/server/public-routes';
import {UwDocuments} from '../src/server/uw/documents';
import {OFFICE_WORKSPACE_ID} from '../src/shared/office-workspace';
import {fixturePython} from './helpers/python';
import {privateTemp} from './helpers/private-temp';
import {closeTestApp} from './helpers/close-app';
import {matchRemoteCall} from '../src/shared/remote/registry';

it('recovers a finished Office upload after a lost response without entering a session or creating a second document',async()=>{
 const root=privateTemp(join(tmpdir(),'office-receipt-')),store=new Store(join(root,'state.sqlite'));
 let sessionChecks=0;
 const documents=new UwDocuments({directory:join(root,'session-documents'),python:fixturePython,assertThread:async()=>{sessionChecks++;throw Error('No agent session');}});
 const app=createApp({store,dataDir:root,projectRoot:process.cwd(),uwDocuments:documents,adapter:new CodexAdapter({codexHome:join(root,'empty')}),token:'office-fixture-token',credentialConfigured:false,runtime:{send:async()=>{throw Error('No model');},stop:async()=>{},close:async()=>{}}});
 try{
  const transfers=app.locals.directTransfers,bytes=Buffer.from('独立文档'),sha256=createHash('sha256').update(bytes).digest('hex'),id=randomUUID();
  const context={accessMode:'local',principal:{computerId:'local',origin:'local',sessionId:'local',preview:false},csrfToken:'office-fixture-token',signal:new AbortController().signal,assertAuthorized(){}};
  const purpose={operation:'documents.postCodexSessionsByThreadIdDocumentsUpload',params:{threadId:OFFICE_WORKSPACE_ID},query:{},requestId:randomUUID()};
  await transfers.createUpload(context,{id,purpose,name:'note.txt',mime:'text/plain',size:bytes.length,sha256});
  await transfers.writeChunk(context,id,0,bytes,sha256);
  const first=await transfers.completeUpload(context,id);
  expect(first).toMatchObject({status:200,body:{threadId:OFFICE_WORKSPACE_ID,revision:0}});
  expect((await transfers.status(context,id)).result).toEqual(first);
  expect(await transfers.completeUpload(context,id)).toEqual(first);
  expect((await app.locals.officeDocuments.list(OFFICE_WORKSPACE_ID)).items).toHaveLength(1);
  expect(sessionChecks).toBe(0);
 }finally{
  await closeTestApp(app);await app.locals.officeDocuments.close();await documents.close();store.close();
  await rm(root,{recursive:true,force:true,maxRetries:3});
 }
},60000);

it('opens independent documents through the production factory with pairing, CSRF, revocation and persistent ownership',async()=>{
 const root=privateTemp(join(tmpdir(),'office-independent-http-')),path=join(root,'book.xlsx');
 execFileSync(fixturePython,['-c','from openpyxl import Workbook\nimport sys\nw=Workbook();w.active["A1"]="独立文件";w.active.print_area="A1:D10";w.save(sys.argv[1])',path]);const original=await readFile(path);
 let sessionChecks=0;const documents=new UwDocuments({directory:join(root,'session-documents'),python:process.env.BUTLER_TEST_PYTHON??resolve('.local/pdf-editor-venv/bin/python'),assertThread:async()=>{sessionChecks++;throw Object.assign(Error('没有会话'),{status:404});}}),store=new Store(join(root,'state.sqlite')),access=new PublicAccess({dataDir:root,origin:'https://office.example.test'});
 const app=createApp({store,dataDir:root,projectRoot:process.cwd(),uwDocuments:documents,adapter:new CodexAdapter({codexHome:join(root,'empty')}),publicAccess:access,token:'office-fixture-token',credentialConfigured:false,runtime:{send:async()=>{throw Error('No model');},stop:async()=>{},close:async()=>{}}});
 const local=createServer(app),remote=createPublicServer(app),servers=[local,remote];for(const server of servers)await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));
 const base=`/api/uw/codex/sessions/${OFFICE_WORKSPACE_ID}/documents`;
 const call=(server:Server,path:string,options:{method?:string;body?:unknown;cookie?:string;token?:string}={})=>new Promise<{status:number;body:any;headers:Record<string,any>}>((accept,reject)=>{
  const body=options.body===undefined?undefined:Buffer.from(JSON.stringify(options.body));const req=httpRequest(`http://127.0.0.1:${(server.address() as {port:number}).port}${path}`,{method:options.method??'GET',headers:{...(server===remote?{Host:'office.example.test',Origin:'https://office.example.test'}:{}),...(options.cookie?{Cookie:options.cookie}:{}),...(options.token?{'X-Butler-Token':options.token}:{}),...(body?{'Content-Type':'application/json','Content-Length':body.length}:{})}},res=>{const chunks:Buffer[]=[];res.on('data',chunk=>chunks.push(chunk));res.on('end',()=>{const text=Buffer.concat(chunks).toString();let parsed;try{parsed=JSON.parse(text);}catch{parsed=text;}accept({status:res.statusCode!,body:parsed,headers:res.headers});});});req.on('error',reject);req.end(body);
 });
 try{
  expect((await call(remote,base)).status).toBe(401);expect((await call(local,base)).body.items).toEqual([]);
  const paired=await call(remote,'/api/mobile/pair',{method:'POST',body:{invite:access.createInvite().token,deviceName:'office-test'}}),cookie=paired.headers['set-cookie'][0].split(';')[0],session=access.getSession(cookie)!;
  expect((await call(remote,base+'/open',{method:'POST',cookie,body:{path}})).status).toBe(403);
  const opened=await call(remote,base+'/open',{method:'POST',cookie,token:session.csrfToken,body:{path}});expect(opened.status).toBe(200);expect(opened.body).toMatchObject({threadId:OFFICE_WORKSPACE_ID,originalKind:'xlsx'});expect(sessionChecks).toBe(0);
  const id=opened.body.id;const replacement=documents.createOfficeStore();try{expect((await replacement.get(OFFICE_WORKSPACE_ID,id)).id).toBe(id);}finally{await replacement.close();}
  const direct=await app.locals.executeRemote(matchRemoteCall('GET',base+'/'+id),{accessMode:'local',principal:{computerId:'local',origin:'local',sessionId:'local',preview:false},csrfToken:'office-fixture-token',signal:new AbortController().signal,assertAuthorized(){}});expect(direct.status).toBe(200);expect(direct.body.id).toBe(id);
  expect((await call(remote,base+'/'+id+'/content?revision=0',{cookie})).status).toBe(200);expect(await readFile(path)).toEqual(original);
  expect((await call(local,`/api/uw/codex/sessions/11111111-1111-4111-8111-111111111111/documents/${id}`)).status).toBe(404);
  access.revoke(session.id);expect([401,403]).toContain((await call(remote,base+'/'+id,{cookie})).status);expect((await call(local,base+'/'+id)).status).toBe(200);
 }finally{for(const server of servers){server.closeAllConnections();await new Promise<void>(done=>server.close(()=>done()));}await closeTestApp(app);await app.locals.officeDocuments.close();await documents.close();store.close();await rm(root,{recursive:true,force:true,maxRetries:3});}
},process.platform==='win32'?120000:45000);
