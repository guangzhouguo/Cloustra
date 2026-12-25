import {afterEach,expect,it} from 'vitest';
import {mkdtemp,mkdir,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import sharp from 'sharp';
import {UwDocuments} from '../src/server/uw/documents';
import {FileManager} from '../src/server/uw/file-manager';
import {isAllowedPublicRequest} from '../src/server/public-policy';
const folders:string[]=[];
it('exposes only the paired file-manager catalogue, settings and open operations',()=>{
 const path=`/api/uw/codex/sessions/${randomUUID()}/documents/manager`;
 expect(isAllowedPublicRequest('GET',path)).toBe(true);expect(isAllowedPublicRequest('POST',path+'/settings')).toBe(true);expect(isAllowedPublicRequest('POST',path+'/open')).toBe(true);
 expect(isAllowedPublicRequest('DELETE',path)).toBe(false);expect(isAllowedPublicRequest('POST',path+'/scan-drive')).toBe(false);
});
afterEach(async()=>{for(const dir of folders.splice(0))await rm(dir,{recursive:true,force:true});});
async function fixture(){
 const dir=await mkdtemp(join(tmpdir(),'butler-file-manager-'));folders.push(dir);
 const thread=randomUUID(),other=randomUUID(),foreign=randomUUID();let allowed=true;
 const docs=new UwDocuments({directory:join(dir,'documents'),assertThread:async id=>{if(!allowed&&id===other)throw Error('archived');}});
 const settingsPath=join(dir,'file-manager.json');
 const options={settingsPath,projectThreads:async()=>[thread,other],provenance:async(path:string)=>path.endsWith('download.csv')?['safari']:[]};
 const manager=new FileManager(docs,undefined,options);
 const file=async(owner:string,name:string)=>{const path=join(dir,name);await mkdir(join(path,'..'),{recursive:true});await writeFile(path,'content '+name);return docs.open(owner,path);};
 return {dir,thread,other,foreign,docs,manager,options,file,deny:()=>{allowed=false;}};
}
it('groups real indexed files by app within session/project/computer scopes without copying them',async()=>{
 const f=await fixture();await f.file(f.thread,'download.csv');await f.file(f.thread,'Downloads/ordinary.csv');await f.file(f.other,'坚果云/project.py');await f.file(f.foreign,'outside.txt');
 const session=await f.manager.catalog(f.thread,{scope:'session'});
 expect(session.total).toBe(2);expect(session.apps.find(a=>a.id==='safari')?.count).toBe(1);expect(session.apps.find(a=>a.id==='wps')?.count).toBe(2);
 expect((await f.manager.catalog(f.thread,{scope:'project'})).total).toBe(3);
 expect((await f.manager.catalog(f.thread,{scope:'computer'})).total).toBe(4);
 expect((await f.manager.catalog(f.thread,{scope:'project',app:'nutstore'})).items.map(n=>n.name)).toEqual(['project.py']);
 expect((await f.manager.catalog(f.thread,{scope:'computer',type:'code'})).items.map(n=>n.name)).toEqual(['project.py']);
 expect((await readdir(join(f.dir,'documents'))).filter(n=>/^[\da-f-]{36}$/.test(n))).toHaveLength(4);
});

it('lists only metadata without repeated per-file session reads or unrelated session checks',async()=>{
 const f=await fixture(),checks:string[]=[];
 const docs=new UwDocuments({directory:join(f.dir,'metadata-documents'),assertThread:async id=>{checks.push(id);}});
 const image=join(f.dir,'image.png');await writeFile(image,await sharp({create:{width:20,height:20,channels:3,background:'red'}}).png().toBuffer());await docs.open(f.thread,image);
 await docs.openBytes(f.foreign,Buffer.from('foreign'),'foreign.zip');
 const paths=Array.from({length:24},(_,i)=>join(f.dir,'archive-'+i+'.zip'));for(const path of paths)await writeFile(path,'zip');
 const manager=new FileManager(docs,async()=>({session:{id:f.thread,provider:'codex',archived:false,cwd:f.dir},items:paths.map(path=>({role:'assistant',text:`[zip](<${path}>)`}))} as any),f.options);
 checks.length=0;const page=await manager.catalog(f.thread,{scope:'session'});
 expect(page.total).toBe(25);expect(page.items.every(item=>item.previewUrl===undefined)).toBe(true);
 expect(checks).not.toContain(f.foreign);expect(checks.length).toBeLessThanOrEqual(6);await docs.close();
});
it('persists editable rule collections and exclusions across revisions and restarts',async()=>{
 const f=await fixture(),doc=await f.file(f.thread,'潮汐.txt');await f.file(f.thread,'unrelated.txt');
 const item=(await f.manager.catalog(f.thread,{scope:'session'})).items.find(n=>n.name==='潮汐.txt')!;
 const state=await f.manager.settings(),id=randomUUID();
 const collection={id,name:'潮汐课题',mode:'rules' as const,keywords:['潮汐','tidal'],directory:'',app:'',type:'all' as const,included:[],excluded:[]};
 const saved=await f.manager.updateSettings({...state,collections:[collection]});
 expect((await f.manager.catalog(f.thread,{collection:id})).items.map(n=>n.name)).toEqual(['潮汐.txt']);
 await f.docs.saveText(f.thread,doc.id,{requestId:randomUUID(),revision:0,text:'edited'});
 expect((await f.manager.catalog(f.thread,{collection:id})).items[0].key).toBe(item.key);
 await f.manager.updateSettings({...saved,collections:[{...collection,excluded:[item.key]}]});
 const restarted=new FileManager(f.docs,undefined,f.options);
 expect((await restarted.catalog(f.thread,{collection:id})).total).toBe(0);
 const current=await restarted.settings();expect(current.pins).toEqual(state.pins);
 await expect(restarted.updateSettings({...state,pins:['wps']})).rejects.toMatchObject({status:409});
 expect(JSON.parse(await readFile(f.options.settingsPath,'utf8')).collections[0].excluded).toEqual([item.key]);
});
it('combines directory boundaries, filename and format rules and supports manual references',async()=>{
 const f=await fixture();await f.file(f.thread,'Research/result.csv');await f.file(f.thread,'Research2/result.csv');await f.file(f.thread,'Research/script.py');
 const catalogue=await f.manager.catalog(f.thread,{}),code=catalogue.items.find(n=>n.name==='script.py')!,id=randomUUID();
 let state=await f.manager.updateSettings({...await f.manager.settings(),collections:[{id,name:'研究结果',mode:'rules',keywords:['result'],directory:join(f.dir,'Research'),app:'wps',type:'data',included:[code.key],excluded:[]}]});
 expect((await f.manager.catalog(f.thread,{collection:id})).items.map(n=>n.name).sort()).toEqual(['result.csv','script.py']);
 state=await f.manager.updateSettings({...state,collections:state.collections.map(s=>({...s,mode:'manual',excluded:[code.key]}))});
 expect((await f.manager.catalog(f.thread,{collection:id})).total).toBe(0);
 await expect(f.manager.updateSettings({...state,collections:[{...state.collections[0],mode:'rules',keywords:[],directory:'',app:'',type:'all'}]})).rejects.toThrow();
});
it('opens a readonly preview without enrolling another record and rechecks source access',async()=>{
 const f=await fixture(),doc=await f.file(f.other,'source.txt');
 const item=(await f.manager.catalog(f.thread,{scope:'computer'})).items[0];
 const preview=await f.manager.open(f.thread,item.id);expect(preview).toMatchObject({threadId:f.thread,sourcePath:''});expect(preview.historyCapability).toBeUndefined();expect(preview.downloadUrl).toContain('/previews/');
 expect((await f.docs.list(f.thread)).items).toHaveLength(0);
 f.deny();await expect(f.manager.open(f.thread,item.id)).rejects.toThrow();
 expect((await f.manager.catalog(f.thread,{scope:'computer'})).items).toHaveLength(0);
 await expect(f.manager.open(f.thread,'saved:../../:invalid')).rejects.toThrow();
});
it('rejects malformed or duplicate settings without destroying the last good host state',async()=>{
 const f=await fixture(),state=await f.manager.settings();
 await expect(f.manager.updateSettings({...state,pins:['invented-app']})).rejects.toThrow();
 await expect(f.manager.updateSettings({...state,pins:['wps','wps']})).rejects.toThrow();
 const accepted=await f.manager.updateSettings({...state,pins:['wps','safari']});
 expect((await new FileManager(f.docs,undefined,f.options).settings()).pins).toEqual(['wps','safari']);
 await expect(f.manager.updateSettings({...accepted,collections:[{id:randomUUID(),name:'empty',mode:'agent'}]})).rejects.toThrow();
});
it('retains a manual reference when a discovered file is first imported into Magic Space',async()=>{
 const f=await fixture(),path=join(f.dir,'new.txt');await writeFile(path,'new');
 const manager=new FileManager(f.docs,async()=>({session:{id:f.thread,provider:'codex',archived:false,cwd:f.dir},items:[{role:'assistant',text:`[file](<${path}>)`}]} as any),f.options);
 const item=(await manager.catalog(f.thread,{})).items[0],id=randomUUID();
 await manager.updateSettings({...await manager.settings(),collections:[{id,name:'重要资料',mode:'manual',keywords:[],directory:'',app:'',type:'all',included:[item.key],excluded:[]}]});
 await manager.open(f.thread,item.id);expect((await f.docs.list(f.thread)).items).toHaveLength(0);const doc=await f.docs.open(f.thread,path,undefined,{convertToPages:false});
 const after=await manager.catalog(f.thread,{collection:id});expect(after.items).toHaveLength(1);expect(after.items[0].documentId).toBe(doc.id);expect(after.items[0].key).toBe(item.key);
});
it('keeps result and snapshot aliases on the existing lineage before import and after the source leaves Magic Space',async()=>{
 const f=await fixture(),path=join(f.dir,'plot.png'),png=await sharp({create:{width:32,height:32,channels:3,background:'red'}}).png().toBuffer();await writeFile(path,png);
 const doc=await f.docs.open(f.thread,path),dispatch=await f.docs.buildDispatch(f.thread,doc.id,0,{requestId:randomUUID()}),output=/^结果路径：(.+)$/m.exec(dispatch.text)![1];
 await writeFile(output,await sharp({create:{width:32,height:32,channels:3,background:'blue'}}).png().toBuffer());await f.docs.setMembership(f.thread,doc.id,false);
 const manager=new FileManager(f.docs,async()=>({session:{id:f.thread,provider:'codex',archived:false,cwd:f.dir},items:[{role:'assistant',text:`[original](<${path}>) [result](<${output}>)`}]} as any),f.options);
 const before=await manager.catalog(f.thread,{});expect(before.items).toHaveLength(1);const key=before.items[0].key,id=randomUUID();
 await manager.updateSettings({...await manager.settings(),collections:[{id,name:'排除的结果',mode:'rules',keywords:[],directory:'',app:'preview',type:'all',included:[],excluded:[key]}]});
 await f.docs.open(f.thread,output);
 const after=await manager.catalog(f.thread,{});expect(after.items).toHaveLength(1);expect(after.items[0].key).toBe(key);expect((await manager.catalog(f.thread,{collection:id})).total).toBe(0);
});
it('keeps the annotated PDF preview and native download distinct for a legacy Word record',async()=>{
 const {execFileSync}=await import('node:child_process'),{fixturePython}=await import('./helpers/python'),f=await fixture(),path=join(f.dir,'legacy.docx');execFileSync(fixturePython,['-c','from docx import Document\nimport sys\nd=Document();d.add_paragraph("Original");d.save(sys.argv[1])',path]);const original=await readFile(path),doc=await f.docs.open(f.other,path);const opened=await f.manager.open(f.thread,`saved:${f.other}:${doc.id}`);expect(opened.kind).toBe('pdf');expect(opened.originalKind).toBe('docx');expect(opened.nativeDownloadUrl).toContain('/native/download');expect(opened.downloadUrl).toContain('/previews/');const previewId=/previews\/([^/]+)/.exec(opened.downloadUrl)![1];expect((await f.docs.createPreviewStore().download(f.thread,previewId)).bytes.subarray(0,4).toString()).toBe('%PDF');expect((await f.docs.downloadNative(f.other,doc.id)).bytes).toEqual(original);expect((await f.docs.list(f.thread)).items).toEqual([]);
},20000);

it('shows only current M files, one per source per authorized session, independently of search and owner filters',async()=>{
 const f=await fixture();
 const one=await f.file(f.thread,'common.txt'),two=await f.file(f.other,'common.txt');
 const hidden=await f.file(f.other,'removed.txt');
 await f.docs.setMembership(f.other,hidden.id,false);
 const manager=new FileManager(f.docs,async()=>{throw Error('M files must not read chat history');},{
  ...f.options,sessionLabels:()=>new Map([[f.thread,{title:'研究'}],[f.other,{title:'备份'}],[f.foreign,{title:'空会话'}]])
 });
 const all=await manager.catalog(f.thread,{scope:'computer',mspace:'1'});
 expect(all.total).toBe(2);
 expect(all.items.map(item=>item.documentId).sort()).toEqual([one.id,two.id].sort());
 expect(all.sessions).toHaveLength(2);
 expect(all.sessions).toContainEqual({threadId:f.other,count:1,title:'备份'});
 const page=await manager.hostCatalog('common',0,{mspace:'1',owner:f.other});
 expect(page.items.map(item=>item.documentId)).toEqual([two.id]);
 expect(page.sessions).toEqual(all.sessions);
 expect((await manager.hostCatalog('miss',0,{mspace:'1'})).sessions).toEqual(all.sessions);
 expect((await manager.hostCatalog()).total).toBe(3);
 f.deny();
 const denied=await manager.catalog(f.thread,{scope:'computer',mspace:'1',owner:f.other});
 expect(denied.items).toEqual([]);
 expect(denied.sessions).toEqual([{threadId:f.thread,count:1,title:'研究'}]);
 await expect(manager.catalog(f.thread,{scope:'session',mspace:'1'})).rejects.toThrow();
 await expect(manager.catalog(f.thread,{scope:'computer',owner:f.other})).rejects.toThrow();
 await f.docs.close();
});

it('uses the same format groups in both browsers while preserving earlier collection rules',async()=>{
 const f=await fixture();
 try{
  for(const name of ['sample.csv','sample.md','sample.json'])await f.file(f.thread,name);
  const settings=await f.manager.settings();
  const rule={id:randomUUID(),name:'旧数据',mode:'rules' as const,keywords:[],directory:'',app:'' as const,type:'data' as const,included:[],excluded:[]};
  await f.manager.updateSettings({...settings,collections:[rule,{...rule,id:randomUUID(),name:'新数据',byFormat:true}]});
  const list=await f.manager.catalog(f.thread,{scope:'session',type:'sheet'});
  const center=await f.manager.hostCatalog('',0,{center:'sessions',format:'sheet'});
  expect(list.items.map(f=>f.name)).toEqual(['sample.csv']);
  expect(list.items.map(f=>f.id)).toEqual(center.items.map(f=>f.id));
  expect(list.collections.map(c=>c.count)).toEqual([2,1]);
 }finally{await f.docs.close();}
});
