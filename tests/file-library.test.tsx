import {afterEach,expect,it,vi} from 'vitest';
vi.mock('node:fs/promises',async importOriginal=>{const fs=await importOriginal<typeof import('node:fs/promises')>();return {...fs,readFile:vi.fn(fs.readFile)};});
import {mkdtemp,rm,writeFile,rename,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {renderToStaticMarkup} from 'react-dom/server';
import sharp from 'sharp';
import {UwDocuments} from '../src/server/uw/documents';
import {FileLibrary} from '../src/server/uw/file-library';
import {FileLibraryCard} from '../src/client/FileLibrary';
import {extractArtifactReferences} from '../src/shared/artifact-references';
import {isAllowedPublicRequest} from '../src/server/public-policy';
import type {SessionDetail,SessionItem} from '../src/shared/types';
const folders:string[]=[];
afterEach(async()=>{for(const folder of folders.splice(0))await rm(folder,{recursive:true,force:true});});
async function fixture(){
 const dir=await mkdtemp(join(tmpdir(),'butler-library-'));folders.push(dir);
 const thread=randomUUID(),other=randomUUID(),path=join(dir,'论文 notes.txt');await writeFile(path,'retained content');
 const docs=new UwDocuments({directory:join(dir,'documents'),python:resolve('.local/pdf-editor-venv/bin/python')});
 return {dir,thread,other,path,docs};
}
function session(id:string,cwd:string,items:Partial<SessionItem>[]):SessionDetail{return {session:{id,cwd,provider:'codex',archived:false},items:items.map((item,index)=>({id:String(index),role:'assistant',text:'',...item}))} as SessionDetail;}
it('finds saved copies across sessions and restores or copies them after the source moves',async()=>{
 const {dir,thread,other,path,docs}=await fixture(),doc=await docs.open(thread,path);
 await docs.setMembership(thread,doc.id,false);await rename(path,join(dir,'moved.txt'));
 const library=new FileLibrary(docs),page=await library.list(other,'论文',0);
 expect(page.items).toHaveLength(1);expect(page.items[0]).toMatchObject({name:'论文 notes.txt',origin:'saved',available:true,sourcePath:doc.sourcePath});
 const copy=await library.add(other,page.items[0].id);
 expect(copy.threadId).toBe(other);expect(copy.id).not.toBe(doc.id);expect(copy.sourcePath).toBe(doc.sourcePath);
 expect((await docs.download(other,copy.id)).bytes.toString()).toBe('retained content');
 const dispatch=await docs.buildDispatch(other,copy.id,0,{requestId:randomUUID()});const frozen=/文件：[^\n]*\]\(<([^>]+)>\)/.exec(dispatch.text)![1];expect(await readFile(frozen,'utf8')).toBe('retained content');expect(dispatch.text).not.toContain(doc.sourcePath);
 expect((await library.add(other,page.items[0].id)).id).toBe(copy.id);expect((await docs.refresh(other)).items).toHaveLength(1);
 const restored=await library.add(thread,page.items[0].id);expect(restored.id).toBe(doc.id);expect((await docs.list(thread)).items).toHaveLength(1);
 await expect(library.add(other,`saved:${other}:${doc.id}`)).rejects.toThrow();
 await expect(library.add(other,`saved:../../:${doc.id}`)).rejects.toThrow();
});
it('copies the latest annotated revision and its comments without overwriting source annotations',async()=>{
 const {thread,other,docs}=await fixture(),bytes=await sharp({create:{width:80,height:80,channels:3,background:'white'}}).png().toBuffer();
 const doc=await docs.openBytes(thread,bytes,'marked.png'),mark=randomUUID(),comment=randomUUID();
 const saved=await docs.save(thread,doc.id,{requestId:randomUUID(),revision:0,edits:[{id:mark,type:'rect',page:1,rect:{x:.1,y:.1,width:.4,height:.4}}],comments:[{id:comment,text:'keep this note',markIds:[mark]}]});
 const copy=await docs.addFromLibrary(other,thread,doc.id);
 expect(copy).toMatchObject({revision:0,marks:[{id:mark}],comments:[{id:comment,text:'keep this note'}]});
 expect((await docs.download(other,copy.id)).bytes).toEqual((await docs.download(thread,saved.id,1)).bytes);
 await docs.save(other,copy.id,{requestId:randomUUID(),revision:0,edits:[],comments:[{id:comment,text:'separate note',markIds:[mark]}]});
 expect((await docs.get(thread,doc.id)).comments?.[0].text).toBe('keep this note');
 expect((await docs.download(other,copy.id,0)).bytes).toEqual((await docs.download(thread,saved.id,1)).bytes);
 expect((await docs.addFromLibrary(other,thread,doc.id)).comments?.[0].text).toBe('separate note');
});
it('discovers only assistant file references and imports by a server-derived ID',async()=>{
 const {dir,thread,path,docs}=await fixture(),text=`[结果](<${path}>)`;
 let detail=session(thread,dir,[{role:'user',text:'[secret](/tmp/user-only.txt)'},{role:'tool',text:'[secret](/tmp/tool-only.txt)'},{text:text+'\n'+text+'\n[web](https://example.com/a.txt)\n[missing](./missing.csv)'}]);
 const library=new FileLibrary(docs,async()=>detail),page=await library.list(thread,'',0);
 expect(page.discoveryAvailable).toBe(true);expect(page.items).toHaveLength(2);
 const file=page.items.find(item=>item.name==='论文 notes.txt')!;expect(file.origin).toBe('agent');expect((await docs.list(thread)).items).toHaveLength(0);
 const doc=await library.add(thread,file.id);expect((await docs.download(thread,doc.id)).bytes.toString()).toBe('retained content');
 const refreshed=await library.list(thread,'论文',0);expect(refreshed.items).toHaveLength(1);expect(refreshed.items[0].origin).toBe('saved');
 await expect(library.add(thread,page.items.find(item=>item.name==='missing.csv')!.id)).rejects.toThrow('原文件不可读');
 await expect(library.add(thread,'agent:'+ 'a'.repeat(64))).rejects.toThrow();
 detail=session(thread,dir,[]);await expect(library.add(thread,file.id)).rejects.toThrow();
});
it('keeps discovery opt-in for generic references without changing the PDF preview parser',()=>{
 const text='[data](./data.csv) `./notes.txt` :codex-file-citation{path="/tmp/output.zip" purpose="output"}\n```sh\n[hidden](/tmp/hidden.txt)\n```';
 expect(extractArtifactReferences(text).map(item=>item.name)).toEqual(['data.csv','notes.txt','output.zip']);
 expect(extractArtifactReferences(text,true).map(item=>item.name)).toEqual(['data.csv','notes.txt','output.zip']);
});
it('paginates name searches, excludes inaccessible sessions, and retains same-name distinct files',async()=>{
 const {dir,thread,other,docs}=await fixture();
 for(let i=0;i<62;i++)await docs.openBytes(thread,Buffer.from('content '+i),`File-${i}.txt`);
 await docs.openBytes(other,Buffer.from('different'), 'File-0.txt');
 const library=new FileLibrary(docs),first=await library.list(thread,'file',0),second=await library.list(thread,'file',60);
 expect(first.total).toBe(63);expect(first.items).toHaveLength(60);expect(first.nextOffset).toBe(60);expect(second.items).toHaveLength(3);expect(second.nextOffset).toBeNull();
 expect(new Set([...first.items,...second.items].map(item=>item.id)).size).toBe(63);
 expect((await library.list(thread,'File-0.txt',0)).items).toHaveLength(2);
 const restricted=new UwDocuments({directory:join(dir,'documents'),assertThread:async id=>{if(id===other)throw Error('archived');}});
 expect(await restricted.library()).toHaveLength(62);await expect(restricted.addFromLibrary(thread,other,(await docs.list(other)).items[0].id)).rejects.toThrow('archived');
});
it('degrades failed discovery without hiding saved files and does not put source paths in default markup',async()=>{
 const {thread,path,docs}=await fixture();await docs.open(thread,path);
 const library=new FileLibrary(docs,async()=>{throw Error('offline');}),page=await library.list(thread,'',0);
 expect(page.discoveryAvailable).toBe(false);expect(page.items).toHaveLength(1);
 const html=renderToStaticMarkup(<FileLibraryCard item={page.items[0]} currentThread={thread} disabled={false} onAdd={()=>{}}/>);
 expect(html).toContain('论文 notes.txt');expect(html).toContain('文件来源');expect(html).toContain('aria-expanded="false"');expect(html).not.toContain(path);expect(html).toContain('加入空间');
});
it('allows only the paired-device library read/add API surface',()=>{
 const base='/api/uw/codex/sessions/'+randomUUID()+'/documents/library';
 expect(isAllowedPublicRequest('GET',base)).toBe(true);expect(isAllowedPublicRequest('POST',base+'/add')).toBe(true);
 expect(isAllowedPublicRequest('DELETE',base)).toBe(false);expect(isAllowedPublicRequest('POST',base+'/scan-drive')).toBe(false);
});

it('invalidates cached library metadata after edits and rechecks archived-session access',async()=>{
 const {dir,thread,docs}=await fixture(),doc=await docs.openBytes(thread,Buffer.from('initial'),'initial.txt');
 let allowed=true,checks=0;
 const reader=new UwDocuments({directory:join(dir,'documents'),assertThread:async()=>{checks++;if(!allowed)throw Error('archived');}});
 const {readFile}=await import('node:fs/promises');
 const reads=()=>vi.mocked(readFile).mock.calls.filter(call=>String(call[0]).endsWith('/manifest.json')).length;
 const before=reads();expect((await reader.library())[0].name).toBe('initial.txt');expect(reads()-before).toBe(1);
 expect((await reader.library())[0].name).toBe('initial.txt');expect(reads()-before).toBe(1);
 // Simulate a manifest atomically replaced by a second host process.
 const path=join(dir,'documents',doc.id,'manifest.json');
 const record=JSON.parse(await readFile(path,'utf8'));record.name='renamed.txt';
 await writeFile(path+'.new',JSON.stringify(record));await rename(path+'.new',path);
 expect((await reader.library())[0].name).toBe('renamed.txt');
 allowed=false;expect(await reader.library()).toEqual([]);expect(checks).toBe(4);
});
