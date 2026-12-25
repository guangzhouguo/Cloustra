import {afterEach,expect,it} from 'vitest';
import express from 'express';
import {createServer} from 'node:http';
import {mkdtemp,mkdir,readFile,rm,realpath} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {UwDocuments} from '../src/server/uw/documents';
import {SessionFileStore} from '../src/server/uw/session-files';
import {MspaceShares} from '../src/server/mspace-shares';
import {mspaceShareRoutes} from '../src/server/mspace-share-routes';
import {fixturePython} from './helpers/python';
const thread='11111111-1111-4111-8111-111111111111';
const cleanup:Array<()=>Promise<void>>=[];afterEach(async()=>{for(const close of cleanup.splice(0).reverse())await close();});
async function fixture(){
 const root=await realpath(await mkdtemp(join(tmpdir(),'mspace-live-'))),project=join(root,'project');await mkdir(project);
 cleanup.push(()=>rm(root,{recursive:true,force:true}));
 const files=new SessionFileStore({dataDir:root,assertThread:()=>{},readContext:async()=>({sessionId:thread,cwd:project,projectRoots:[project]})});cleanup.push(async()=>files.close());
 const docs=new UwDocuments({directory:join(root,'documents'),python:resolve('.local/pdf-editor-venv/bin/python'),sessionFiles:files}),source=join(root,'report.docx');
 execFileSync(fixturePython,['-c','from docx import Document\nimport sys\nd=Document();d.add_paragraph("Original paragraph");d.add_table(rows=1,cols=2).cell(0,0).text="Keep table";d.save(sys.argv[1])',source]);
 const doc=await docs.open(thread,source),routers=mspaceShareRoutes({dataDir:root,projectRoot:process.cwd(),documents:docs});cleanup.push(async()=>routers.close());
 const app=express();app.use(express.json({limit:'512kb'}));app.use('/api/mspace-shares',routers.owners);app.use('/mspace',routers.guests);app.use((err:any,_req:any,res:any,_next:any)=>res.status(err.status??400).json({error:err.message}));
 const server=createServer(app);await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));cleanup.push(async()=>{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));});
 const base=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
 const invite=async(permission='edit')=>{const r=await fetch(base+'/api/mspace-shares',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({threadId:thread,title:'Live Word',permission,documentIds:[doc.id]})});expect(r.status).toBe(200);const s=await r.json(),u=new URL(s.path,base),token=new URLSearchParams(u.hash.slice(1)).get('key')!;return {id:s.id,token,headers:{'X-Mspace-Token':token},path:base+'/mspace/api/'+s.id};};
 return {root,docs,doc,base,invite};
}
it('edits the same host Word, exposes host changes, keeps receipts and shared exchanges without owner access',async()=>{
 const {root,docs,doc,base,invite}=await fixture(),s=await invite(),manifest=await(await fetch(s.path,{headers:s.headers})).json(),file=manifest.files[0],path=s.path+'/files/'+file.id;
 const first=await fetch(path+'/content',{headers:s.headers});expect(first.status).toBe(200);
 const content=await first.json();expect(content.revision).toBe(1);expect(content.sections[0].blocks[0].text).toBe('Original paragraph');expect(manifest.files[0].mode).toBe('live');expect(JSON.stringify(content)).not.toContain(doc.sourcePath);
 const input={requestId:randomUUID(),revision:1,changes:[{id:content.sections[0].blocks[0].id,text:'Remote edited paragraph'}],actor:'Remote agent',note:'Changed the introduction'};
 const patch=(body:unknown)=>fetch(path+'/content',{method:'POST',headers:{...s.headers,'Content-Type':'application/json'},body:JSON.stringify(body)});
 const saved=await patch(input);expect(saved.status).toBe(200);expect((await saved.json()).revision).toBe(2);
 const primary=await docs.get(thread,doc.id);expect(primary.revision).toBe(1);expect(execFileSync(fixturePython,['-c','from docx import Document\nimport sys\nprint(Document(sys.argv[1]).paragraphs[0].text)',primary.sourcePath],{encoding:'utf8'}).trim()).toBe('Remote edited paragraph');
 expect((await patch(input)).status).toBe(200);expect((await docs.get(thread,doc.id)).revision).toBe(1);
 expect((await patch({...input,requestId:randomUUID(),changes:[{id:input.changes[0].id,text:'stale overwrite'}]})).status).toBe(409);
 await docs.saveContent(thread,doc.id,{requestId:randomUUID(),revision:1,changes:[{id:input.changes[0].id,text:'Host manual edit'}]});
 const refreshed=await(await fetch(path+'/content',{headers:s.headers})).json();expect(refreshed.revision).toBe(3);expect(refreshed.sections[0].blocks[0].text).toBe('Host manual edit');
 const message={requestId:randomUUID(),fileId:file.id,actor:'网页参与者',text:'请检查表格'};for(let i=0;i<2;i++)expect((await fetch(s.path+'/events',{method:'POST',headers:{...s.headers,'Content-Type':'application/json'},body:JSON.stringify(message)})).status).toBe(200);
 const events=await(await fetch(s.path+'/events',{headers:s.headers})).json();expect(events.items.filter((e:any)=>e.kind==='comment')).toHaveLength(1);expect(events.items.some((e:any)=>e.kind==='edit'&&e.status==='saved'&&e.revision===2)).toBe(true);
 const reopened=new MspaceShares(join(root,'mspace-shares.sqlite'));try{expect(reopened.events(s.id,s.token).items.some(e=>e.text==='请检查表格')).toBe(true);}finally{reopened.close();}
 expect((await fetch(s.path+'/files/'+randomUUID()+'/content',{headers:s.headers})).status).toBe(404);
 expect((await fetch(path+'/content')).status).toBe(403);expect((await fetch(base+'/api/settings',{headers:s.headers})).status).toBe(404);
 const read=await invite('read'),readManifest=await(await fetch(read.path,{headers:read.headers})).json();expect((await fetch(read.path+'/files/'+readManifest.files[0].id+'/content',{method:'POST',headers:{...read.headers,'Content-Type':'application/json'},body:JSON.stringify({...input,revision:3,requestId:randomUUID()})})).status).toBe(403);
 await fetch(base+'/api/mspace-shares/'+s.id+'/revoke',{method:'POST'});expect((await fetch(path+'/content',{headers:s.headers})).status).toBe(403);
},60000);
it('delivers a pending operation result to a participant already reading the activity cursor',async()=>{
 const root=await mkdtemp(join(tmpdir(),'mspace-event-cursor-'));cleanup.push(()=>rm(root,{recursive:true,force:true}));
 const store=new MspaceShares(join(root,'share.sqlite'));try{
  const s=store.create({title:'Cursor',permission:'edit',files:[{name:'notes.txt',bytes:Buffer.from('test')}]}),file=store.manifest(s.id,s.token).files[0],requestId=randomUUID();
  store.beginEvent(s.id,s.token,{requestId,fileId:file.id,kind:'edit',actor:'agent',text:'change',status:'pending'},'fingerprint');const pending=store.events(s.id,s.token);expect(pending.items[0].status).toBe('pending');
  store.finishEvent(s.id,requestId,{status:'saved',revision:2});const completed=store.events(s.id,s.token,pending.nextAfter);expect(completed.items).toHaveLength(1);expect(completed.items[0]).toMatchObject({requestId,status:'saved',revision:2});
  const cursor=completed.nextAfter;store.finishEvent(s.id,requestId,{status:'saved',revision:2});expect(store.events(s.id,s.token,cursor).items).toEqual([]);
 }finally{store.close();}
});
it('refuses a new native save when the host primary disappeared even if cached bytes match',async()=>{
 const {docs,doc,invite}=await fixture(),s=await invite(),file=(await(await fetch(s.path,{headers:s.headers})).json()).files[0],path=s.path+'/files/'+file.id;
 const bytes=Buffer.from(await(await fetch(path,{headers:s.headers})).arrayBuffer());await rm((await docs.get(thread,doc.id)).sourcePath);
 const saved=await fetch(path+'?revision=1&requestId='+randomUUID(),{method:'PUT',headers:s.headers,body:bytes});expect(saved.status).toBeGreaterThanOrEqual(400);
 const events=await(await fetch(s.path+'/events',{headers:s.headers})).json();expect(events.items.some((event:any)=>event.kind==='edit'&&event.status==='saved')).toBe(false);
},60000);
it('saves native browser edits idempotently, renders the host page and refuses unsafe copy upgrades',async()=>{
 const {root,docs,doc,base,invite}=await fixture(),s=await invite(),file=(await(await fetch(s.path,{headers:s.headers})).json()).files[0],path=s.path+'/files/'+file.id;
 const edited=join(root,'edited.docx');execFileSync(fixturePython,['-c','from docx import Document\nimport sys\nd=Document();d.add_paragraph("Rich editor save");d.save(sys.argv[1])',edited]);const bytes=await readFile(edited),requestId=randomUUID();
 for(let n=0;n<2;n++){const saved=await fetch(path+'?revision=1&requestId='+requestId,{method:'PUT',headers:s.headers,body:bytes});expect(saved.status).toBe(200);expect((await saved.json()).revision).toBe(2);}
 expect((await docs.get(thread,doc.id)).revision).toBe(1);expect(await readFile((await docs.get(thread,doc.id)).sourcePath)).toEqual(bytes);
 const png=await fetch(path+'/pages/1?revision=2',{headers:s.headers});expect(png.status).toBe(200);expect(png.headers.get('content-type')).toContain('image/png');expect((await png.arrayBuffer()).byteLength).toBeGreaterThan(100);
 const store=new MspaceShares(join(root,'mspace-shares.sqlite'));try{
  const copy=store.create({title:'Legacy copy',permission:'edit',files:[{name:'report.docx',bytes}]}),copyFile=store.manifest(copy.id,copy.token).files[0];
  const link=()=>fetch(base+'/api/mspace-shares/'+copy.id+'/link',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({threadId:thread,documentId:doc.id,fileId:copyFile.id})});
  store.write(copy.id,copy.token,copyFile.id,1,Buffer.from('changed copy'));expect((await link()).status).toBe(409);expect(store.source(copy.id,copy.token,copyFile.id)).toBeUndefined();
  store.write(copy.id,copy.token,copyFile.id,2,bytes);expect((await link()).status).toBe(200);expect(store.source(copy.id,copy.token,copyFile.id)?.documentId).toBe(doc.id);
 }finally{store.close();}
 const read=await invite('read');expect((await fetch(read.path+'/events',{method:'POST',headers:{...read.headers,'Content-Type':'application/json'},body:JSON.stringify({requestId:randomUUID(),fileId:(await(await fetch(read.path,{headers:read.headers})).json()).files[0].id,actor:'reader',text:'not allowed'})})).status).toBe(403);
 await docs.setMembership(thread,doc.id,false);expect((await fetch(path+'/content',{headers:s.headers})).status).toBe(410);
},60000);
