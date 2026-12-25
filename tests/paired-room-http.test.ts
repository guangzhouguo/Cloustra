import {openTestModel} from './model-service-fixture.js';
import {request as httpRequest,createServer,type Server} from 'node:http';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach,expect,it,vi} from 'vitest';
import {createApp} from '../src/server/app';
import {Store} from '../src/server/store';
import {WorkspaceStore} from '../src/server/agent-workspace';
import {CodexAdapter} from '../src/server/adapters/codex';
import {PublicAccess} from '../src/server/public-access';
import {createPublicServer} from '../src/server/public-routes';
import {CodexServerService} from '../src/server/agent-workbench/service';
import {CodexServerStore} from '../src/server/agent-workbench/store';
import type {ServerRpc} from '../src/server/agent-workbench/connection';
import type {SessionDetail} from '../src/shared/types';
import {UwDocuments} from '../src/server/uw/documents';

const owner=randomUUID(),source=randomUUID(),target=randomUUID(),native=randomUUID(),outside=randomUUID();
const origin='https://rooms.invalid',basePath='/computers/'+target,identity={ownerAccountId:owner,sourceHostId:source,targetHostId:target,sourcePairingHash:'a'.repeat(64)};
const cleanups:Array<()=>void|Promise<void>>=[];
afterEach(async()=>{for(const close of cleanups.splice(0).reverse())await close();});
async function fixture(withMain=false){
 const dir=mkdtempSync(join(tmpdir(),'paired-room-http-')),store=new Store(join(dir,'store.sqlite')),workspace=new WorkspaceStore(join(dir,'workspace.sqlite'));
 writeFileSync(join(dir,'cloud-inbox.json'),JSON.stringify({origin,basePath,secret:'s'.repeat(43)}),{mode:0o600});
 mkdirSync(join(dir,'dist/client/assets'),{recursive:true});writeFileSync(join(dir,'dist/client/office.html'),'<html>Office fixture</html>');writeFileSync(join(dir,'dist/client/assets/fixture.js'),'export const fixture=true;');
 writeFileSync(join(dir,'room.png'),Buffer.from('iVBORw0KGgoAAAANSUhEUgAAADAAAAAgCAIAAADbtmxLAAAAYUlEQVR4nN3QUQ2AMADE0NIgZhImHBGTgwT++V5CwxPQXO64x2CHeW3JIDESIzESIzESIzESIzESIzESIzESIzHnZG0JLeY/H5IYiZEYiZEYiZEYiZEYiZEYEYvx7w9gBXfQRuuAEzDAAAAABJRU5ErkJggg==','base64'));
 const room=workspace.createProjectDraft(randomUUID(),'Shared room',[join(dir,'room')],true);workspace.publishProject(room.id);
 const privateRoom=workspace.createProjectDraft(randomUUID(),'Private project',[join(dir,'private')]);workspace.publishProject(privateRoom.id);
 const member=workspace.createSessionDraft(randomUUID(),room.id,'Original',room.roots[0]);workspace.bindSession(member.id,native);workspace.publishSession(member.id);
 const modern=workspace.createSessionDraft(randomUUID(),room.id,'Server',room.roots[0]);workspace.bindServerSession(modern.id);workspace.publishSession(modern.id);
 const hidden=workspace.createSessionDraft(randomUUID(),privateRoom.id,'Private session',privateRoom.roots[0]);workspace.bindSession(hidden.id,outside);workspace.publishSession(hidden.id);
 let waitRead:(()=>Promise<void>)|undefined,waitSend:(()=>Promise<void>)|undefined,dispatched=0;
 const detail=(id:string):SessionDetail=>({session:{id,provider:'codex',title:id===outside?'PRIVATE SESSION':'Room conversation',cwd:room.roots[0],model:null,updatedAt:'2026-11-18T00:00:00.000Z',archived:false,state:'idle',stateSource:'fixture',capabilities:{read:true,send:true,interrupt:true}},items:[],totalItems:0,coverage:'complete',coverageNote:'',observedAt:'now',usage:{contextWindow:null,contextUsed:null,lastInputTokens:null,lastOutputTokens:null,cumulativeTokens:null,observedAt:null,source:'fixture',note:''}});
 const adapter=new CodexAdapter({codexHome:join(dir,'empty')});vi.spyOn(adapter,'read').mockImplementation(async id=>{await waitRead?.();return detail(id);});
 const documents=new UwDocuments({directory:join(dir,'documents')});
 const serverSession=(id:string)=>({...workspace.getSession(id),id,state:'idle',messages:[],pending:[],turnId:null,model:'gpt-test',effort:'medium',error:'',updatedAt:'now'});
 const send=vi.fn(async(id:string,_body:unknown,guard?:()=>Promise<unknown>)=>{await waitSend?.();await guard?.();dispatched++;return serverSession(id);});
 const catalog={connected:true,account:'chatgpt',models:[{id:'private-model'}],error:''};
 const codexServer={deliveries:()=>[],hasSession:(id:string)=>id===modern.id,directory:()=>({catalog,capabilities:{collaboration:1},projects:[{id:room.id,name:'Shared room'},{id:privateRoom.id,name:'PRIVATE'}],sessions:[{...workspace.getSession(modern.id)!,state:'idle',model:'gpt-test'}]}),session:serverSession,catalogSession:(id:string)=>({summary:detail(id).session,pendingInteractionCount:0}),fileDetail:detail,sendRequest:send,sendDocument:send} as unknown as CodexServerService;
 const access=new PublicAccess({dataDir:dir,origin,basePath});const grant=access.pairedRoomGrant({...identity,deviceName:'Source phone'}),cookie='__Host-butler-paired-room='+grant.token,session=access.getPairedRoomSession(cookie)!;
 const modelService=withMain?await openTestModel({dataDir:dir,legacyModel:'deepseek-flash',readLegacyKey:async()=> 'SYNTHETIC_KEY'}):undefined;
 const app=createApp({store,workspace,adapter,codexServer,uwDocuments:documents,modelService,publicAccess:access,projectRoot:dir,dataDir:dir,token:'local-fixture',credentialConfigured:false,runtime:{send:async()=>{throw Error('unused');},stop:async()=>{},close:async()=>{}}});
 const server=createPublicServer(app),local=createServer(app);
 for(const listener of [server,local])await new Promise<void>(resolve=>listener.listen(0,'127.0.0.1',resolve));
 const url=(listener:Server)=>`http://127.0.0.1:${(listener.address() as {port:number}).port}`;
 cleanups.push(async()=>{for(const listener of [server,local]){listener.closeAllConnections();await new Promise<void>(r=>listener.close(()=>r()));}await app.locals.closeRoomCoordinator();await app.locals.closeSocialAgent?.();app.locals.closeBrainMessages?.();modelService?.close();app.locals.closeUploadTransfers();app.locals.closeWebSpaces();app.locals.closeMspaceShares();app.locals.closeSponsoredAgents();workspace.close();store.close();rmSync(dir,{recursive:true,force:true});});
 const request=(path:string,body?:unknown,extra:Record<string,string>={},localRequest=false)=>new Promise<{status:number;body:any;text:string}>((resolve,reject)=>{
  const req=httpRequest(url(localRequest?local:server)+path,{method:body===undefined?'GET':'POST',headers:{Host:localRequest?'127.0.0.1:'+((local.address() as {port:number}).port):'rooms.invalid',...localRequest?{}:{Origin:origin},Cookie:cookie,'X-Butler-Token':session.csrfToken,'Content-Type':'application/json',...extra}},res=>{let text='';res.setEncoding('utf8');res.on('data',chunk=>text+=chunk);res.on('end',()=>{let body:any;try{body=JSON.parse(text);}catch{}resolve({status:res.statusCode!,body,text});});});req.on('error',reject);req.end(body===undefined?undefined:JSON.stringify(body));
  });
 return {access,workspace,room,privateRoom,member,modern,hidden,adapter,send,request,session,cookie,documents,detail,imagePath:join(dir,'room.png'),waitRead:(fn:()=>Promise<void>)=>{waitRead=fn;},waitSend:(fn:()=>Promise<void>)=>{waitSend=fn;},dispatched:()=>dispatched};
}

