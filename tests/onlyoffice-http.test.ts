import {it,expect} from 'vitest';
import {createServer,request,type Server} from 'node:http';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID,randomBytes} from 'node:crypto';
import {createApp} from '../src/server/app';
import {Store} from '../src/server/store';
import {CodexAdapter} from '../src/server/adapters/codex';
import {PublicAccess,publicSessionCookie} from '../src/server/public-access';
import {createPublicServer} from '../src/server/public-routes';
import {UwDocuments} from '../src/server/uw/documents';
import {OFFICE_WORKSPACE_ID} from '../src/shared/office-workspace';
import {blankOfficeFile} from '../src/client/blank-office';
import {sign} from '../src/server/onlyoffice-protocol';

const port=(server:Server)=>(server.address() as {port:number}).port;
const listen=(server:Server)=>new Promise<void>(done=>server.listen(0,'127.0.0.1',done));

it('scopes a paired Office session, verifies the machine source and invalidates it after revocation',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'cloustra-office-http-')),origin='https://fixture.test',computerId=randomUUID(),basePath='/computers/'+computerId;
  const secret=randomBytes(32).toString('hex');
  await writeFile(join(dir,'cloud-inbox.json'),JSON.stringify({origin,basePath,secret:'x'.repeat(43)}),{mode:0o600});
  const access=new PublicAccess({dataDir:dir,origin,basePath});
  const store=new Store(join(dir,'state.sqlite'));
  const documents=new UwDocuments({directory:join(dir,'session-documents'),python:resolve('.local/pdf-editor-venv/bin/python')});
  const app=createApp({store,publicAccess:access,uwDocuments:documents,adapter:new CodexAdapter({codexHome:join(dir,'empty')}),projectRoot:process.cwd(),dataDir:dir,credentialConfigured:false,token:'local-fixture',runtime:{send:async()=>{throw Error('unused');},stop:async()=>{},close:async()=>{}}});
  const local=createServer(app),remote=createPublicServer(app),engine=createServer((req,res)=>req.url==='/healthcheck'?res.end('true'):res.writeHead(404).end());
  await Promise.all([listen(local),listen(remote),listen(engine)]);
  const laptop='http://127.0.0.1:'+port(local),engineUrl='http://127.0.0.1:'+port(engine);
  await writeFile(join(dir,'onlyoffice.json'),JSON.stringify({publicUrl:engineUrl,jwtSecret:secret,callbackBaseUrl:laptop}),{mode:0o600});
  const pair=access.pair(access.createInvite().token,'Fixture client'),cookie=publicSessionCookie(pair.token).split(';')[0],session=access.getSession(cookie)!;
  const call=(path:string,options:{cookie?:string;token?:string;body?:unknown}={})=>new Promise<{status:number;body:any}>((done,fail)=>{
    const req=request({hostname:'127.0.0.1',port:port(remote),path,method:options.body?'POST':'GET',headers:{Host:'fixture.test',Origin:origin,Cookie:options.cookie??'', 'Content-Type':'application/json','X-Butler-Token':options.token??''}},res=>{
      const chunks:Buffer[]=[];res.on('data',chunk=>chunks.push(chunk));res.on('end',()=>done({status:res.statusCode!,body:JSON.parse(Buffer.concat(chunks).toString())}));
    });req.on('error',fail);req.end(options.body?JSON.stringify(options.body):undefined);
  });
  try{
    const status='/api/onlyoffice/status',sessions='/api/onlyoffice/sessions';
    expect((await call(status)).status).toBe(401);
    const ready=await call(status,{cookie});expect(ready.status).toBe(200);expect(ready.body).toMatchObject({available:true,editorOrigin:engineUrl});expect(JSON.stringify(ready.body)).not.toContain(secret);
    const bytes=Buffer.from(await blankOfficeFile('excel').arrayBuffer());
    const doc=await app.locals.officeDocuments.openBytes(OFFICE_WORKSPACE_ID,bytes,'fixture.xlsx');
    const body={threadId:doc.threadId,documentId:doc.id,revision:doc.revision,requestId:randomUUID()};
    expect((await call(sessions,{body,cookie})).status).toBe(403);
    const open=await call(sessions,{body,cookie,token:session.csrfToken});
    expect(open.status).toBe(200);const source=open.body.config.document.url;
    const view=sessions+'/'+open.body.sessionId+'/view/';
    const start={width:800,height:600,requestId:randomUUID()};
    expect((await call(view+'state')).status).toBe(401);
    expect((await call(view+'start',{cookie,body:start})).status).toBe(403);
    const other=access.pair(access.createInvite().token,'Second device');
    const otherCookie=publicSessionCookie(other.token).split(';')[0];
    expect((await call(view+'start',{cookie:otherCookie,token:access.getSession(otherCookie)!.csrfToken,body:start})).status).toBe(403);
    const navigation={tabId:randomUUID(),documentId:randomUUID(),leaseId:randomUUID(),viewId:randomUUID(),
      seq:1,requestId:randomUUID(),action:{kind:'navigate',url:'http://127.0.0.1:4327/'}};
    expect((await call(view+'input',{cookie,token:session.csrfToken,body:navigation})).status).toBe(400);
    expect((await call(sessions+'/'+open.body.sessionId,{cookie})).body.state).toBe('editing');
    expect((await fetch(source)).status).toBe(403);
    const auth={Authorization:'Bearer '+sign({payload:{url:source}},secret)};
    const file=await fetch(source,{headers:auth});expect(file.status).toBe(200);expect(Buffer.from(await file.arrayBuffer())).toEqual(bytes);
    expect((await call(new URL(source).pathname,{cookie})).status).toBe(403);
    access.revoke(session.id);
    expect((await fetch(source,{headers:auth})).status).toBe(403);
  }finally{
    for(const server of [remote,local,engine]){server.closeAllConnections();await new Promise<void>(done=>server.close(()=>done()));}
    await app.locals.onlyOfficeViews.dispose();await app.locals.closeUploadTransfers();await app.locals.officeDocuments.close();await documents.close();store.close();await rm(dir,{recursive:true,force:true});
  }
},45000);
