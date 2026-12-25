import {afterEach,expect,it} from 'vitest';
import {mkdtemp,mkdir,open,rm,writeFile} from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {request as httpRequest} from 'node:http';
import {createApp} from '../src/server/app';
import {createPublicServer} from '../src/server/public-routes';
import {PublicAccess} from '../src/server/public-access';
import {Store} from '../src/server/store';
import {CodexAdapter} from '../src/server/adapters/codex';
import {UwDocuments} from '../src/server/uw/documents';
import {matchRemoteCall} from '../src/shared/remote/registry';
import {DirectTransfers} from '../src/server/direct-transfers';
import {SessionFileStore} from '../src/server/uw/session-files';
import {FileLibrary} from '../src/server/uw/file-library';
import {blankOfficeFile} from '../src/client/blank-office';
import type {RemoteContext} from '../src/server/remote/types';

const thread='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222';
const cleanup:Array<()=>Promise<void>>=[];
afterEach(async()=>{for(const close of cleanup.splice(0))await close();});
async function fixture(sessionOwned=false,registeredOnly=false){
 const root=await mkdtemp(join(tmpdir(),'source-download-')),home=join(root,'home');await mkdir(home);
 const path=join(home,'安装包 %.zip'),handle=await open(path,'w');
 await handle.truncate(51*1024*1024);await handle.write(Buffer.from('PK synthetic archive'),0,20,0);await handle.write(Buffer.from('end'),0,3,51*1024*1024-3);await handle.close();
 const origin='https://butler.example.test',basePath='/computers/'+randomUUID();
 await writeFile(join(root,'cloud-inbox.json'),JSON.stringify({origin,basePath,secret:'s'.repeat(43)}),{mode:0o600});
 const files=sessionOwned?new SessionFileStore({dataDir:root,assertThread:()=>{},readContext:async id=>({sessionId:id,cwd:home,projectRoots:[home]})}):undefined;
 const documents=new UwDocuments({directory:join(root,'documents'),sessionFiles:files,python:'/missing-python',soffice:'/missing-soffice',resolveCwd:async()=>home,assertThread:async id=>{if(id!==thread)throw Object.assign(Error('Unknown synthetic session'),{status:404});}});
 const readSession=async(id:string)=>({session:{id,provider:'codex',archived:false,cwd:home},items:[{role:'assistant',text:`[安装包 %.zip](<${encodeURI(path)}>)`}]}) as any;
 if(registeredOnly)await new FileLibrary(documents,undefined,join(root,'file-manager.json.sources')).observe(await readSession(thread),[],true);
 let sourceReads=0;const read=registeredOnly?async()=>{sourceReads++;throw Error('A catalogue must not read chat history');}:readSession;
 const access=new PublicAccess({dataDir:root,origin,basePath}),store=new Store(join(root,'state.sqlite'));
 const app=createApp({onFileReferenceObserved:registeredOnly?()=>{}:undefined,store,uwDocuments:documents,adapter:Object.assign(new CodexAdapter({codexHome:join(root,'empty')}),{read}),projectRoot:root,dataDir:root,credentialConfigured:false,token:'local-fixture',publicAccess:access,runtime:{send:async()=>{throw Error('unused');},stop:async()=>{},close:async()=>{}}});
 const server=createPublicServer(app);await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));
 cleanup.push(async()=>{server.closeAllConnections();await new Promise<void>(done=>server.close(()=>done()));app.locals.closeUploadTransfers();await app.locals.closeFriends?.();await app.locals.closeMspaceShares?.();await app.locals.closeSponsoredAgents?.();await documents.close();files?.close();store.close();await rm(root,{recursive:true,force:true,maxRetries:3,retryDelay:50});});
 const base=`http://127.0.0.1:${(server.address() as {port:number}).port}`,remote={Host:'butler.example.test',Origin:origin,'Content-Type':'application/json'};
 const request=(path:string,headers:Record<string,string>={},body?:unknown)=>new Promise<{status:number;body:any;headers:import('node:http').IncomingHttpHeaders}>((resolve,reject)=>{
  const req=httpRequest(base+path,{method:body?'POST':'GET',headers:{...remote,...headers}},res=>{const chunks:Buffer[]=[];res.on('data',chunk=>chunks.push(chunk));res.on('error',reject);res.on('end',()=>{const bytes=Buffer.concat(chunks);resolve({status:res.statusCode!,body:String(res.headers['content-type']).includes('application/json')?JSON.parse(bytes.toString()):bytes,headers:res.headers});});});req.on('error',reject);req.end(body?JSON.stringify(body):undefined);
 });
 const invite=access.createInvite(),paired=await request('/api/mobile/pair',{}, {invite:invite.token,deviceName:'Synthetic phone'});expect(paired.status).toBe(200);
 const Cookie=paired.headers['set-cookie']![0].split(';')[0],bootstrap=await request('/api/bootstrap',{Cookie});
 const headers={Cookie,'X-Butler-Token':bootstrap.body.csrfToken as string},docBase=`/api/uw/codex/sessions/${thread}/documents`,download=docBase+'/source/download?'+new URLSearchParams({path});
 return {root,home,path,app,documents,request,headers,docBase,download,access,base,remote,sourceReads:()=>sourceReads};
}

