import {afterEach,beforeEach,expect,it} from 'vitest';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {createServer,type Server} from 'node:http';
import express from 'express';
import {UwDocuments} from '../src/server/uw/documents';
import {uwDocumentRoutes} from '../src/server/uw/document-routes';
import {decodeText,encodeText,textSaveSchema} from '../src/server/uw/text-content';
import {isAllowedPublicRequest} from '../src/server/public-policy';
const thread='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222';
let home:string,documents:UwDocuments,server:Server|undefined;
const options=()=>({directory:join(home,'documents'),python:'/missing-python',soffice:'/missing-libreoffice'});
beforeEach(async()=>{home=await mkdtemp(join(tmpdir(),'magic-text-'));documents=new UwDocuments(options());});
afterEach(async()=>{if(server){server.closeAllConnections();await new Promise<void>(resolve=>server!.close(()=>resolve()));server=undefined;}await rm(home,{recursive:true,force:true});});
it('opens Markdown and TXT without document runtimes and retains source, original and saved revisions',async()=>{
 const source=join(home,'说明.MD'),original=Buffer.from('# 原文\r\n中文 **说明**\r\n');await writeFile(source,original);
 const doc=await documents.open(thread,source);expect(doc).toMatchObject({kind:'file',textKind:'md',pageCount:0});
 expect(await documents.textContent(thread,doc.id,0)).toMatchObject({text:'# 原文\n中文 **说明**\n',encoding:'UTF-8'});
 const saved=await documents.saveText(thread,doc.id,{requestId:randomUUID(),revision:0,text:'# 修改\n新内容\n'});
 expect(saved.revision).toBe(1);expect(await readFile(source)).toEqual(original);expect((await documents.downloadOriginal(thread,doc.id)).bytes).toEqual(original);
 expect((await documents.download(thread,doc.id,1)).bytes.toString()).toBe('# 修改\r\n新内容\r\n');
 expect((await documents.textContent(thread,doc.id,0)).text).toContain('原文');expect((await documents.textContent(thread,doc.id,1)).text).toContain('修改');
 const copy=await documents.addFromLibrary(other,thread,doc.id);expect(copy.textKind).toBe('md');expect((await documents.textContent(other,copy.id)).text).toContain('修改');
 const dispatch=await documents.buildDispatch(thread,doc.id,1,{requestId:randomUUID()});const frozen=/文件：[^\n]*\]\(<([^>]+)>\)/.exec(dispatch.text)![1];expect(await readFile(frozen,'utf8')).toBe('# 修改\r\n新内容\r\n');expect(dispatch.attachmentIds).toBeUndefined();
 await writeFile(source,'# 外部更新');await documents.refresh(thread);expect((await documents.list(thread)).items).toHaveLength(2);expect((await documents.textContent(thread,doc.id,1)).text).toContain('修改');
 const txt=await documents.openBytes(thread,Buffer.from('BM 文本中的 %PDF- 不是图片或 PDF'),'note.TXT');expect(txt.textKind).toBe('txt');
 expect((await documents.textContent(thread,txt.id)).text).toContain('BM 文本');
});
it.each(['md','txt','ts','tsx','js','py','json','yaml','sh','html'])('reads a disposable %s preview without adding membership or enabling text writes',async kind=>{
 const source=join(home,'SKILL.'+kind),text='# 中文预览\n\n原文件 **保留**\n';await writeFile(source,text);
 const app=express();app.use(express.json());app.use('/api/uw',uwDocumentRoutes({documents}));
 app.use((error:Error&{status?:number},_req:express.Request,res:express.Response,_next:express.NextFunction)=>res.status(error.status??400).json({error:error.message}));
 server=createServer(app);await new Promise<void>(resolve=>server!.listen(0,'127.0.0.1',resolve));const origin=`http://127.0.0.1:${(server.address() as {port:number}).port}`,base=`/api/uw/codex/sessions/${thread}/documents`;
 const opened=await fetch(origin+base+'/preview',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({path:source})});expect(opened.status).toBe(200);const doc=await opened.json();
 expect(doc.textKind).toBe(kind==='md'?'md':'txt');
 const path=base+'/previews/'+doc.id+'/text?revision=0',read=await fetch(origin+path);expect(read.status).toBe(200);expect(await read.json()).toMatchObject({threadId:thread,documentId:doc.id,revision:0,kind:kind==='md'?'md':'txt',text,encoding:'UTF-8'});
 expect((await fetch(origin+path.replace(thread,other))).status).toBe(404);expect((await fetch(origin+path.replace('revision=0','revision=1'))).status).toBe(400);
 expect((await fetch(origin+base+'/previews/'+doc.id+'/text',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({requestId:randomUUID(),revision:0,text:'overwrite'})})).status).toBe(404);
 expect((await documents.list(thread)).items).toEqual([]);expect(await readFile(source,'utf8')).toBe(text);
});
it('accepts empty files and saves empty content',async()=>{
 const source=join(home,'empty.txt');await writeFile(source,'');const doc=await documents.open(thread,source);expect((await documents.textContent(thread,doc.id)).text).toBe('');
 await documents.saveText(thread,doc.id,{requestId:randomUUID(),revision:0,text:'added'});
 await documents.saveText(thread,doc.id,{requestId:randomUUID(),revision:1,text:''});expect((await documents.download(thread,doc.id)).bytes.length).toBe(0);
 await expect(documents.openBytes(thread,Buffer.alloc(0),'empty.bin')).rejects.toMatchObject({status:413});
});
it('preserves BOM and UTF-16 endian order and CRLF on save',async()=>{
 for(const encoding of ['UTF-8','UTF-16LE','UTF-16BE']){
  const bytes=encodeText('原文\n第二行',{text:'',encoding,bom:true,newline:'\r\n'});const doc=await documents.openBytes(thread,bytes,encoding+'.txt');
  expect(await documents.textContent(thread,doc.id)).toMatchObject({text:'原文\n第二行',encoding});
  await documents.saveText(thread,doc.id,{requestId:randomUUID(),revision:0,text:'修改\n第三行'});
  const result=(await documents.download(thread,doc.id)).bytes;expect(decodeText(result)).toMatchObject({text:'修改\n第三行',encoding,bom:true,newline:'\r\n'});
  expect((await documents.downloadOriginal(thread,doc.id)).bytes).toEqual(bytes);
 }
});
it('serializes concurrent saves, rejects stale and cross-session operations and replays after restart',async()=>{
 const doc=await documents.openBytes(thread,Buffer.from('before'),'note.txt'),request={requestId:randomUUID(),revision:0,text:'after'};
 const results=await Promise.allSettled([documents.saveText(thread,doc.id,request),documents.saveText(thread,doc.id,{...request,requestId:randomUUID(),text:'other'})]);
 expect(results[0].status).toBe('fulfilled');expect(results[1]).toMatchObject({status:'rejected',reason:{status:409}});
 documents=new UwDocuments(options());expect((await documents.saveText(thread,doc.id,request)).revision).toBe(1);
 await expect(documents.saveText(thread,doc.id,{...request,text:'mismatch'})).rejects.toMatchObject({status:409});
 await expect(documents.textContent(other,doc.id)).rejects.toMatchObject({status:404});
 await expect(documents.saveText(other,doc.id,request)).rejects.toMatchObject({status:404});
 await expect(documents.textContent(thread,doc.id,9)).rejects.toMatchObject({status:404});
});
it('rejects binary, invalid encoding and unsafe save fields while retaining the source',async()=>{
 for(const [name,bytes,status] of [['binary.txt',Buffer.from([0,1,2]),415],['invalid.md',Buffer.from([0xff,0x01]),415]] as const){
  const doc=await documents.openBytes(thread,bytes,name);await expect(documents.textContent(thread,doc.id)).rejects.toMatchObject({status});
  await expect(documents.saveText(thread,doc.id,{requestId:randomUUID(),revision:0,text:'replace'})).rejects.toMatchObject({status});expect((await documents.downloadOriginal(thread,doc.id)).bytes).toEqual(bytes);
 }
 const request={requestId:randomUUID(),revision:0,text:'ok'};
 for(const change of [{text:'a\0b'},{path:'/tmp/arbitrary'}])expect(textSaveSchema.safeParse({...request,...change}).success).toBe(false);
 const doc=await documents.openBytes(thread,Buffer.from('data'),'file.bin');await expect(documents.textContent(thread,doc.id)).rejects.toMatchObject({status:415});
});
it('serves text read/save and empty upload over strict scoped HTTP routes allowed on paired mobile',async()=>{
 const app=express();app.use(express.json({limit:'512kb'}));app.use('/api/uw',uwDocumentRoutes({documents}));app.use((error:Error&{status?:number},_req:express.Request,res:express.Response,_next:express.NextFunction)=>res.status(error.status??400).json({error:error.message}));
 server=createServer(app);await new Promise<void>(resolve=>server!.listen(0,'127.0.0.1',resolve));const address=server.address();if(!address||typeof address==='string')throw Error('No port');
 const origin=`http://127.0.0.1:${address.port}`,base=`/api/uw/codex/sessions/${thread}/documents`;
 const uploaded=await fetch(origin+base+'/upload',{method:'POST',headers:{'Content-Type':'application/octet-stream','X-File-Name':'empty.md'},body:Buffer.alloc(0)});expect(uploaded.status).toBe(200);const doc=await uploaded.json();
 const path=base+`/${doc.id}/text`;for(const method of ['GET','POST'])expect(isAllowedPublicRequest(method,path)).toBe(true);expect(isAllowedPublicRequest('DELETE',path)).toBe(false);
 expect((await fetch(origin+path+'?revision=0')).status).toBe(200);
 const save=(suffix:string,body:object)=>fetch(origin+path+suffix,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 const request={requestId:randomUUID(),revision:0,text:'# HTTP 修改'};expect((await save('',request)).status).toBe(200);expect((await save('?path=arbitrary',request)).status).toBe(400);expect((await save('',{...request,path:'/tmp/overwrite'})).status).toBe(400);
 expect((await fetch(origin+path.replace(thread,other))).status).toBe(404);
 expect(await (await fetch(origin+base+`/${doc.id}/download?revision=1`)).text()).toBe('# HTTP 修改');
});


it('keeps source previews read only and preserves binary or unsupported originals',async()=>{
 const previews=documents.createPreviewStore();
 for(const [name,bytes,status] of [['binary.ts',Buffer.from([0,1,2]),415],['invalid.ts',Buffer.from([0xff,0x01]),415],['unknown.zip',Buffer.from('hello'),415]] as const){
  const doc=await previews.openBytes(thread,bytes,name);
  await expect(previews.textContent(thread,doc.id)).rejects.toMatchObject({status});
  expect((await previews.downloadOriginal(thread,doc.id)).bytes).toEqual(bytes);
 }
 const doc=await documents.openBytes(thread,Buffer.from('export const value = 1;'),'service.ts');
 expect(doc.textKind).toBe('txt');
 expect(doc.textEditing).toBe(true);expect((await previews.openBytes(thread,Buffer.from('readonly'),'preview.ts')).textEditing).toBe(false);
});

it('previews empty source text and treats code containing document signatures as literal text',async()=>{
 const previews=documents.createPreviewStore();
 for(const text of ['', '// %PDF- is only a code comment\n']){
  const doc=await previews.openBytes(thread,Buffer.from(text),'service.ts');
  expect(doc).toMatchObject({kind:'file',textKind:'txt',revision:0});
  expect((await previews.textContent(thread,doc.id)).text).toBe(text);
 }
 expect((await documents.list(thread)).items).toEqual([]);
});

it('previews the saved source snapshot after its original is removed and rejects cross-session snapshot URLs',async()=>{
 const source=join(home,'service.ts'),text='export const saved = 224;\n';await writeFile(source,text);
 const saved=await documents.open(thread,source);await rm(source);
 expect((await documents.resolve(thread,source))?.id).toBe(saved.id);
 const app=express();app.use(express.json());app.use('/api/uw',uwDocumentRoutes({documents}));
 app.use((error:Error&{status?:number},_req:express.Request,res:express.Response,_next:express.NextFunction)=>res.status(error.status??400).json({error:error.message}));
 server=createServer(app);await new Promise<void>(resolve=>server!.listen(0,'127.0.0.1',resolve));const origin=`http://127.0.0.1:${(server.address() as {port:number}).port}`,base=`/api/uw/codex/sessions/${thread}/documents`;
 const preview=async(endpoint:string,url:string)=>fetch(origin+endpoint+'/preview',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({url})});
 const opened=await preview(base,base+'/'+saved.id+'/download?revision=0');expect(opened.status).toBe(200);const doc=await opened.json();
 const content=await fetch(origin+base+'/previews/'+doc.id+'/text?revision=0');expect(content.status).toBe(200);expect((await content.json()).text).toBe(text);
 expect((await preview(base.replace(thread,other),base+'/'+saved.id+'/download?revision=0')).status).toBe(404);
 expect((await preview(base.replace(thread,other),base.replace(thread,other)+'/'+saved.id+'/download?revision=0')).status).toBe(404);
 expect((await documents.list(thread)).items.map(item=>item.id)).toEqual([saved.id]);expect((await documents.downloadOriginal(thread,saved.id)).bytes.toString()).toBe(text);
});