it('runs a scoped iframe bootstrap and filters real workspace data on the public listener',async()=>{
 const f=await fixture();
 expect((await f.request('/api/mobile/access')).body).toMatchObject({mode:'public',paired:true,scope:'collaboration-rooms'});
 const boot=await f.request('/api/bootstrap?pages=true');expect(boot.status).toBe(200);expect(boot.body.csrfToken).toBe(f.session.csrfToken);expect(boot.body.messages).toEqual([]);expect(boot.body.system.appRoot).toBe('');
 const directory=await f.request('/api/workspace/directory');expect(directory.status,directory.text).toBe(200);expect(directory.body.projects.map((p:any)=>p.id)).toEqual([f.room.id]);expect(directory.text).not.toContain('Private');
 const modern=await f.request('/api/codex-server');expect(modern.status).toBe(200);expect(modern.text).not.toContain('private-model');
 expect((await f.request('/office.html')).status).toBe(200);expect((await f.request('/assets/fixture.js')).status).toBe(200);
});

it('uses the room membership guard for the real managed main without ordinary account authority',async()=>{
 const f=await fixture(true);
 const main=await f.request(`/api/workspace/projects/${f.room.id}/main`,{}, {'X-Butler-Request-Id':randomUUID()});expect(main.status,main.text).toBe(200);expect(main.body.agent).toBe('deepseek');
 expect((await f.request(`/api/workspace/sessions/${main.body.id}/coordination`)).status).toBe(200);
 f.access.revokePairedRoomGrant(identity);expect((await f.request(`/api/workspace/sessions/${main.body.id}/coordination`)).status).toBe(403);
});