it('downloads an archive larger than the preview limit through the paired public HTTP route without previewing or enrolling it',async()=>{
 const f=await fixture();
 expect((await f.request(f.docBase+'/preview',f.headers,{path:f.path})).status).toBe(413);
 const result=await f.request(f.download,f.headers);expect(result.status).toBe(200);
 expect(result.headers['content-type']).toContain('application/octet-stream');expect(result.headers['content-disposition']).toContain(encodeURIComponent('安装包 %.zip'));
 expect(result.body.length).toBe(51*1024*1024);expect(result.body.subarray(0,20).toString()).toBe('PK synthetic archive');expect(result.body.subarray(-3).toString()).toBe('end');
 expect(await f.documents.list(thread)).toEqual({items:[]});
});

it('does not complete an HTTP download if the source changes after streaming starts',async()=>{
 const f=await fixture();let mutated=false;
 const result=await new Promise<{complete:boolean;size:number}>((resolve,reject)=>{
  const req=httpRequest(f.base+f.download,{headers:{...f.remote,...f.headers}},res=>{
   let size=0;expect(res.statusCode).toBe(200);
   res.on('data',(chunk:Buffer)=>{
    size+=chunk.length;if(mutated)return;mutated=true;res.pause();
    void (async()=>{const handle=await open(f.path,'r+');try{await handle.write(Buffer.alloc(65536,66),0,65536,51*1024*1024-65536);}finally{await handle.close();}res.resume();})().catch(reject);
   });
   res.on('error',()=>{});res.on('close',()=>resolve({complete:res.complete,size}));
  });req.on('error',reject);req.end();
 });
 expect(mutated).toBe(true);expect(result.complete).toBe(false);expect(result.size).toBeLessThan(51*1024*1024);
});

it('keeps large archives available in file management and downloads from its menu without importing them',async()=>{
 const f=await fixture(),catalog=await f.request(f.docBase+'/manager',f.headers);
 expect(catalog.status).toBe(200);const file=catalog.body.items.find((item:any)=>item.name==='安装包 %.zip');expect(file).toMatchObject({available:true,size:51*1024*1024});
 const result=await f.request(f.docBase+'/manager/download?'+new URLSearchParams({id:file.id}),f.headers);
 expect(result.status).toBe(200);expect(result.body.length).toBe(51*1024*1024);expect(await f.documents.list(thread)).toEqual({items:[]});
 const doc=await f.documents.openBytes(thread,Buffer.from('saved bytes'),'saved.zip');
 const saved=await f.request(f.docBase+'/manager/download?'+new URLSearchParams({id:`saved:${thread}:${doc.id}`}),f.headers);
 expect(saved.status).toBe(200);expect(saved.body.toString()).toBe('saved bytes');
 expect((await f.request(f.docBase+'/manager/download?id=agent:unknown',f.headers)).status).toBe(404);
});

