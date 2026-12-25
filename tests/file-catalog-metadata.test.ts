import {it,expect,vi} from 'vitest';
import {mkdtemp,writeFile,rm,realpath} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';import sharp from 'sharp';
import {join} from 'node:path';import {tmpdir} from 'node:os';
import {UwDocuments} from '../src/server/uw/documents';import {FileManager} from '../src/server/uw/file-manager';
import {FileLibrary} from '../src/server/uw/file-library';import {FileReferenceRegistry} from '../src/server/uw/file-reference-registry';
import {writeFileReferences,readFileReferenceScope} from '../src/server/uw/file-reference-store';
const thread='11111111-1111-4111-8111-111111111111';
it('pauses background file scans while disabled, then resumes on the five-second fallback without losing hints',async()=>{
 const root=await mkdtemp(join(tmpdir(),'catalog-pause-')),docs=new UwDocuments({directory:join(root,'docs')});
 let enabled=false,stamp='1';
 const source={
  read:vi.fn(async()=>({session:{id:thread,provider:'codex',cwd:root,archived:false},items:[]} as any)),
  fileThreads:vi.fn(()=>[{id:thread,stamp}]),
  fileOutputs:vi.fn(()=>({items:[],paths:[],more:false})),
 };
 const registry=new FileReferenceRegistry({directory:join(root,'index'),documents:docs,source,onChange:()=>{},enabled:()=>enabled});
 vi.useFakeTimers({toFake:['setInterval','clearInterval']});
 const tick=async()=>{vi.advanceTimersByTime(5000);await registry.settled();};
 try{
  registry.start();await registry.settled();await tick();
  expect(source.fileThreads).not.toHaveBeenCalled();
  enabled=true;await tick();
  expect(source.fileThreads).toHaveBeenCalledOnce();expect(source.fileOutputs).toHaveBeenCalledOnce();
  await tick();expect(source.fileOutputs).toHaveBeenCalledOnce();
  enabled=false;registry.notify(thread);await tick();
  expect(source.fileThreads).toHaveBeenCalledTimes(2);expect(source.fileOutputs).toHaveBeenCalledOnce();
  enabled=true;await tick();expect(source.fileOutputs).toHaveBeenCalledTimes(2);
  stamp='2';await tick();expect(source.fileOutputs).toHaveBeenCalledTimes(3);
 }finally{await registry.close();vi.useRealTimers();await docs.close();await rm(root,{recursive:true,force:true});}
});
it('lists ordinary registrations even when the unrelated M document alias store is unavailable',async()=>{
 const root=await mkdtemp(join(tmpdir(),'catalog-plain-')),settingsPath=join(root,'manager.json'),docs=new UwDocuments({directory:join(root,'docs')});
 try{await writeFileReferences(settingsPath+'.sources',thread,[{name:'bundle.zip',kind:'file',sourcePath:join(root,'bundle.zip'),available:true,apps:[]}],true);const aliases=vi.spyOn(docs,'resolveSources').mockRejectedValue(Error('M alias store unavailable'));const manager=new FileManager(docs,undefined,{settingsPath,registeredOnly:true});await expect(manager.catalog(thread,{})).resolves.toMatchObject({total:1});expect(aliases).not.toHaveBeenCalled();}finally{await docs.close();await rm(root,{recursive:true,force:true});}
});
it('serves registered application metadata without asking the filesystem provenance reader',async()=>{
 const root=await mkdtemp(join(tmpdir(),'catalog-metadata-')),settingsPath=join(root,'manager.json'),directory=settingsPath+'.sources',docs=new UwDocuments({directory:join(root,'docs')}),provenance=vi.fn(async()=>['safari']);
 try{const path=join(root,'download.csv');await writeFile(path,'a,b');await writeFileReferences(directory,thread,[{name:'download.csv',kind:'file',sourcePath:path,available:true,apps:['safari']} as any],true);const manager=new FileManager(docs,async()=>{throw Error('must not read chat');},{settingsPath,registeredOnly:true,provenance});const page=await manager.catalog(thread,{});expect(provenance).not.toHaveBeenCalled();expect(page.apps.find(app=>app.id==='safari')?.count).toBe(1);expect(page.items[0].apps).toContain('wps');expect(page.total).toBe(1);
 }finally{await docs.close();await rm(root,{recursive:true,force:true});}
});
it('registers provenance before listing and retains it across readers and restarts',async()=>{
 const root=await mkdtemp(join(tmpdir(),'producer-metadata-')),directory=join(root,'index'),docs=new UwDocuments({directory:join(root,'docs')}),provenance=vi.fn(async()=>['safari']);
 try{const path=join(root,'archive.zip');await writeFile(path,'archive');const library=new FileLibrary(docs,undefined,directory,false,provenance);await library.observe({session:{id:thread,provider:'codex',cwd:root,archived:false} as any,items:[]},[path],true);expect(provenance).toHaveBeenCalledOnce();expect((await new FileLibrary(docs,undefined,directory,true).registeredFiles())[0].apps).toEqual(['safari']);
 }finally{await docs.close();await rm(root,{recursive:true,force:true});}
});
it('enriches old registration rows once in the background without replaying conversation content',async()=>{
 const root=await mkdtemp(join(tmpdir(),'metadata-upgrade-')),directory=join(root,'index'),docs=new UwDocuments({directory:join(root,'docs')}),provenance=vi.fn(async()=>['safari']);let registry:FileReferenceRegistry|undefined;
 try{const path=join(root,'old.zip');await writeFile(path,'old');await writeFileReferences(directory,thread,[{name:'old.zip',kind:'file',sourcePath:path,available:true}],true);await writeFile(join(directory,thread+'.cursor.json'),JSON.stringify({version:1,threadId:thread,backfilled:true}));const read=vi.fn(async()=>({session:{id:thread,provider:'codex',cwd:root,archived:false},items:[]} as any)),source={read,fileThreads:()=>[],fileOutputs:()=>({items:[],paths:[],more:false})};registry=new FileReferenceRegistry({directory,documents:docs,source,onChange:()=>{},provenance});registry.notify(thread);await registry.settled();expect(read.mock.calls.every(call=>(call as any[])[2]?.metadataOnly)).toBe(true);expect(readFileReferenceScope(directory)[0].apps).toEqual(['safari']);expect(provenance).toHaveBeenCalledOnce();registry.notify(thread);await registry.settled();expect(provenance).toHaveBeenCalledOnce();
 }finally{await registry?.close();await docs.close();await rm(root,{recursive:true,force:true});}
});

