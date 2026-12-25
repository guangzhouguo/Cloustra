import {afterEach,beforeEach,expect,it} from 'vitest';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {createServer,type Server} from 'node:http';
import express from 'express';
import {UwDocuments} from '../src/server/uw/documents';
import {SessionFileStore} from '../src/server/uw/session-files';
import {uwDocumentRoutes} from '../src/server/uw/document-routes';
import {decodeText,encodeText} from '../src/server/uw/text-content';
import {matchRemoteCall,remoteContract} from '../src/shared/remote/registry';
const thread='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222';
let home:string,documents:UwDocuments,server:Server,origin:string;
const options=()=>({directory:join(home,'documents'),python:'/missing-python',soffice:'/missing-libreoffice'});
beforeEach(async()=>{
 home=await mkdtemp(join(tmpdir(),'script-editing-'));documents=new UwDocuments(options());
 const app=express();app.use(express.json({limit:'512kb'}));app.use('/api/uw',uwDocumentRoutes({documents}));
 app.use((error:Error&{status?:number},_req:express.Request,res:express.Response,_next:express.NextFunction)=>res.status(error.status??400).json({error:error.message}));
 server=createServer(app);await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));origin=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
});
afterEach(async()=>{server.closeAllConnections();await new Promise<void>(done=>server.close(()=>done()));await documents.close();await rm(home,{recursive:true,force:true});});
const base=(id=thread)=>`/api/uw/codex/sessions/${id}/documents`;
const post=(path:string,body:unknown)=>fetch(origin+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});

it('edits Python through the same M revision path and preserves its extension, BOM and newline bytes',async()=>{
 const original=encodeText('print("原文")\n',{text:'',encoding:'UTF-16BE',bom:true,newline:'\r\n'});
 const doc=await documents.openBytes(thread,original,'sample.py');expect(doc.textEditing).toBe(true);
 const request={requestId:randomUUID(),revision:0,text:'print("修改")\n'};
 const saved=await post(`${base()}/${doc.id}/text`,request);expect(saved.status).toBe(200);expect(await saved.json()).toMatchObject({id:doc.id,name:'sample.py',revision:1,textEditing:true});
 const bytes=(await documents.download(thread,doc.id,1)).bytes;expect(decodeText(bytes)).toMatchObject({text:request.text,encoding:'UTF-16BE',bom:true,newline:'\r\n'});
 expect((await documents.downloadOriginal(thread,doc.id)).bytes).toEqual(original);
 expect((await post(`${base()}/${doc.id}/text`,request)).status).toBe(200);
 expect((await post(`${base()}/${doc.id}/text`,{...request,requestId:randomUUID(),text:'stale'})).status).toBe(409);
 expect((await post(`${base(other)}/${doc.id}/text`,request)).status).toBe(404);
});

it('creates empty PY once, replays the original receipt after restart, and separates new drafts with the same name',async()=>{
 const request={requestId:randomUUID(),name:'empty.py',text:''};
 const first=await post(base()+'/text/create',request);expect(first.status).toBe(200);const doc=await first.json();expect(doc).toMatchObject({name:'empty.py',revision:0,textEditing:true});
 expect((await documents.download(thread,doc.id)).bytes.length).toBe(0);
 const reopened=new UwDocuments(options());
 try{expect(await reopened.createText(thread,request)).toEqual(doc);}finally{await reopened.close();}
 const replay=await post(base()+'/text/create',request);expect(replay.status).toBe(200);expect(await replay.json()).toEqual(doc);
 expect((await post(base()+'/text/create',{...request,text:'changed'})).status).toBe(409);
 const second=await post(base()+'/text/create',{...request,requestId:randomUUID()});expect(second.status).toBe(200);expect((await second.json()).id).not.toBe(doc.id);
 expect((await documents.list(thread)).items).toHaveLength(2);
});

it('rejects unsafe names, unsupported types and binary or oversized text without admitting a file',async()=>{
 for(const patch of [{name:'../oops.py'},{name:'a/b.py'},{name:'a\\b.py'},{name:'hidden\u0000.py'},{name:'.env'},{name:'file.bin'},{text:'\0'},{text:'中'.repeat(44000)}]){
  const response=await post(base()+'/text/create',{requestId:randomUUID(),name:'ok.py',text:'safe',...patch});expect(response.status).toBe(400);
 }
 expect((await documents.list(thread)).items).toEqual([]);
 const binary=await documents.openBytes(thread,Buffer.from([0,1,2]),'binary.py');
 expect((await post(`${base()}/${binary.id}/text`,{requestId:randomUUID(),revision:0,text:'replace'})).status).toBe(415);
 expect((await documents.downloadOriginal(thread,binary.id)).bytes).toEqual(Buffer.from([0,1,2]));
 const large=await documents.openBytes(thread,Buffer.alloc(128*1024+1,65),'large.py');
 // Large existing-document editing was enabled in ed3b37a; creation still has its separate budget.
 expect((await post(`${base()}/${large.id}/text`,{requestId:randomUUID(),revision:0,text:'replace'})).status).toBe(200);
 expect((await documents.download(thread,large.id,1)).bytes.toString()).toBe('replace');
 expect((await documents.downloadOriginal(thread,large.id)).bytes.length).toBe(128*1024+1);
});

it('advertises the same strict receipt-owned text creation operation for HTTP and direct calls',()=>{
 const body={requestId:randomUUID(),name:'new.py',text:'print(1)'};
 const call=matchRemoteCall('POST',base()+'/text/create',body);expect(call).not.toBeNull();
 expect(remoteContract(call!.operation)).toMatchObject({mutation:'receipt',receiptOwner:'domain'});
 expect(matchRemoteCall('POST',base()+'/text/create',{...body,path:'/tmp/arbitrary'})).toBeNull();
 expect(matchRemoteCall('POST',base()+'/text/create',{...body,name:'../evil.py'})).toBeNull();
});

it('keeps collision-safe real Session filenames and creation receipts stable across restart',async()=>{
 const fileOptions={dataDir:join(home,'production'),assertThread:()=>{},readContext:async(id:string)=>({sessionId:id,cwd:home,projectRoots:[] as string[]})};
 let files=new SessionFileStore(fileOptions),service=new UwDocuments({...options(),directory:join(home,'production-docs'),sessionFiles:files});
 try{
  const first=await service.createText(thread,{requestId:randomUUID(),name:'same.py',text:'first'}),request={requestId:randomUUID(),name:'same.py',text:'second'},second=await service.createText(thread,request);
  expect(second.name).toBe('same (2).py');expect(second.textCreationRequestId).toBe(request.requestId);expect(second.id).not.toBe(first.id);
  expect((await service.download(thread,first.id)).bytes.toString()).toBe('first');expect((await service.download(thread,second.id)).bytes.toString()).toBe('second');
  await service.close();files.close();files=new SessionFileStore(fileOptions);service=new UwDocuments({...options(),directory:join(home,'production-docs'),sessionFiles:files});
  expect(await service.createText(thread,request)).toEqual(second);expect((await service.list(thread)).items).toHaveLength(2);expect(await readFile(first.sourcePath,'utf8')).toBe('first');
 }finally{await service.close();files.close();}
});