it('traverses real directory continuation pages without leaking private rows or losing member rows',async()=>{
 const f=await fixture(),ids=new Set([f.member.id,f.modern.id]);
 for(let i=0;i<115;i++){const s=f.workspace.createSessionDraft(randomUUID(),i%2?f.privateRoom.id:f.room.id,'Page '+i,f.room.roots[0]);f.workspace.publishSession(s.id);if(i%2===0)ids.add(s.id);}
 const seen=new Set<string>();let cursor:string|null=null,pages=0;
 do{const r=await f.request('/api/workspace/directory?pages=true'+(cursor?'&cursor='+encodeURIComponent(cursor):''));expect(r.status,r.text).toBe(200);for(const row of r.body.sessions){expect(row.projectId).toBe(f.room.id);seen.add(row.id);}expect(r.body.page.totalSessions).toBe(ids.size);cursor=r.body.page.nextCursor;pages++;}while(cursor&&pages<5);
 expect(pages).toBeGreaterThan(1);expect(seen).toEqual(ids);
});

it('reads, creates and previews only documents owned by member sessions',async()=>{
 const f=await fixture(),root=`/api/uw/codex/sessions/${native}/documents`;
 const created=await f.request(root+'/text/create',{requestId:randomUUID(),name:'room.txt',text:'room file'});expect(created.status,created.text).toBe(200);const doc=created.body;
 expect((await f.request(root+'/'+doc.id+'/download')).text).toBe('room file');
 expect((await f.request(`/api/uw/codex/sessions/${f.modern.id}/documents/${doc.id}/download`)).status).toBe(404);
 const hidden=await f.documents.createText(outside,{requestId:randomUUID(),name:'private.txt',text:'PRIVATE FILE'});
 expect((await f.request(root+'/'+hidden.id+'/download')).status).toBe(404);
 const catalog=await f.request(root+'/manager?scope=session&offset=0');expect(catalog.status,catalog.text).toBe(200);expect(catalog.text).not.toContain('PRIVATE');expect(catalog.body.settings.collections).toEqual([]);
 const resolved=await f.request(root+'/resolve',{url:doc.downloadUrl});expect(resolved.status,resolved.text).toBe(200);
});

