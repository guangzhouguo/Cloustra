import {it,expect} from 'vitest';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash,randomUUID} from 'node:crypto';
import {request as httpRequest} from 'node:http';
import {WordProjectionProbe} from '../src/server/word-projection-probe.js';
import {createApp} from '../src/server/app.js';
import {Store} from '../src/server/store.js';
import {CodexAdapter} from '../src/server/adapters/codex.js';
import {PublicAccess,publicSessionCookie} from '../src/server/public-access.js';
import {createPublicServer} from '../src/server/public-routes.js';
import {wordProjectionAssetHeaders} from '../src/server/word-projection-assets.js';
it('keeps the fixed frame scoped and unable to make its own API calls',()=>{
 expect(wordProjectionAssetHeaders('/tools/word-projection/1/index.html')?.['Content-Security-Policy']).toContain("connect-src 'none'");
 expect(wordProjectionAssetHeaders('/api/experiments/word-projection')).toBeNull();
});
it('uses the existing paired public HTTP and canonical remote operations for mobile editing',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'word-mobile-')),state=new Store(join(dir,'state.sqlite')),computerId=randomUUID(),origin='https://phone.example.test',basePath='/computers/'+computerId;
 writeFileSync(join(dir,'cloud-inbox.json'),JSON.stringify({origin,basePath,secret:'x'.repeat(43)}),{mode:0o600});
 const service=new WordProjectionProbe({directory:join(dir,'probe'),projectRoot:resolve('.'),enabled:true}),access=new PublicAccess({dataDir:dir,origin,basePath});
 const app=createApp({store:state,wordProjection:service,publicAccess:access,adapter:new CodexAdapter({codexHome:join(dir,'empty')}),projectRoot:dir,dataDir:dir,credentialConfigured:false,token:'fixture',runtime:{send:async()=>{throw Error('unused');},stop:async()=>{},close:async()=>{}}});
 const server=createPublicServer(app);await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 const paired=access.pair(access.createInvite().token,'test phone'),cookie=publicSessionCookie(paired.token).split(';')[0],session=access.getSession(cookie)!;
 const request=(suffix:string,body?:unknown,auth=cookie,token=session.csrfToken)=>new Promise<{status:number;body:any;bytes:Buffer}>((accept,reject)=>{
  const req=httpRequest({hostname:'127.0.0.1',port:(server.address() as {port:number}).port,path:'/api/experiments/word-projection'+suffix,method:body?'POST':'GET',headers:{Host:'phone.example.test',Origin:origin,'Content-Type':'application/json',Cookie:auth,'X-Butler-Token':token}},res=>{const chunks:Buffer[]=[];res.on('data',c=>chunks.push(c));res.on('end',()=>{const bytes=Buffer.concat(chunks);accept({status:res.statusCode!,bytes,body:res.headers['content-type']?.includes('json')&&bytes.length?JSON.parse(bytes.toString()):undefined});});});req.on('error',reject);req.end(body?JSON.stringify(body):undefined);
 });
 try{
  expect((await request('',undefined,'')).status).toBe(401);
  const first=await request('');expect(first.status).toBe(200);const block=first.body.blocks[1];
  const body={requestId:randomUUID(),operations:[{targetId:block.id,beforeHash:createHash('sha256').update(block.text).digest('hex'),start:0,deleteCount:0,insertText:'手机映射：'}]};
  expect((await request('/operations',body,cookie,'')).status).toBe(403);
  expect((await request('/operations',{...body,path:'/etc/passwd'})).status).toBe(400);
  const written=await request('/operations',body);expect(written.status).toBe(200);expect(written.body.blocks[1].text).toBe('手机映射：'+block.text);
  expect((await request('/operations',body)).body.revision).toBe(written.body.revision);
  const result=await app.locals.executeRemote({operation:'wordProjection.snapshot',params:{},query:{}},{accessMode:'public',principal:{computerId,sessionId:session.id,origin},csrfToken:session.csrfToken,signal:new AbortController().signal,assertAuthorized(){if(!access.getActiveSession(session.id))throw Object.assign(Error('revoked'),{status:403});}});
  expect(result.body.revision).toBe(written.body.revision);
  const source=await request('/source');expect(source.status).toBe(200);expect(source.bytes.subarray(0,2).toString()).toBe('PK');
  access.revoke(session.id);expect((await request('')).status).toBe(401);
 }finally{await service.close();server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));app.locals.closeUploadTransfers();state.close();rmSync(dir,{recursive:true,force:true});}
},20000);
