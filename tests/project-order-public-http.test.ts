import {afterEach,expect,it} from 'vitest';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {request as httpRequest} from 'node:http';
import {randomUUID} from 'node:crypto';
import {createApp} from '../src/server/app.js';
import {createPublicServer} from '../src/server/public-routes.js';
import {PublicAccess} from '../src/server/public-access.js';
import {Store} from '../src/server/store.js';
import {WorkspaceStore} from '../src/server/agent-workspace.js';
import {CodexAdapter} from '../src/server/adapters/codex.js';
const cleanup:Array<()=>Promise<void>>=[];
afterEach(async()=>{for(const close of cleanup.splice(0))await close();});
async function fixture(){
 const root=mkdtempSync(join(tmpdir(),'project-order-public-')),origin='https://butler.example.test',basePath='/computers/'+randomUUID();
 writeFileSync(join(root,'cloud-inbox.json'),JSON.stringify({origin,basePath,secret:'s'.repeat(43)}),{mode:0o600});
 const store=new Store(join(root,'state.sqlite')),workspace=new WorkspaceStore(join(root,'workspace.sqlite'));
 const projects=['甲','乙','丙'].map((name,i)=>workspace.importProject(`fixture:${i}`,name,[`/synthetic/${i}`]));
 const session=workspace.createSessionDraft('kept',projects[0].id,'保留会话','/synthetic/0');workspace.publishSession(session.id);
 const access=new PublicAccess({dataDir:root,origin,basePath});
 const app=createApp({store,workspace,adapter:new CodexAdapter({codexHome:join(root,'empty')}),projectRoot:root,dataDir:root,credentialConfigured:false,token:'local-fixture',publicAccess:access,runtime:{send:async()=>{throw Error('unused');},stop:async()=>{},close:async()=>{}}});
 const server=createPublicServer(app);await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));
 cleanup.push(async()=>{server.closeAllConnections();await new Promise<void>(done=>server.close(()=>done()));app.locals.closeUploadTransfers();workspace.close();store.close();rmSync(root,{recursive:true,force:true});});
 const base=`http://127.0.0.1:${(server.address() as {port:number}).port}`,remote={Host:'butler.example.test',Origin:origin,'Content-Type':'application/json'};
 const request=async(path:string,method='GET',headers:Record<string,string>={},body?:unknown)=>new Promise<{status:number;body:any;headers:import('node:http').IncomingHttpHeaders}>((resolve,reject)=>{
  const req=httpRequest(base+path,{method,headers:{...remote,...headers}},res=>{const chunks:Buffer[]=[];res.on('data',chunk=>chunks.push(chunk));res.on('error',reject);res.on('end',()=>resolve({status:res.statusCode!,body:JSON.parse(Buffer.concat(chunks).toString()),headers:res.headers}));});
  req.on('error',reject);req.end(body===undefined?undefined:JSON.stringify(body));
 });
 const invite=access.createInvite(),paired=await request('/api/mobile/pair','POST',{}, {invite:invite.token,deviceName:'Synthetic phone'});expect(paired.status).toBe(200);
 const Cookie=paired.headers['set-cookie']![0].split(';')[0],bootstrap=await request('/api/bootstrap','GET',{Cookie});expect(bootstrap.status).toBe(200);
 const headers={Cookie,'X-Butler-Token':bootstrap.body.csrfToken as string},path='/api/workspace/projects/reorder';
 return {workspace,projects,session,access,request,headers,path};
}
it('saves phone up/down/top through the actual public HTTP middleware and recovers the original receipt',async()=>{
 const f=await fixture(),[a,b,c]=f.projects.map(p=>p.id);
 const read=async()=>(await f.request('/api/workspace/directory','GET',f.headers)).body;
 const initial=await read(),requestId=randomUUID(),up={projectIds:[a,c,b],revision:initial.projectOrderRevision};
 const saved=await f.request(f.path,'POST',{...f.headers,'X-Butler-Request-Id':requestId},up);
 expect(saved.status).toBe(200);expect(saved.body.projectIds).toEqual([a,c,b]);
 expect((await read()).projects.map((p:{id:string})=>p.id)).toEqual([a,c,b]);
 expect(await f.request(f.path,'POST',{...f.headers,'X-Butler-Request-Id':requestId},up)).toMatchObject({status:200,body:saved.body});
 expect(await f.request('/api/mutation-receipts/'+requestId,'GET',f.headers)).toMatchObject({status:200,body:saved.body});
 for(const projectIds of [[c,a,b],[a,c,b]]){
  const current=await read(),response=await f.request(f.path,'POST',{...f.headers,'X-Butler-Request-Id':randomUUID()},{projectIds,revision:current.projectOrderRevision});
  expect(response.status).toBe(200);expect((await read()).projects.map((p:{id:string})=>p.id)).toEqual(projectIds);
 }
 expect(f.workspace.getSession(f.session.id)).toMatchObject({id:f.session.id,projectId:a,cwd:'/synthetic/0'});
 const conflict=await f.request(f.path,'POST',{...f.headers,'X-Butler-Request-Id':randomUUID()},{projectIds:[c,b,a],revision:initial.projectOrderRevision});
 expect(conflict.status).toBe(409);expect(f.workspace.projectOrder().projectIds).toEqual([a,c,b]);
});
it('allows only the exact paired phone sorting route and retains CSRF and revoked-device checks',async()=>{
 const f=await fixture(),ids=f.projects.map(p=>p.id),body={projectIds:[ids[1],ids[0],ids[2]],revision:f.workspace.projectOrder().revision};
 expect((await f.request(f.path,'POST',{},body)).status).toBe(401);
 expect((await f.request(f.path,'POST',{...f.headers,'X-Butler-Token':'wrong'},body)).status).toBe(403);
 for(const path of [f.path+'/all','/api/public/admin/invite'])expect((await f.request(path,'POST',f.headers,body)).status).toBe(403);
 expect((await f.request(f.path,'GET',f.headers)).status).toBe(403);
 const device=f.access.getSession(f.headers.Cookie)!;f.access.revoke(device.id);
 expect((await f.request(f.path,'POST',f.headers,body)).status).toBe(401);
 expect(f.workspace.projectOrder().projectIds).toEqual(ids);
});