it('serves only receiver-bound history image tokens and revokes them with room membership',async()=>{
 const f=await fixture();vi.mocked(f.adapter.read).mockImplementation(async id=>({...f.detail(id),items:[{id:'item',role:'user',kind:'userMessage',text:'image',timestamp:null,imageSources:[{id:'image',name:'room.png',path:f.imagePath}]}]}));
 let url='';await vi.waitFor(async()=>{const detail=await f.request(`/api/apps/codex/sessions/${native}`);url=detail.body.items[0].images[0].url;expect(url).toMatch(/^\/api\/session-images\//);});
 expect((await f.request(url)).status).toBe(200);
 const ordinary=f.access.pair(f.access.createInvite().token,'Owner');let hiddenUrl='';
 await vi.waitFor(async()=>{const hidden=await f.request(`/api/apps/codex/sessions/${outside}`,undefined,{Cookie:'__Host-butler-public='+ordinary.token});hiddenUrl=hidden.body.items[0].images[0].url;expect(hiddenUrl).toMatch(/^\/api\/session-images\//);});
 expect((await f.request(hiddenUrl)).status).toBe(403);
 f.workspace.removeProject(f.room.id);expect((await f.request(url)).status).toBe(403);
});

it('keeps real original/Server routes usable with CSRF and denies unrelated target access before handlers',async()=>{
 const f=await fixture();
 const original=await f.request(`/api/apps/codex/sessions/${native}`);expect(original.status,original.text).toBe(200);
 const body={requestId:randomUUID(),text:'synthetic test only',model:'gpt-test',effort:'medium'};
 const sent=await f.request(`/api/codex-server/sessions/${f.modern.id}/messages`,body);expect(sent.status,sent.text).toBe(200);expect(f.send).toHaveBeenCalledTimes(1);
 expect((await f.request(`/api/codex-server/sessions/${f.modern.id}/messages`,body,{'X-Butler-Token':'wrong'})).status).toBe(403);expect(f.send).toHaveBeenCalledTimes(1);
 for(const path of [`/api/apps/codex/sessions/${outside}`,`/api/workspace/sessions/${f.hidden.id}`,'/api/account/session','/api/credentials','/api/direct/capabilities','/api/host/recheck','/api/chatgpt-bridge/mcp','/spaces/secret','/api/upload-transfers/'+outside])expect((await f.request(path)).status,path).toBe(403);
 expect((await f.request('/api/health',undefined,{},true)).status).toBe(403);
});

it('never falls back to ambient ordinary auth for an invalid or duplicated scoped cookie',async()=>{
 const f=await fixture(),ordinary=f.access.pair(f.access.createInvite().token,'Owner');
 for(const cookie of ['__Host-butler-paired-room=invalid',f.cookie+'; '+f.cookie])expect((await f.request('/api/workspace/directory',undefined,{Cookie:cookie+'; __Host-butler-public='+ordinary.token})).status).toBe(403);
 f.access.revokePairedRoomGrant(identity);expect((await f.request('/api/workspace/directory')).status).toBe(403);
});

it('rechecks grant generation after asynchronous reads and prevents revoked results from escaping',async()=>{
 const f=await fixture();let release!:()=>void,entered!:()=>void;const ready=new Promise<void>(r=>entered=r),blocked=new Promise<void>(r=>release=r);
 f.waitRead(async()=>{entered();await blocked;});
 const pending=f.request(`/api/apps/codex/sessions/${native}`);await ready;
 f.access.revokePairedRoomGrant(identity);f.access.pairedRoomGrant({...identity,deviceName:'New grant'});release();
 const result=await pending;expect(result.status,result.text).toBe(403);expect(result.text).not.toContain('Room conversation');
});

it('checks room membership again before a Server send leaves asynchronous preparation',async()=>{
 const f=await fixture();let release!:()=>void,entered!:()=>void;const ready=new Promise<void>(r=>entered=r),blocked=new Promise<void>(r=>release=r);
 f.waitSend(async()=>{entered();await blocked;});
 const pending=f.request(`/api/codex-server/sessions/${f.modern.id}/messages`,{requestId:randomUUID(),text:'synthetic only',model:'gpt-test',effort:'medium'});await ready;
 f.workspace.removeProject(f.room.id);release();
 expect((await pending).status).toBe(403);expect(f.dispatched()).toBe(0);
});

it('does not send a prepared document after the room grant is revoked',async()=>{
 const f=await fixture();let release!:()=>void,entered!:()=>void;const ready=new Promise<void>(r=>entered=r),blocked=new Promise<void>(r=>release=r),requestId=randomUUID();
 vi.spyOn(f.documents,'buildDispatch').mockImplementation(async()=>{entered();await blocked;return {requestId,text:'prepared document'};});
 const pending=f.request(`/api/uw/codex/sessions/${f.modern.id}/documents/${randomUUID()}/send`,{requestId,revision:0});await ready;
 f.access.revokePairedRoomGrant(identity);release();
 expect((await pending).status).toBe(403);expect(f.dispatched()).toBe(0);
});

it('retains the authorization fence inside the actual Server document preparation service',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'paired-room-document-'));let active=true,release!:()=>void,entered!:()=>void;
 const ready=new Promise<void>(r=>entered=r),blocked=new Promise<void>(r=>release=r),methods:string[]=[];
 const rpc:ServerRpc={onEvent:()=>()=>{},respond(){},reject(){},close(){},async request<T>(method:string):Promise<T>{methods.push(method);if(method==='account/read')return {account:{type:'chatgpt'}} as T;if(method==='model/list')return {data:[{model:'fixture',displayName:'Fixture',isDefault:true,defaultReasoningEffort:'low',supportedReasoningEfforts:[{reasoningEffort:'low'}]}]} as T;throw Error('Unexpected native dispatch: '+method);}};
 const service=new CodexServerService({rpc,store:new CodexServerStore(join(dir,'server.sqlite')),directory:dir,projects:()=>[],documentInputs:async()=>{entered();await blocked;return {images:[],writableRoots:[]};}});
 cleanups.push(()=>{service.close();rmSync(dir,{recursive:true,force:true});});
 await service.connect();const session=service.create({requestId:randomUUID(),title:'Fixture',projectId:null});
 const pending=service.sendDocument(session.id,{requestId:randomUUID(),text:'synthetic'},async()=>{if(!active)throw Error('revoked');});await ready;active=false;release();
 await expect(pending).rejects.toThrow('revoked');expect(service.session(session.id).messages).toEqual([]);expect(methods).not.toContain('thread/start');expect(methods).not.toContain('turn/start');
});

it('creates a room on the target and reopens the same room on retry',async()=>{
 const f=await fixture(),requestId=randomUUID();
 const body={requestId,name:'Phone room',path:'cloustra:collaboration-room',collaboration:true,createDirectory:true};
 const created=await f.request('/api/workspace/projects',body);expect(created.status,created.text).toBe(200);
 expect(created.body.collaboration).toBe(true);expect(created.body.roots[0]).toContain('/paired-room-projects/'+requestId);
 expect((await f.request('/api/workspace/projects',body)).body.id).toBe(created.body.id);
 expect((await f.request('/api/workspace/projects',{...body,path:'/private'})).status).toBe(403);
});

it('renames only an authorized workspace session and keeps the room main binding',async()=>{
 const f=await fixture(true),post=(path:string,value:object)=>f.request(path,value,{'X-Butler-Request-Id':randomUUID()});
 const main=(await post(`/api/workspace/projects/${f.room.id}/main`,{})).body;
 const rename=(id:string,title:string,expectedTitle=main.title)=>post(`/api/workspace/sessions/${id}/rename`,{title,expectedTitle});
 const result=await rename(main.id,'协调组');
 expect(result.status,result.text).toBe(200);expect(result.body).toEqual({threadId:main.id,title:'协调组',status:'renamed'});
 expect((await rename(main.id,'协调组')).status).toBe(200);
 expect((await rename(main.id,'旧窗口')).status).toBe(409);
 expect((await rename(main.id,'  ','协调组')).status).toBe(403);
 expect((await rename(f.member.id,'错误绑定',f.member.title)).status).toBe(409);
 expect((await rename(f.hidden.id,'私有')).status).toBe(403);
 expect(f.workspace.ensureRoomMain(f.room.id)).toMatchObject({id:main.id,title:'协调组'});
 f.access.revokePairedRoomGrant(identity);
 expect((await rename(main.id,'越权','协调组')).status).toBe(403);
});
