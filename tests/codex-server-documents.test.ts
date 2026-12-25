import sharp from 'sharp';
import {UwStore} from '../src/server/uw/store';
import {UwService} from '../src/server/uw/service';
import {createServerUwPorts} from '../src/server/agent-workbench/uw-ports';
import {CodexImages} from '../src/server/codex-images';
import {SessionFileInputs} from '../src/server/uw/session-file-inputs';
import {it,expect,vi} from 'vitest';
import {mkdtempSync,rmSync,writeFileSync,readFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {join} from 'node:path';import {tmpdir} from 'node:os';import {randomUUID} from 'node:crypto';
import {CodexServerService} from '../src/server/agent-workbench/service';
import {CodexServerStore} from '../src/server/agent-workbench/store';
import type {ServerRpc,RpcEvent} from '../src/server/agent-workbench/connection';
import {SessionFileStore} from '../src/server/uw/session-files';import {UwDocuments} from '../src/server/uw/documents';
import {Store} from '../src/server/store';import {CodexAdapter} from '../src/server/adapters/codex';import {createApp} from '../src/server/app';
it('opens and dispatches Server files through existing HTTP document routes and refreshes one source without the desktop bridge',async()=>{
 const root=mkdtempSync(join(tmpdir(),'server-documents-')),store=new Store(join(root,'app.sqlite'));
 let listener:(e:RpcEvent)=>void=()=>{},turns:Record<string,any>[]=[];
 const rpc:ServerRpc={onEvent(fn){listener=fn;return ()=>{};},respond(){},reject(){},close(){},async request<T>(method:string,params:Record<string,unknown>={}):Promise<T>{
  if(method==='account/read')return {account:{type:'chatgpt'}} as T;
  if(method==='model/list')return {data:[{model:'test',displayName:'Test',isDefault:true,defaultReasoningEffort:'low',supportedReasoningEfforts:[{reasoningEffort:'low'}]}]} as T;
  if(method==='thread/start')return {thread:{id:'native-test'}} as T;
  if(method==='turn/start'){turns.push(params);return {turn:{id:'turn-1',status:'inProgress'}} as T;}return {} as T;
 }};
 const service=new CodexServerService({rpc,store:new CodexServerStore(join(root,'server.sqlite')),directory:root,projects:()=>[],documentInputs:async(id,r)=>({images:await inputs.resolveImages(id,r.requestId,r.attachmentIds??[]),writableRoots:await documents.dispatchDirectories(id,r.requestId,false)})});
 const assertThread=async(id:string)=>{if(!service.hasSession(id))throw Object.assign(Error('missing'),{status:404});};
 const files=new SessionFileStore({dataDir:root,assertThread,readContext:async id=>service.fileContext(id)}),documents=new UwDocuments({directory:join(root,'documents'),sessionFiles:files,assertThread,resolveCwd:async id=>service.fileContext(id).cwd});
 const images=new CodexImages({dataDir:root,store,sessionFiles:files}),inputs=new SessionFileInputs({dataDir:root,files,images,documents});
 const adapter=new CodexAdapter({codexHome:join(root,'empty')}),legacy=vi.spyOn(adapter,'read').mockRejectedValue(Error('Desktop not connected'));
 const uwStore=new UwStore(join(root,'uw.sqlite')),uw=new UwService({store:uwStore,...createServerUwPorts(service,adapter,{status:async()=>{throw Error('Desktop unavailable');},send:async()=>{throw Error('Desktop unavailable');},list:()=>[],reconcile:async()=>{}}),projectRoot:root,dataDir:root,driverFactory:async()=>({decide:async()=>({kind:'finish',message:'已读取 Server 会话'}),close:async()=>{}})});
 const app=createApp({store,uw,codexServer:service,uwDocuments:documents,sessionFiles:files,sessionInputs:inputs,adapter,projectRoot:root,dataDir:root,credentialConfigured:false,token:'test',runtime:{send:async()=>{throw Error('unused');},stop:async()=>{},close:async()=>{}}});
 const server=createServer(app);await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const base=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
 const request=async(path:string,body?:unknown)=>{const r=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json','X-Butler-Token':'test'},...(body===undefined?{}:{body:JSON.stringify(body)})});return {status:r.status,value:await r.json()};};
 try{
  expect((await request('/api/codex-server/connect',{})).status).toBe(200);
  const s=(await request('/api/codex-server/sessions',{requestId:randomUUID(),title:'Mspace',projectId:null})).value;
  const other=service.create({requestId:randomUUID(),title:'Other',projectId:null});
  const uwView=await request(`/api/uw/codex/sessions/${s.id}?pages=true`);expect(uwView.status,JSON.stringify(uwView.value)).toBe(200);expect(uwView.value.session.title).toBe('Mspace');
  const source=join(root,'source.txt');writeFileSync(source,'before');
  const url=`/api/uw/codex/sessions/${s.id}/documents`,opened=await request(url+'/open',{path:source});expect(opened.status).toBe(200);const doc=opened.value;
  expect(doc.sourcePath).toContain('/sessions/'+s.id+'/files/');
  const input={requestId:randomUUID(),revision:doc.revision,note:'change test file'};
  const sent=await request(url+'/'+doc.id+'/send',input);expect(sent.status,JSON.stringify(sent.value)).toBe(202);expect(sent.value.requestId).toBe(input.requestId);
  await request(url+'/'+doc.id+'/send',input);await vi.waitFor(()=>expect(turns).toHaveLength(1));expect(turns[0].threadId).toBe('native-test');expect(turns[0].input[0].text).toContain('change test file');
  const outputs=turns[0].sandboxPolicy.writableRoots;expect(outputs).toHaveLength(1);writeFileSync(join(outputs[0],'result.txt'),'after');
  listener({method:'turn/completed',params:{threadId:'native-test',turn:{id:'turn-1',status:'completed',items:[]}}});
  const receipts=await request(`/api/apps/codex/sessions/${s.id}/deliveries?requestIds=${input.requestId}`);expect(receipts.value).toEqual([expect.objectContaining({requestId:input.requestId,status:'completed'})]);
  const refreshed=await request(url+'/refresh',{});expect(refreshed.status).toBe(200);expect(refreshed.value.items).toHaveLength(1);expect(refreshed.value.items[0].id).toBe(doc.id);expect(readFileSync(doc.sourcePath,'utf8')).toBe('after');
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aSxkAAAAASUVORK5CYII=','base64'),savedPath=join(root,'generated.png');writeFileSync(savedPath,png);
  listener({method:'item/completed',params:{threadId:'native-test',turnId:'turn-1',item:{id:'image',type:'imageGeneration',status:'completed',savedPath,result:png.toString('base64')}}});
  const withImage=await request(`/api/codex-server/sessions/${s.id}`),image=withImage.value.messages.find((m:any)=>m.id==='image').images[0];
  const fetched=await fetch(base+image.url);expect(fetched.status).toBe(200);expect(fetched.headers.get('content-type')).toContain('image/png');expect(Buffer.from(await fetched.arrayBuffer())).toEqual(png);
  expect(JSON.stringify(withImage.value)).not.toContain(savedPath);
  const plain=await request(`/api/codex-server/sessions/${s.id}/messages`,{requestId:randomUUID(),text:'ordinary message',model:'test',effort:'low'});
  expect(plain.status,JSON.stringify(plain.value)).toBe(200);await vi.waitFor(()=>expect(turns).toHaveLength(2));expect(turns[1].sandboxPolicy).toBeUndefined();
  listener({method:'turn/completed',params:{threadId:'native-test',turn:{id:'turn-1',status:'completed',items:[]}}});
  const upload=await images.save(await sharp({create:{width:2,height:2,channels:3,background:'#428577'}}).png().toBuffer(),'input.png',{threadId:s.id}),messageRequestId=randomUUID();
  const prepared=await request(url+'/inputs',{requestId:randomUUID(),messageRequestId,imageIds:[upload.id],documentIds:[]});expect(prepared.status).toBe(200);
  const imageOnly=await request(`/api/codex-server/sessions/${s.id}/messages`,{requestId:messageRequestId,text:'',model:'test',effort:'low',attachmentIds:prepared.value.attachmentIds});
  expect(imageOnly.status,JSON.stringify(imageOnly.value)).toBe(200);await vi.waitFor(()=>expect(turns).toHaveLength(3));expect(turns[2].input).toEqual([{type:'localImage',path:expect.any(String)}]);expect(imageOnly.value.messages.at(-1).images).toHaveLength(1);expect(turns[2].sandboxPolicy).toBeUndefined();


  const imageDoc=await request(url+'/open',{url:image.url});expect(imageDoc.status,JSON.stringify(imageDoc.value)).toBe(200);
  const again=await request(url+'/open',{url:image.url});expect(again.value.id).toBe(imageDoc.value.id);
  expect((await request(`/api/uw/codex/sessions/${other.id}/documents/${doc.id}`)).status).toBe(404);expect(legacy).not.toHaveBeenCalled();
 }finally{await uw.close();uwStore.close();server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));app.locals.closeUploadTransfers();service.close();files.close();store.close();rmSync(root,{recursive:true,force:true});}
});