it('serves the paired catalogue and archive download directly from existing registration without scanning chat',async()=>{
 const f=await fixture(false,true),catalog=await f.request(f.docBase+'/manager',f.headers);expect(catalog.status).toBe(200);
 const file=catalog.body.items.find((item:any)=>item.name==='安装包 %.zip');expect(file).toMatchObject({available:true,type:'archive'});
 const result=await f.request(f.docBase+'/manager/download?'+new URLSearchParams({id:file.id}),f.headers);expect(result.status).toBe(200);expect(result.body.length).toBe(51*1024*1024);expect(f.sourceReads()).toBe(0);expect((await f.documents.list(thread)).items).toEqual([]);
});

it('retains pairing, session, regular-file and transfer-size checks for source downloads',async()=>{
 const f=await fixture();expect((await f.request(f.download)).status).toBe(401);
 expect((await f.request(f.download.replace(thread,other),f.headers)).status).toBe(404);
 for(const [path,status]of [[f.home,400],[join(f.home,'missing.zip'),404]] as const)expect((await f.request(f.docBase+'/source/download?'+new URLSearchParams({path}),f.headers)).status).toBe(status);
 const large=join(f.home,'over-transfer-limit.zip'),handle=await open(large,'w');await handle.truncate(4*1024**3+1);await handle.close();
 expect((await f.request(f.docBase+'/source/download?'+new URLSearchParams({path:large}),f.headers)).status).toBe(413);
 const empty=join(f.home,'empty.bin');await writeFile(empty,'');const downloaded=await f.request(f.docBase+'/source/download?'+new URLSearchParams({path:empty}),f.headers);expect(downloaded.status).toBe(200);expect(downloaded.body.length).toBe(0);
 f.access.revoke(f.access.getSession(f.headers.Cookie)!.id);expect((await f.request(f.download,f.headers)).status).toBe(401);
});

it('downloads a saved Office source without its Office preview runtime',async()=>{
 const f=await fixture(true),bytes=Buffer.from(await blankOfficeFile('word','report.docx').arrayBuffer());
 const doc=await f.documents.attachBytes(thread,bytes,'report.docx',{convertToPages:false});
 // Missing renderers leave enrolled Office originals available as generic files.
 expect((await f.documents.setMembership(thread,doc.id,true)).items).toContainEqual(expect.objectContaining({id:doc.id,kind:'file'}));
 expect(await f.documents.get(thread,doc.id)).toMatchObject({id:doc.id,name:'report.docx',kind:'file',pageCount:0});
 const result=await f.request(f.docBase+'/manager/download?'+new URLSearchParams({id:`saved:${thread}:${doc.id}`}),f.headers);
 expect(result.status).toBe(200);expect(result.body).toEqual(bytes);
});

it('freezes an authorized large source for direct transfer and rejects an intervening same-size replacement',async()=>{
 const f=await fixture(),call=matchRemoteCall('GET',f.download);expect(call).not.toBeNull();
 const context:RemoteContext={accessMode:'local',csrfToken:'local-fixture',principal:{computerId:randomUUID(),sessionId:randomUUID(),origin:'https://butler.example.test',preview:false},signal:new AbortController().signal,assertAuthorized(){}};
 const transfers=new DirectTransfers({dataDir:join(f.root,'transfer'),finalize:async()=>{throw Error('unused');},lookupReceipt:async()=>undefined,resolveFile:async(call,context)=>{const result=await f.app.locals.executeRemote(call,context);if(result.kind!=='file')throw Error(JSON.stringify(result));return result.file;}});
 try{
  const manifest=await transfers.openDownload(context,call!);expect(manifest.size).toBe(51*1024*1024);
  const hash=createHash('sha256');for await(const chunk of createReadStream(f.path))hash.update(chunk);expect(manifest.sha256).toBe(hash.digest('hex'));
  const outcome=await f.app.locals.executeRemote(call,context);expect(outcome.kind).toBe('file');
  if(outcome.kind!=='file')throw Error('Expected source file');
  const changed=new DirectTransfers({dataDir:join(f.root,'changed'),finalize:async()=>{throw Error('unused');},lookupReceipt:async()=>undefined,resolveFile:async()=>outcome.file});
  try{const handle=await open(f.path,'r+');await handle.write(Buffer.from('changed'),0,7,0);await handle.close();await expect(changed.openDownload(context,call!)).rejects.toMatchObject({code:'DIRECT_SOURCE_CHANGED'});}finally{changed.close();}
 }finally{transfers.close();}
});
