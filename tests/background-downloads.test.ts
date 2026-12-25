import {afterEach,expect,it,vi} from 'vitest';
import {mkdtemp,mkdir,writeFile,rm,realpath,stat,lstat,readFile,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import type {SessionDetail,SessionItem} from '../src/shared/types.js';
import {UwDocuments} from '../src/server/uw/documents.js';
import {FileLibrary} from '../src/server/uw/file-library.js';
import {FileManager} from '../src/server/uw/file-manager.js';
import {fileReferenceId} from '../src/server/uw/file-reference-store.js';
import {SessionFileStore} from '../src/server/uw/session-files.js';
import {isMacDownloadsPath} from '../src/server/uw/mac-downloads.js';

vi.mock('node:fs/promises',async importOriginal=>{
 const fs=await importOriginal<typeof import('node:fs/promises')>();
 return {...fs,realpath:vi.fn(fs.realpath),stat:vi.fn(fs.stat),lstat:vi.fn(fs.lstat),readFile:vi.fn(fs.readFile)};
});
const canLink=process.platform!=='win32';
const cleanups:Array<()=>Promise<void>>=[];
afterEach(async()=>{vi.unstubAllGlobals();vi.unstubAllEnvs();for(const close of cleanups.splice(0))await close();});
function probes(){
 return [realpath,stat,lstat,readFile].flatMap(fn=>vi.mocked(fn).mock.calls.map(([path])=>String(path))).filter(isMacDownloadsPath);
}
async function fixture(registered=false){
 const root=await realpath(await mkdtemp(join(tmpdir(),'cloustra-quiet-'))),downloads=join(root,'Downloads'),path=join(downloads,'test.txt');
 await mkdir(downloads);await writeFile(path,'test');await writeFile(join(root,'other.txt'),'other');
 vi.stubEnv('HOME',root);vi.stubEnv('USERPROFILE',root);
 vi.stubGlobal('process',Object.create(process,{platform:{value:'darwin'}}));
 const thread=randomUUID(),settingsPath=join(root,'manager.json');
 const project=join(root,'project');await mkdir(project);
 const sessionFiles=registered?new SessionFileStore({dataDir:root,assertThread:()=>{},readContext:async()=>({cwd:root,projectRoots:[downloads,project]})}):undefined;
 const docs=new UwDocuments({directory:join(root,'documents'),sessionFiles});
 cleanups.push(async()=>{await docs.close();sessionFiles?.close();await rm(root,{recursive:true,force:true});});
 const provenance=vi.fn(async(_path:string)=>[] as string[]);
 const library=new FileLibrary(docs,undefined,settingsPath+'.sources',true,provenance);
 const manager=new FileManager(docs,undefined,{settingsPath,registeredOnly:true,provenance});
 const session={id:thread,provider:'codex',cwd:root,archived:false} as SessionDetail['session'];
 const reply:SessionItem={id:randomUUID(),role:'assistant',kind:'agentMessage',text:'[test](Downloads/test.txt) [other](other.txt)',timestamp:null};
 vi.clearAllMocks();
 return {docs,sessionFiles,library,manager,thread,path,downloads,root,detail:{session,items:[reply]},provenance};
}
it('indexes Downloads delivery names without resolving originals, even on repeated scans and file-center lists',async()=>{
 const {library,manager,thread,path,detail,provenance,root}=await fixture();
 expect(isMacDownloadsPath(join(root,'Downloads-copy','a'))).toBe(false);
 expect(isMacDownloadsPath(join(root,'downloads','a'))).toBe(true);
 for(let i=0;i<2;i++){await library.observe(detail,[path]);await library.backfillDeliveries(detail);await library.enrichRegistered(thread);}
 const id=fileReferenceId(thread,path);
 expect((await library.registeredFiles()).find(item=>item.id===id)?.delivered).toBe(true);
 const page=await manager.hostCatalog('',0,{center:'sessions'});
 expect(page.items.find(f=>f.id===id)).toMatchObject({available:true,metadataDeferred:true});
 expect(probes()).toEqual([]);
 expect(provenance).toHaveBeenCalledWith(join(root,'other.txt'));
 expect(provenance).not.toHaveBeenCalledWith(path);
 expect((await manager.download(thread,id)).path).toBe(path);
 expect(probes()).toContain(path);
 await rm(path);
 await expect(manager.download(thread,id)).rejects.toThrow();
 if(canLink){
  await symlink(join(root,'other.txt'),path);
  await expect(manager.download(thread,id)).rejects.toThrow();
 }
});
it('does not recheck admitted Downloads files while indexing or looking up a different file',async()=>{
 const {sessionFiles,manager,thread,path,downloads,library}=await fixture(true);
 const file=await sessionFiles!.admitPath(thread,path,{requestId:randomUUID(),purpose:'file'});
 const second=join(downloads,'second.txt');await writeFile(second,'second');
 await sessionFiles!.admitPath(thread,second,{requestId:randomUUID(),purpose:'file'});
 vi.clearAllMocks();
 await library.enrichRegistered(thread);
 await manager.hostCatalog('',0,{center:'sessions'});
 expect(probes()).toEqual([]);
 expect((await manager.download(thread,'session:'+thread+':'+file.id)).path).toBe(path);
 expect(probes()).not.toContain(second);
});
it('keeps a snapshot on automatic turn completion and allows an explicit refresh',async()=>{
 const {docs,thread,path}=await fixture();
 await docs.open(thread,path,'test.txt',{convertToPages:false});
 vi.clearAllMocks();
 await docs.refresh(thread,true);
 expect(probes()).toEqual([]);
 await docs.refresh(thread);
 expect(probes()).toContain(path);
});
it('treats automatic M Space and Office reconciliation as passive until the user requests a source sync',async()=>{
 const {docs,thread,path,root}=await fixture();
 const {createDocumentHandlers}=await import('../src/server/remote/documents.js');
 const {executableHandlers}=await import('../src/server/remote/domain.js');
 const {RemoteReceipts}=await import('../src/server/remote/receipts.js');
 const {createRemoteDispatcher}=await import('../src/server/remote/dispatcher.js');
 const {matchRemoteCall}=await import('../src/shared/remote/registry.js');
 const receipts=new RemoteReceipts(join(root,'receipts.sqlite'));
 const context={accessMode:'public' as const,principal:{computerId:'fixture',sessionId:'fixture',origin:'https://test.invalid',preview:false},csrfToken:'fixture',signal:new AbortController().signal,assertAuthorized(){}};
 try{
  const dispatch=createRemoteDispatcher(executableHandlers(createDocumentHandlers({documents:docs})),receipts);
  const url='/api/uw/codex/sessions/'+thread+'/documents';
  const sync=(body:object)=>dispatch({...matchRemoteCall('POST',url+'/refresh',body)!,requestId:randomUUID()},context);
  await docs.open(thread,path,'test.txt',{convertToPages:false});
  vi.clearAllMocks();
  expect((await sync({})).status).toBe(200);
  expect(probes()).toEqual([]);
  expect((await sync({syncOriginals:true})).status).toBe(200);
  expect(probes()).toContain(path);
 }finally{receipts.close();}
});
it('does not probe a sibling Downloads project when refreshing ordinary linked sources',async()=>{
 const {docs,thread,root,sessionFiles}=await fixture(true);
 const path=join(root,'project','draft.txt');await writeFile(path,'draft');
 const file=await sessionFiles!.admitPath(thread,path,{requestId:randomUUID(),purpose:'file'});
 await docs.enroll(thread,file.id,randomUUID());
 vi.clearAllMocks();
 await docs.refresh(thread,true);
 expect(probes()).toEqual([]);
 expect(vi.mocked(realpath).mock.calls.map(([value])=>String(value))).toContain(path);
});
it.each(['current','sibling'])('defers legacy migration when Downloads is the %s project root during passive lists and refreshes',async position=>{
 const {docs:legacy,thread,root,downloads}=await fixture();
 const source=join(root,'other.txt'),project=join(root,'project');
 const doc=await legacy.open(thread,source);
 const files=new SessionFileStore({dataDir:root,assertThread:()=>{},readContext:async()=>({
  cwd:position==='current'?downloads:project,projectRoots:[project,downloads],
 })});
 const docs=new UwDocuments({directory:join(root,'documents'),sessionFiles:files});
 try{
  for(const action of ['list','refresh'] as const){
   vi.clearAllMocks();
   const page=await docs[action](thread,true);
   expect(probes()).toEqual([]);
   expect(page.items).toMatchObject([{id:doc.id,sourcePath:source}]);
   expect(page.items[0].sourceFileId).toBeUndefined();
  }
  const opened=await docs.openCurrent(thread,doc.id);
  expect(opened.sourceFileId).toBeTruthy();
  expect((await docs.download(thread,doc.id)).bytes.toString()).toBe('other');
 }finally{await docs.close();files.close();}
});
