import {openTestModel} from './model-service-fixture.js';
import {afterEach,expect,it,vi} from 'vitest';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {request as httpRequest,type IncomingHttpHeaders} from 'node:http';
import {createApp} from '../src/server/app';
import {createPublicServer} from '../src/server/public-routes';
import {PublicAccess} from '../src/server/public-access';
import {Store} from '../src/server/store';
import {WorkspaceStore} from '../src/server/agent-workspace';
import {CodexAdapter} from '../src/server/adapters/codex';

const cleanup:Array<()=>Promise<void>>=[];
afterEach(async()=>{for(const close of cleanup.splice(0))await close();vi.unstubAllGlobals();});
async function fixture(stable=false){
 const root=mkdtempSync(join(tmpdir(),'room-public-')),origin='https://phone.example.test',basePath='/computers/'+randomUUID();
 writeFileSync(join(root,'cloud-inbox.json'),JSON.stringify({origin,basePath,secret:'s'.repeat(43)}),{mode:0o600});
 const store=new Store(join(root,'state.sqlite')),workspace=new WorkspaceStore(join(root,'workspace.sqlite'));
 const project=workspace.importProject('fixture:room','手机测试房间',['/synthetic/room']);
 let legacyId:string|undefined;
 if(stable){
  mkdirSync(join(root,'dist/server'),{recursive:true});
  writeFileSync(join(root,'dist/server/release-info.json'),JSON.stringify({format:1,application:'mac-butler',channel:'stable',version:'1.2.3',tag:'v1.2.3',revision:'1234567',apiVersion:1,builtAt:new Date().toISOString(),buildId:'stable-fixture'}));
  legacyId=workspace.ensureRoomMain(project.id).id;
  const normal=workspace.createSessionDraft(randomUUID(),project.id,'Ordinary chat','/synthetic/room');
  workspace.publishSession(normal.id);
 }
 const modelService=await openTestModel({dataDir:root,legacyModel:'deepseek-flash',readLegacyKey:async()=> 'SYNTHETIC_KEY'});
 // Only the external inference service is replaced; HTTP policy, auth, storage,
 // room routing and the normal workspace Session driver remain real.
 vi.stubGlobal('fetch',async(input:string|URL)=>{if(!String(input).startsWith('https://api.deepseek.com/'))throw Error('Unexpected network');return Response.json({content:[{type:'text',text:'{"action":"delegate","title":"房间情况","sessionId":null}'}],usage:{input_tokens:12,output_tokens:5}});});
 const access=new PublicAccess({dataDir:root,origin,basePath});
 const app=createApp({store,workspace,modelService,publicAccess:access,adapter:new CodexAdapter({codexHome:join(root,'empty')}),projectRoot:root,dataDir:root,credentialConfigured:true,token:'fixture-local',runtime:{send:async()=>{throw Error('No native task expected');},stop:async()=>{},close:async()=>{}}});
 const server=createPublicServer(app);await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));
 cleanup.push(async()=>{server.closeAllConnections();await new Promise<void>(done=>server.close(()=>done()));await app.locals.closeRoomCoordinator();app.locals.closeUploadTransfers();await app.locals.closeSocialAgent?.();app.locals.closeBrainMessages?.();modelService.close();workspace.close();store.close();rmSync(root,{recursive:true,force:true});});
 const base=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
 const request=(path:string,method='GET',headers:Record<string,string>={},body?:unknown)=>new Promise<{status:number;body:any;headers:IncomingHttpHeaders}>((resolve,reject)=>{
  const req=httpRequest(base+path,{method,agent:false,headers:{Host:'phone.example.test',Origin:origin,'Content-Type':'application/json',...headers}},res=>{const chunks:Buffer[]=[];res.on('data',chunk=>chunks.push(chunk));res.on('error',reject);res.on('end',()=>{const text=Buffer.concat(chunks).toString();let value:unknown=text;try{value=text?JSON.parse(text):null;}catch{}resolve({status:res.statusCode!,body:value,headers:res.headers});});});req.on('error',reject);req.end(body===undefined?undefined:JSON.stringify(body));
 });
 const pair=await request('/api/mobile/pair','POST',{}, {invite:access.createInvite().token,deviceName:'Synthetic phone'});expect(pair.status).toBe(200);
 const Cookie=pair.headers['set-cookie']![0].split(';')[0],bootstrap=await request('/api/bootstrap','GET',{Cookie});expect(bootstrap.status).toBe(200);
 return {workspace,project,app,access,request,legacyId,root,headers:{Cookie,'X-Butler-Token':bootstrap.body.csrfToken as string},mainPath:`/api/workspace/projects/${project.id}/main`};
}
it('opens, discusses and controls the same room main through the paired phone HTTP entry',async()=>{
 const f=await fixture(),created=await f.request(f.mainPath,'POST',f.headers,{});
 expect(created.status,JSON.stringify(created.body)).toBe(200);
 expect(created.body).toMatchObject({agent:'deepseek',nativeThreadId:null,projectId:f.project.id});
 expect((await f.request(f.mainPath,'POST',f.headers,{})).body.id).toBe(created.body.id);
 const path=`/api/workspace/sessions/${created.body.id}/coordination`,message={requestId:randomUUID(),text:'房间里有哪些已派任务？'};
 expect((await f.request(path,'GET',f.headers)).status).toBe(200);
 for(let i=0;i<2;i++)expect((await f.request(path+'/messages','POST',f.headers,message)).status).toBe(202);
 await f.app.locals.roomCoordinator.tick();
 const read=await f.request(path,'GET',f.headers);expect(read.status).toBe(200);
 expect(read.body.detail.items.map((item:{text:string})=>item.text)).toEqual(['房间里有哪些已派任务？']);expect(read.body.tasks).toHaveLength(1);expect(read.body.tasks[0].input).toBe(message.text);
 const action={requestId:randomUUID(),revision:read.body.room.revision,action:'stop'};
 const stopped=await f.request(path+'/actions','POST',f.headers,action);expect(stopped.status).toBe(200);expect(stopped.body.room.controlRevision).toBe(read.body.room.controlRevision+1);
 expect((await f.request(path+'/actions','POST',f.headers,action)).body.room.controlRevision).toBe(stopped.body.room.controlRevision);
 const original=await f.request(`/api/workspace/sessions/${created.body.id}`,'GET',f.headers);
 expect(original.status).toBe(200);expect(original.body.session.id).toBe(created.body.id);expect(original.body.items).toHaveLength(1);
});
it('keeps pairing and CSRF checks on every newly available room operation',async()=>{
 const f=await fixture(),id=randomUUID(),path=`/api/workspace/sessions/${id}/coordination`;
 const calls:[string,string,unknown?][]=[[f.mainPath,'POST',{}],[path,'GET'],[path+'/messages','POST',{requestId:randomUUID(),text:'blocked'}],[path+'/actions','POST',{requestId:randomUUID(),revision:0,action:'stop'}]];
 for(const [path,method,body]of calls){expect((await f.request(path,method,{},body)).status).toBe(401);if(method==='POST')expect((await f.request(path,method,{Cookie:f.headers.Cookie},body)).status).toBe(403);}
 expect(f.workspace.directory().sessions).toHaveLength(0);
 f.access.revoke(f.access.getSession(f.headers.Cookie)!.id);
 for(const [path,method,body]of calls)expect((await f.request(path,method,f.headers,body)).status).toBe(401);
});
it('does not expose adjacent admin operations or accept wrong verbs and malformed IDs',async()=>{
 const f=await fixture();
 for(const [path,method]of [[f.mainPath,'GET'],[f.mainPath,'DELETE'],['/api/workspace/projects/not-a-uuid/main','POST'],[`/api/workspace/sessions/${randomUUID()}/coordination/admin`,'POST'],['/api/public/admin/invite','POST'],['/api/model-service','POST']]){
  expect((await f.request(path,method,f.headers,{})).status).toBe(403);
 }
 expect(f.workspace.directory().sessions).toHaveLength(0);
});


it('does not expose a room main on stable, preserving the original chat and normal sessions',async()=>{
 const f=await fixture(true);
 const directory=await f.request('/api/workspace/directory','GET',f.headers);
 expect(directory.status).toBe(200);
 expect(directory.body.capabilities.roomCoordinator).not.toBe(true);
 expect(directory.body.sessions.map((row:{title:string})=>row.title)).toEqual(['Ordinary chat']);
 expect((await f.request(f.mainPath,'POST',f.headers,{})).status).toBe(503);
 const path='/api/workspace/sessions/'+f.legacyId;
 expect((await f.request(path,'GET',f.headers)).status).toBe(404);
 expect((await f.request(path+'/coordination','GET',f.headers)).status).toBe(503);
 expect((await f.request(path+'/coordination/messages','POST',f.headers,{text:'hello',requestId:randomUUID()})).status).toBe(503);
 expect(f.workspace.directorySessionOrder()).toEqual([directory.body.sessions[0].id]);
 const reopened=new WorkspaceStore(join(f.root,'workspace.sqlite'));
 try{expect(reopened.getSession(f.legacyId!)?.agent).toBe('deepseek');}finally{reopened.close();}
});
