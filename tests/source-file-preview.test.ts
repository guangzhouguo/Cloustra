import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from 'node:http';
import express from 'express';
import {expect,it} from 'vitest';
import {UwDocuments} from '../src/server/uw/documents';
import {uwDocumentRoutes} from '../src/server/uw/document-routes';

it('keeps an empty source preview read-only until explicit enrollment enables managed editing',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'source-file-preview-')),thread='11111111-1111-4111-8111-111111111111';
 const documents=new UwDocuments({directory,python:'/missing-python'}),app=express();app.use(express.json());
 app.use('/api/uw',uwDocumentRoutes({documents,resolveSource:async()=>({bytes:Buffer.alloc(0),name:'empty.ts'})}));
 const server=createServer(app);await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 try{
  const origin=`http://127.0.0.1:${(server.address() as {port:number}).port}`,base=`/api/uw/codex/sessions/${thread}/documents`;
  const post=(path:string)=>fetch(origin+base+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({url:'/api/session-images/empty-source'})});
  const lookup=await post('/resolve');expect(lookup.status).toBe(200);expect(await lookup.json()).toEqual({document:null});
  const opened=await post('/preview');expect(opened.status).toBe(200);const doc=await opened.json();expect(doc).toMatchObject({name:'empty.ts',kind:'file',textKind:'txt',textEditing:false});
  const content=await fetch(origin+base+'/previews/'+doc.id+'/text?revision=0');expect(content.status).toBe(200);expect(await content.json()).toMatchObject({kind:'txt',text:'',revision:0});
  expect((await documents.list(thread)).items).toEqual([]);
  const added=await documents.openBytes(thread,Buffer.alloc(0),'empty.ts');expect((await documents.textContent(thread,added.id)).text).toBe('');expect((await documents.saveText(thread,added.id,{requestId:'22222222-2222-4222-8222-222222222222',revision:0,text:'change'})).revision).toBe(1);expect((await documents.download(thread,added.id,0)).bytes.length).toBe(0);expect((await documents.textContent(thread,added.id,1)).text).toBe('change');
  await expect(documents.resolveBytes(thread,Buffer.alloc(0),'empty.bin')).rejects.toMatchObject({status:413});
 }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));await rm(directory,{recursive:true,force:true});}
});

it('locates a session-relative file without importing it or reading its contents',async()=>{
 const {writeFile,realpath}=await import('node:fs/promises');
 const dir=await mkdtemp(join(tmpdir(),'chat-location-'));
 const thread='11111111-1111-4111-8111-111111111111';
 const documents=new UwDocuments({directory:join(dir,'documents'),resolveCwd:async()=>dir});
 try{
  const path=join(dir,'中文 # report.pdf');await writeFile(path,'');
  expect(await documents.fileLocation(thread,'中文 # report.pdf')).toBe(await realpath(path));
  await expect(documents.fileLocation(thread,'missing.pdf')).rejects.toMatchObject({status:404});
  await expect(documents.fileLocation(thread,'.')).rejects.toMatchObject({status:400});
 }finally{await rm(dir,{recursive:true,force:true});}
});

it('returns only the file location for the selected source and distinguishes embedded from unknown files',async()=>{
 const {writeFile,realpath}=await import('node:fs/promises');
 const root=await mkdtemp(join(tmpdir(),'source-location-')),id='11111111-1111-4111-8111-111111111111';
 const path=join(root,'report.txt');await writeFile(path,'content');
 const documents=new UwDocuments({directory:join(root,'documents'),resolveCwd:async()=>root}),app=express();
 app.use(express.json());app.use('/api/uw',uwDocumentRoutes({documents,
  locateSource:async(thread,url)=>thread===id?(url==='/api/session-images/embedded'?null:url==='/api/session-images/file'?path:undefined):undefined,
  resolveSource:async()=>{throw new Error('Unexpected content read');}
 }));
 const server=createServer(app);await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 const post=(url:string,thread=id)=>fetch(`http://127.0.0.1:${(server.address() as {port:number}).port}/api/uw/codex/sessions/${thread}/documents/location`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({url})});
 try{
  expect(await (await post('/api/session-images/file')).json()).toEqual({path:await realpath(path)});
  expect(await (await post('/api/session-images/embedded')).json()).toEqual({path:null});
  expect((await post('/api/session-images/file','22222222-2222-4222-8222-222222222222')).status).toBe(404);
 }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));await rm(root,{recursive:true,force:true});}
});
