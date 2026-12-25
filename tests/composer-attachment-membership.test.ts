import {afterEach,expect,it} from 'vitest';
import express from 'express';
import {createServer} from 'node:http';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {UwDocuments} from '../src/server/uw/documents';
import {uwDocumentRoutes} from '../src/server/uw/document-routes';
import {CodexDrafts,canSubmitCodexDraft} from '../src/client/codex-sync';

const thread='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222';
const cleanup:Array<()=>Promise<void>>=[];
afterEach(async()=>{for(const close of cleanup.splice(0))await close();});
async function fixture(){
 const directory=await mkdtemp(join(tmpdir(),'composer-attachment-'));
 const documents=new UwDocuments({directory:join(directory,'documents')});
 const app=express();app.use(express.json());app.use('/api/uw',uwDocumentRoutes({documents}));
 app.use((error:Error&{status?:number},_req:express.Request,res:express.Response,_next:express.NextFunction)=>res.status(error.status??400).json({error:error.message}));
 const server=createServer(app);await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));
 cleanup.push(async()=>{server.closeAllConnections();await new Promise<void>(done=>server.close(()=>done()));await rm(directory,{recursive:true,force:true});});
 const origin=`http://127.0.0.1:${(server.address() as {port:number}).port}`,base=`/api/uw/codex/sessions/${thread}/documents`;
 const upload=(query='?membership=deferred')=>fetch(origin+base+'/upload'+query,{method:'POST',headers:{'Content-Type':'application/octet-stream','X-File-Name':'notes.txt'},body:'draft fixture'});
 const post=(path:string,body:unknown)=>fetch(origin+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 return {documents,base,upload,post};
}
it('keeps a normal file in its session draft and outside M until explicitly added, without consuming the draft',async()=>{
 const f=await fixture(),response=await f.upload();expect(response.status).toBe(200);const document=await response.json();
 expect(await f.documents.list(thread)).toEqual({items:[]});
 expect(await readFile(document.sourcePath,'utf8')).toBe('draft fixture');
 const drafts=new CodexDrafts();drafts.edit(thread,'查看附件');drafts.beginFileUpload(thread,{id:'local',name:'notes.txt'});drafts.completeFileUpload(thread,'local',document);
 const before=drafts.get(thread);expect(canSubmitCodexDraft(before)).toBe(true);
 expect((await f.post(`${f.base}/${document.id}/membership`,{member:true})).status).toBe(200);
 expect((await f.documents.list(thread)).items.map(item=>item.id)).toEqual([document.id]);
 expect(drafts.get(thread)).toBe(before);expect(drafts.get(thread).pending).toBe(false);expect(drafts.get(other).files).toEqual([]);
 const submission=drafts.begin(thread,'normal-send');expect(submission.text).toContain('查看附件');expect(submission.text).toContain(document.sourcePath);expect(submission.threadId).toBe(thread);
});
it('preserves existing M choices on repeated draft uploads and keeps explicit M uploads working',async()=>{
 const f=await fixture(),added=await f.upload('');expect(added.status).toBe(200);const document=await added.json();
 expect((await f.upload()).status).toBe(200);expect((await f.documents.list(thread)).items.map(item=>item.id)).toEqual([document.id]);
 await f.documents.setMembership(thread,document.id,false);
 expect((await f.upload()).status).toBe(200);expect(await f.documents.list(thread)).toEqual({items:[]});
 expect((await f.upload('')).status).toBe(200);expect((await f.documents.list(thread)).items.map(item=>item.id)).toEqual([document.id]);
});
it('validates attachment upload intent and prevents adding a draft document to a foreign session',async()=>{
 const f=await fixture();expect((await f.upload('?membership=anything')).status).toBe(400);
 const response=await f.upload();expect(response.status).toBe(200);const document=await response.json();
 expect((await f.post(`${f.base.replace(thread,other)}/${document.id}/membership`,{member:true})).status).toBe(404);
 expect(await f.documents.list(thread)).toEqual({items:[]});expect(await f.documents.list(other)).toEqual({items:[]});
});
