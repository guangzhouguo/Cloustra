import {createServer} from 'node:http';
import {createApp} from '../src/server/app';
import {Store} from '../src/server/store';
import type {CodexAdapter} from '../src/server/adapters/codex';
import {OrchestrationService} from '../src/server/orchestration/service';
import {execFileSync} from 'node:child_process';
import {fixturePython} from './helpers/python';
import {minimalPdf} from './helpers/minimal-pdf';
import {afterEach,expect,it} from 'vitest';
import {createHash,randomUUID} from 'node:crypto';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {HostLibrary} from '../src/server/host-library';
import {UwDocuments} from '../src/server/uw/documents';
import {FileManager} from '../src/server/uw/file-manager';
import {AgentFileLibrary,saveFileBundle,loadFileBundle} from '../src/server/orchestration/task-files';
import {readTaskFile} from '../src/server/orchestration/dsh-butler-plugin/file-tools.js';
import {OrchestrationStore} from '../src/server/orchestration/store';
import {orchestrationToolsForRun,callOrchestrationTool} from '../src/server/orchestration/tools';
import {isAllowedPublicRequest} from '../src/server/public-policy';
const dirs:string[]=[];
afterEach(async()=>{for(const dir of dirs.splice(0))await rm(dir,{recursive:true,force:true});});
async function fixture(){
 const dir=await mkdtemp(join(tmpdir(),'butler-task-files-'));dirs.push(dir);const owner=randomUUID();let denied=false;
 const docs=new UwDocuments({directory:join(dir,'docs'),assertThread:async()=>{if(denied)throw Error('archived');}});
 const manager=new FileManager(docs,undefined,{registeredOnly:true,settingsPath:join(dir,'file-manager.json')});
 const path=join(dir,'周报.txt');await writeFile(path,'原始🐈数据');await docs.open(owner,path);
 return {dir,path,docs,manager,library:new AgentFileLibrary(manager,dir),deny:()=>{denied=true;}};
}
it('resolves real manager IDs, freezes a retry and isolates the native command and worker tools',async()=>{
 const f=await fixture(),req=randomUUID(),catalog=await f.library.list('周报',0);expect(catalog.items).toHaveLength(1);
 expect(JSON.stringify(catalog)).not.toContain(f.dir);const ids=[catalog.items[0].id];
 const [files,replay]=await Promise.all([f.library.freeze(req,ids),f.library.freeze(req,ids)]);expect(replay).toEqual(files);
 await writeFile(f.path,'changed');expect(await f.library.freeze(req,ids)).toEqual(files);
 await expect(f.library.freeze(req,['agent:'+'f'.repeat(64)])).rejects.toThrow('TASK_FILE_SELECTION_CHANGED');
 f.deny();await expect(f.library.freeze(randomUUID(),ids)).rejects.toThrow();
 expect(readTaskFile(files,'butler_read_file',{id:'F1',offset:2,limit:1})).toMatchObject({content:'🐈',nextOffset:3});
 expect(()=>readTaskFile(files,'butler_read_file',{id:ids[0]})).toThrow('TASK_FILE_NOT_SHARED');
 expect(()=>readTaskFile(files,'butler_read_file',{id:'F1',path:f.path})).toThrow();
 const snapshot=saveFileBundle(f.dir,files);expect(loadFileBundle(f.dir,snapshot)).toEqual(files);
 const store=new OrchestrationStore(join(f.dir,'native.sqlite'));
 try{
  const run=store.createRun({objective:'extract'},files),other=store.createRun({objective:'other'});
  expect(orchestrationToolsForRun(run,'worker').map(t=>t.name)).toEqual(['butler_files','butler_read_file']);
  expect(orchestrationToolsForRun(other).some(t=>t.name==='butler_files')).toBe(false);
  const lease=store.acquireLease(run.id,'test',30000);
  store.schedule(lease,store.snapshot(run.id).events.map(e=>e.sequence),[{dedupeKey:'m1',role:'main',input:'extract'}]);
  const command=store.claimCommand(lease)!;store.bindThread(lease,command.id,'owned');
  const scope={runId:run.id,owner:lease.owner,epoch:lease.epoch,commandId:command.id};
  expect(callOrchestrationTool(store,scope,'butler_read_file',{id:'F1'})).toMatchObject({isError:false});
  expect(callOrchestrationTool(store,{...scope,runId:other.id},'butler_read_file',{id:'F1'}).isError).toBe(true);
  expect(callOrchestrationTool(store,{...scope,epoch:lease.epoch+1},'butler_files',{}).isError).toBe(true);
  const child=store.delegate(scope,{requestId:'delegate-file',taskKey:'read-file',capability:'analysis',instruction:'Read the shared file',acceptance:'Return the UTF-8 text'});
  store.finishCommand(lease,command.id,{status:'completed',text:'Yield'});
  const [worker]=store.schedule(lease,store.snapshot(run.id).events.filter(e=>!e.handled).map(e=>e.sequence),[{dedupeKey:'w1',role:'worker',taskId:child.id,input:'Read file'}]);
  store.claimCommand(lease,worker.id);store.bindThread(lease,worker.id,'worker-thread');
  expect(callOrchestrationTool(store,{...scope,commandId:worker.id},'butler_read_file',{id:'F1'}).isError).toBe(false);
  expect(callOrchestrationTool(store,scope,'butler_read_file',{id:'F1'}).isError).toBe(true);
 }finally{store.close();}
 expect(isAllowedPublicRequest('GET','/api/agent-tasks/files')).toBe(true);
 expect(isAllowedPublicRequest('POST','/api/agent-tasks/files')).toBe(false);
});
it('paginates host and registered files together and freezes only the selected live revision',async()=>{
 const {dir,manager}=await fixture(),host=new HostLibrary(dir),library=new AgentFileLibrary(manager,dir,undefined,host);
 const owner='test-device',blob=(text:string)=>({name:'周报.txt',mime:'text/plain',size:Buffer.byteLength(text),bytes:Buffer.from(text)});
 try{
  const folder=(await host.action(owner,{action:'mkdir',requestId:randomUUID(),name:'周报目录'})).items[0];
  for(let n=0;n<61;n++)await host.ingest(owner,randomUUID(),{parentId:folder.id,name:'周报-'+n+'.txt'},blob('initial'));
  const first=await library.list('周报',0),last=await library.list('周报',first.nextOffset!);
  expect(first.items).toHaveLength(60);expect(first.nextOffset).toBe(60);expect(last.nextOffset).toBeNull();
  expect(last.items.map(f=>f.id.split(':')[0])).toEqual(['library','saved']);
  expect(new Set([...first.items,...last.items].map(f=>f.id)).size).toBe(62);
  expect(first.items.some(f=>f.name===folder.name)).toBe(false);
  const [choice]=first.items,req=randomUUID(),frozen=await library.freeze(req,[choice.id]);
  expect(readTaskFile(frozen,'butler_read_file',{id:'F1'})).toMatchObject({content:'initial'});
  const [,id,rev]=choice.id.split(':');
  const changed=(await host.ingest(owner,randomUUID(),{name:choice.name,replaceId:id,revision:Number(rev)},blob('updated'))).items[0];
  expect(await library.freeze(req,[choice.id])).toEqual(frozen);
  await expect(library.freeze(randomUUID(),[choice.id])).rejects.toMatchObject({status:409});
  const hostOnly=new AgentFileLibrary(undefined,dir,undefined,host);
  const [latest]=(await hostOnly.list(choice.name,0)).items;
  expect(latest.id).toBe('library:'+id+':'+changed.revision);
  expect(readTaskFile(await hostOnly.freeze(randomUUID(),[latest.id]),'butler_read_file',{id:'F1'})).toMatchObject({content:'updated'});
  await host.action(owner,{action:'trash',requestId:randomUUID(),items:[{id,revision:changed.revision}]});
  expect((await library.list(choice.name,0)).items).toEqual([]);
  await expect(library.freeze(randomUUID(),[latest.id])).rejects.toMatchObject({status:404});
 }finally{await host.close();}
});
it('preserves exact binary bytes and rejects path inputs, size overflows and changed content',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'butler-task-bytes-'));dirs.push(dir);
 const data=Buffer.from([0,255,1,2,3]),sha256=createHash('sha256').update(data).digest('hex'),id='agent:'+'a'.repeat(64);
 const manager={hostCatalog:async()=>{throw Error();},download:async()=>({name:'data.bin',size:data.length,mime:'application/octet-stream',bytes:data,expectedSha256:sha256})};
 const library=new AgentFileLibrary(manager,dir),files=await library.freeze(randomUUID(),[id]);
 expect(readTaskFile(files,'butler_read_file',{id:'F1',format:'base64',offset:1,limit:2})).toMatchObject({content:data.subarray(1,3).toString('base64'),nextOffset:3,sha256});
 expect(()=>readTaskFile(files,'butler_read_file',{id:'F1'})).toThrow('TASK_FILE_BINARY_USE_BASE64');
 await expect(library.freeze(randomUUID(),['/tmp/foo'])).rejects.toThrow();
 await expect(new AgentFileLibrary({...manager,download:async()=>({...await manager.download(),size:600000})},dir).freeze(randomUUID(),[id])).rejects.toThrow('TASK_FILE_SIZE_LIMIT');
 await expect(new AgentFileLibrary({...manager,download:async()=>({...await manager.download(),expectedSha256:'0'.repeat(64)})},dir).freeze(randomUUID(),[id])).rejects.toThrow('TASK_FILE_CHANGED');
 await writeFile(join(dir,'task-file-snapshots',saveFileBundle(dir,files)+'.json'),'[]');expect(()=>loadFileBundle(dir,createHash('sha256').update(JSON.stringify(files)).digest('hex'))).toThrow('TASK_FILE_SNAPSHOT_INVALID');
});
it.each([['pptx','Portable PowerPoint verification'],['xlsx','Portable Excel verification'],['pdf','Reference PDF'],['docx','Reference Word']])('reads %s document text while preserving the exact download',async(ext,expected)=>{
 const dir=await mkdtemp(join(tmpdir(),'butler-task-office-'));dirs.push(dir);
 const path=ext==='docx'?join(dir,'sample.docx'):join('tests','fixtures','portable','sample.'+ext);
 if(ext==='docx')execFileSync(fixturePython,['-c','from docx import Document; import sys; d=Document(); d.add_paragraph(sys.argv[2]); d.save(sys.argv[1])',path,expected]);
 const bytes=ext==='pdf'?minimalPdf([expected]):await readFile(path);
 const library=new AgentFileLibrary({hostCatalog:async()=>{throw Error();},download:async()=>({name:'sample.'+ext,mime:'application/octet-stream',size:bytes.length,bytes})},dir);
 const files=await library.freeze(randomUUID(),['agent:'+'b'.repeat(64)]);
 expect(readTaskFile(files,'butler_read_file',{id:'F1'})).toMatchObject({extracted:true,content:expect.stringContaining(expected)});
 expect(Buffer.from(files[0].data,'base64')).toEqual(bytes);
});
it('creates a file-backed task over the real app routes and requires the host token for the write',async()=>{
 const {dir,docs}=await fixture(),store=new Store(join(dir,'app.sqlite'));
 const orchestration=new OrchestrationService({dataDir:join(dir,'runs'),smart:{model:'deepseek-flash',credential:async()=>'fixture',leader:{driver:async()=>{throw Error('Creation must not invoke a model');}}}});
 const app=createApp({store,dataDir:dir,projectRoot:dir,orchestration,uwDocuments:docs,adapter:{read:async()=>{throw Error('unexpected session lookup');}} as unknown as CodexAdapter,credentialConfigured:false,token:'fixture-token',runtime:{send:async()=>{throw Error('unused');},stop:async()=>{},close:async()=>{}}});
 const server=createServer(app);
 try{
  await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));
  const base='http://127.0.0.1:'+(server.address() as {port:number}).port+'/api/agent-tasks';
  expect(await (await fetch(base+'/capabilities')).json()).toMatchObject({taskFilesVersion:1});
  const upload=await fetch(new URL('/api/files/upload?requestId='+randomUUID(),base),{method:'POST',headers:{'Content-Type':'application/octet-stream','X-Butler-Token':'fixture-token','X-File-Name':encodeURIComponent('主机周报.txt')},body:'主机文件库'});
  expect(upload.status).toBe(201);const entry=(await upload.json()).items[0];
  const page=await (await fetch(base+'/files?q='+encodeURIComponent('周报'))).json();
  expect(page.items.map((f:{name:string})=>f.name)).toEqual(['主机周报.txt','周报.txt']);
  expect(page.items[0].id).toBe('library:'+entry.id+':'+entry.revision);
  const body=JSON.stringify({requestId:randomUUID(),kind:'text',objective:'读取周报',decisionPolicy:'dsh-v1',dispatchReviewVersion:1,fileIds:page.items.map((f:{id:string})=>f.id)});
  const post=(authenticated:boolean)=>fetch(base,{method:'POST',headers:{'Content-Type':'application/json',...(authenticated?{'X-Butler-Token':'fixture-token'}:{})},body});
  expect((await post(false)).ok).toBe(false);
  const created=await post(true);expect(created.status).toBe(201);
  const task=await created.json();expect(task.sharedFiles).toMatchObject([{id:'F1',name:'主机周报.txt',sha256:createHash('sha256').update('主机文件库').digest('hex')},{id:'F2',name:'周报.txt'}]);expect(task.sharedFiles[0]).not.toHaveProperty('data');
  expect((await (await post(true)).json()).id).toBe(task.id);
 }finally{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));app.locals.closeUploadTransfers();await orchestration.close();store.close();}
});
