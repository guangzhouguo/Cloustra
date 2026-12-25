import {afterEach,expect,it} from 'vitest';
import express from 'express';
import {createServer} from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {UwDocuments} from '../src/server/uw/documents';
import {createDocumentHandlers} from '../src/server/remote/documents';
import {domainRouter} from '../src/server/remote/domain';
import {DOCUMENTS_CONTRACTS} from '../src/shared/remote/documents';

const cleanups:Array<()=>Promise<void>>=[];
afterEach(async()=>{for(const cleanup of cleanups.splice(0))await cleanup();});
it('accepts empty text documents over HTTP while rejecting missing binary and unsupported content types',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'empty-document-http-'));
 const documents=new UwDocuments({directory});
 const app=express();app.use(domainRouter(createDocumentHandlers({documents}),DOCUMENTS_CONTRACTS,''));
 const server=createServer(app);await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));
 cleanups.push(async()=>{server.closeAllConnections();await new Promise<void>(done=>server.close(()=>done()));await rm(directory,{recursive:true,force:true});});
 const thread='11111111-1111-4111-8111-111111111111';
 const origin=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
 const upload=(name:string,mime='application/octet-stream')=>fetch(`${origin}/api/uw/codex/sessions/${thread}/documents/upload`,{method:'POST',headers:{'Content-Type':mime,'X-File-Name':encodeURIComponent(name)},body:new Uint8Array()});
 for(const name of ['blank.txt','blank.md']){
  const response=await upload(name);expect(response.status).toBe(200);
  const document=await response.json();expect(document).toMatchObject({name,revision:0});
  expect((await documents.downloadOriginal(thread,document.id)).bytes.length).toBe(0);
 }
 for(const name of ['blank.pdf','blank.png','blank.docx'])expect((await upload(name)).status).toBeGreaterThanOrEqual(400);
 expect((await upload('blank.txt','text/html')).status).toBe(415);
});