it('registers old M-only sources before category reads without requiring an assistant reference',async()=>{
 const root=await mkdtemp(join(tmpdir(),'catalog-m-only-')),settingsPath=join(root,'manager.json'),directory=settingsPath+'.sources',docs=new UwDocuments({directory:join(root,'docs')}),provenance=vi.fn(async()=>['safari']);
 try{const path=join(root,'download.csv');await writeFile(path,'a,b');await docs.open(thread,path);const library=new FileLibrary(docs,undefined,directory,false,provenance);expect(await library.enrichRegistered(thread)).toBe(true);const manager=new FileManager(docs,undefined,{settingsPath,registeredOnly:true,provenance:async()=>{throw Error('list must not read provenance');}});const page=await manager.catalog(thread,{});expect(page.total).toBe(1);expect(page.items[0].apps).toContain('safari');expect(await library.enrichRegistered(thread)).toBe(false);expect(provenance).toHaveBeenCalledOnce();
 }finally{await docs.close();await rm(root,{recursive:true,force:true});}
});
it('preserves canonical provenance when a result alias has no download origin',async()=>{
 const root=await mkdtemp(join(tmpdir(),'catalog-alias-apps-')),settingsPath=join(root,'manager.json'),docs=new UwDocuments({directory:join(root,'docs')});
 try{const path=join(await realpath(root),'download.png');await writeFile(path,await sharp({create:{width:16,height:16,channels:3,background:'red'}}).png().toBuffer());const doc=await docs.open(thread,path),dispatch=await docs.buildDispatch(thread,doc.id,0,{requestId:randomUUID()}),output=/^结果路径：(.+)$/m.exec(dispatch.text)![1];await writeFileReferences(settingsPath+'.sources',thread,[{name:'download.png',kind:'image',sourcePath:path,available:true,apps:['safari']},{name:'result.png',kind:'image',sourcePath:output,available:true,apps:[]}],true);const manager=new FileManager(docs,undefined,{settingsPath,registeredOnly:true});const page=await manager.catalog(thread,{});expect(page.total).toBe(1);expect(page.items[0].apps).toContain('safari');
 }finally{await docs.close();await rm(root,{recursive:true,force:true});}
});
it('registers a newly admitted M file from a document change without a new assistant message',async()=>{
 const root=await mkdtemp(join(tmpdir(),'m-change-register-')),directory=join(root,'index'),docs=new UwDocuments({directory:join(root,'docs')}),source={read:vi.fn(async()=>({session:{id:thread,provider:'codex',cwd:root,archived:false},items:[]} as any)),fileThreads:()=>[],fileOutputs:()=>({items:[],paths:[],more:false})},registry=new FileReferenceRegistry({directory,documents:docs,source,onChange:()=>{},provenance:async()=>['safari']});
 try{const path=join(root,'new.csv');await writeFile(path,'a,b');await docs.open(thread,path);registry.notifyDocuments();await registry.settled();expect(readFileReferenceScope(directory).map(row=>row.name)).toEqual(['new.csv']);expect(readFileReferenceScope(directory)[0].apps).toContain('safari');}finally{await registry.close();await docs.close();await rm(root,{recursive:true,force:true});}
});
it('does not drop a second document hint while the first metadata snapshot is being read',async()=>{
 const root=await mkdtemp(join(tmpdir(),'m-change-race-')),directory=join(root,'index'),docs=new UwDocuments({directory:join(root,'docs')}),source={read:vi.fn(async()=>({session:{id:thread,provider:'codex',cwd:root,archived:false},items:[]} as any)),fileThreads:()=>[],fileOutputs:()=>({items:[],paths:[],more:false})},registry=new FileReferenceRegistry({directory,documents:docs,source,onChange:()=>{},provenance:async()=>[]});let finish!:(value:any[])=>void;
 try{vi.spyOn(docs,'library').mockImplementationOnce(()=>new Promise(resolve=>finish=resolve));registry.notifyDocuments();const path=join(root,'arrived.csv');await writeFile(path,'a,b');await docs.open(thread,path);registry.notifyDocuments();finish([]);await registry.settled();expect(readFileReferenceScope(directory).map(row=>row.name)).toEqual(['arrived.csv']);}finally{await registry.close();await docs.close();await rm(root,{recursive:true,force:true});}
});