it.each(['analysis.py','service.ts'])('edits %s in Magic Space without executing content',async name=>{
 const bytes=Buffer.from('const sample = "<script>globalThis.executed = true</script>";\n'),doc=await documents.openBytes(thread,bytes,name,{convertToPages:false});expect(doc.textKind).toBe('txt');expect((await documents.textContent(thread,doc.id,0)).text).toBe(bytes.toString());expect((await documents.saveText(thread,doc.id,{requestId:randomUUID(),revision:0,text:'overwrite'})).revision).toBe(1);expect((await documents.download(thread,doc.id,0)).bytes).toEqual(bytes);expect((await documents.download(thread,doc.id,1)).bytes.toString()).toBe('overwrite');
});
it('adds code viewing to old immutable history descriptors without rewriting history or adding a version',async()=>{
 const doc=await documents.openBytes(thread,Buffer.from('export const old = 1;'),'old.ts'),history=await documents.history(thread,doc.id),current=await documents.get(thread,doc.id),path=join(home,'documents','.history',thread,current.sourceKey!,history.currentVersionId,'state.json'),state=JSON.parse(await readFile(path,'utf8'));delete state.document.textKind;await writeFile(path,JSON.stringify(state));const before=await readFile(path);
 expect((await new UwDocuments(options()).get(thread,doc.id)).textKind).toBe('txt');expect(await readFile(path)).toEqual(before);expect((await documents.history(thread,doc.id)).currentVersionId).toBe(history.currentVersionId);
});
it('clears a recovered source warning even when an old immutable snapshot contains the warning',async()=>{
 const source=join(home,'source.txt');await writeFile(source,'unchanged');const doc=await documents.open(thread,source),manifest=join(home,'documents',doc.id,'manifest.json'),record=JSON.parse(await readFile(manifest,'utf8'));record.sourceError='old update warning';record.sourceMissing=true;await writeFile(manifest,JSON.stringify(record));const history=await documents.history(thread,doc.id),current=await documents.get(thread,doc.id),snapshot=join(home,'documents','.history',thread,current.sourceKey!,history.currentVersionId,'state.json'),before=await readFile(snapshot);await documents.refresh(thread);
 expect(await documents.get(thread,doc.id)).toMatchObject({sourceMissing:false});expect((await documents.get(thread,doc.id)).sourceError).toBeUndefined();expect(await readFile(snapshot)).toEqual(before);
});
