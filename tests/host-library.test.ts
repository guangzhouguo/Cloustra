import {afterEach,expect,it} from 'vitest';
import {mkdtemp,readFile,rm,symlink,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {HostLibrary} from '../src/server/host-library';
import type {LibraryEntry} from '../src/shared/host-library';

const cleanup:Array<()=>Promise<void>>=[];
afterEach(async()=>{for(const close of cleanup.splice(0).reverse())await close();});
async function fixture(){const root=await mkdtemp(join(tmpdir(),'cloustra-library-')),library=new HostLibrary(root);cleanup.push(async()=>{await library.close();await rm(root,{recursive:true,force:true});});return {root,library};}
const target=(entry:LibraryEntry)=>({id:entry.id,revision:entry.revision});
async function upload(library:HostLibrary,name='报告.txt',text='第一版',extra:{parentId?:string;replaceId?:string;revision?:number;category?:'file'|'backup'}={},requestId=randomUUID()){
 const bytes=Buffer.from(text);return (await library.ingest('device-a',requestId,{name,...extra},{name,mime:'application/octet-stream',size:bytes.length,bytes})).items[0];
}
async function content(library:HostLibrary,entry:LibraryEntry){const source=await library.source(entry.id,entry.revision);return (await readFile(source.path!)).toString();}

it('filters across nested folders before pagination, distinguishing sheets, presentations and PDF',async()=>{
 const {library}=await fixture(),folder=(await library.action('device-a',{action:'mkdir',requestId:randomUUID(),name:'旅行'})).items[0];
 const nested={parentId:folder.id};
 for(const name of ['行程.PDF','预算.CSV','周报.pptx','说明.txt'])await upload(library,name,'sample',nested);
 for(let i=0;i<61;i++)await upload(library,'记录'+i+'.txt');
 for(const [format,name] of [['pdf','行程.PDF'],['sheet','预算.CSV'],['slides','周报.pptx']] as const){
  const page=await library.list({view:'files',format});
  expect(page.items).toMatchObject([{name,parentName:'旅行'}]);expect(page.nextOffset).toBeNull();
 }
 const first=await library.list({view:'recent',format:'document'});
 expect(first.total).toBe(62);expect(first.nextOffset).toBe(60);
 expect((await library.list({view:'recent',q:'旅行'})).total).toBe(4);
 expect((await library.list({view:'files',parentId:folder.id,q:'记录'})).total).toBe(0);
});

it('organizes independent host files with stable identity, immutable copies and database pagination',async()=>{
 const {library}=await fixture(),folder=(await library.action('device-a',{action:'mkdir',requestId:randomUUID(),name:'项目'})).items[0],file=await upload(library);
 const renamed=(await library.action('device-a',{action:'rename',requestId:randomUUID(),...target(file),name:'新报告.txt'})).items[0];expect(renamed.id).toBe(file.id);
 const moved=(await library.action('device-a',{action:'move',requestId:randomUUID(),items:[target(renamed)],parentId:folder.id})).items[0];expect(moved.id).toBe(file.id);expect(moved.parentId).toBe(folder.id);
 const copied=(await library.action('device-a',{action:'copy',requestId:randomUUID(),items:[target(moved)]})).items[0];expect(copied.id).not.toBe(file.id);expect(await content(library,copied)).toBe('第一版');
 expect((await library.list({parentId:folder.id})).breadcrumbs).toEqual([{id:folder.id,name:'项目'}]);expect((await library.list({q:'报告'})).total).toBe(2);
 for(let n=0;n<61;n++)await upload(library,`文件-${n}.txt`,'x');
 const page=await library.list();expect(page.items).toHaveLength(60);expect(page.nextOffset).toBe(60);expect((await library.list({offset:60})).items).toHaveLength(3);
});

it('replays a committed operation after restart without duplicating content and rejects identity reuse',async()=>{
 const {root,library}=await fixture(),requestId=randomUUID(),file=await upload(library,'同名.txt','one',{},requestId);
 expect((await upload(library,'同名.txt','one',{},requestId)).id).toBe(file.id);
 await expect(upload(library,'同名.txt','two',{},requestId)).rejects.toMatchObject({status:409});
 await library.close();const reopened=new HostLibrary(root);cleanup.push(()=>reopened.close());expect((await upload(reopened,'同名.txt','one',{},requestId)).id).toBe(file.id);
 const other=await upload(reopened,'同名.txt','one');expect(other.id).not.toBe(file.id);expect(other.name).toBe('同名 (2).txt');
 const data=Buffer.from('one');await expect(reopened.ingest('other-device',requestId,{name:'同名.txt'},{name:'同名.txt',mime:'application/octet-stream',size:data.length,bytes:data})).rejects.toMatchObject({status:409});
});

it('rolls back batch collisions, refuses stale edits and prevents folder cycles',async()=>{
 const {library}=await fixture(),a=(await library.action('device-a',{action:'mkdir',requestId:randomUUID(),name:'A'})).items[0],b=(await library.action('device-a',{action:'mkdir',requestId:randomUUID(),name:'B'})).items[0];
 const first=await upload(library,'first.txt'),collision=await upload(library,'collision.txt');await upload(library,'collision.txt','existing',{parentId:a.id});
 await expect(library.action('device-a',{action:'move',requestId:randomUUID(),items:[target(first),target(collision)],parentId:a.id})).rejects.toMatchObject({status:409});expect((await library.entry(first.id)).parentId).toBeNull();
 const changed=(await library.action('device-a',{action:'rename',requestId:randomUUID(),...target(first),name:'changed.txt'})).items[0];
 await expect(library.action('device-a',{action:'trash',requestId:randomUUID(),items:[target(first)]})).rejects.toMatchObject({status:409});expect(await content(library,changed)).toBe('第一版');
 await library.action('device-a',{action:'move',requestId:randomUUID(),items:[target(b)],parentId:a.id});
 await expect(library.action('device-a',{action:'copy',requestId:randomUUID(),items:[target(a)],parentId:b.id})).rejects.toMatchObject({status:409});
});

it('trashes and restores whole folders without resurrecting previously deleted children',async()=>{
 const {library}=await fixture(),folder=(await library.action('device-a',{action:'mkdir',requestId:randomUUID(),name:'项目'})).items[0],file=await upload(library,'保留.txt','safe',{parentId:folder.id}),deleted=await upload(library,'先删.txt','old',{parentId:folder.id});
 await library.action('device-a',{action:'trash',requestId:randomUUID(),items:[target(deleted)]});
 const trashed=(await library.action('device-a',{action:'trash',requestId:randomUUID(),items:[target(folder)]})).items[0];
 await expect(library.source(file.id,file.revision)).rejects.toMatchObject({status:404});expect((await library.list({view:'trash'})).total).toBe(2);
 await library.action('device-a',{action:'mkdir',requestId:randomUUID(),name:'项目'});
 const restored=(await library.action('device-a',{action:'restore',requestId:randomUUID(),items:[target(trashed)]})).items[0];expect(restored.name).toBe('项目 (2)');expect(await content(library,await library.entry(file.id))).toBe('safe');
 await expect(library.entry(deleted.id)).rejects.toMatchObject({status:404});expect((await library.list({view:'trash'})).total).toBe(1);
});

it('retains five content versions and restores an old version as a new revision',async()=>{
 const {library}=await fixture();let file=await upload(library,'版本.txt','0');for(let n=1;n<=6;n++)file=await upload(library,file.name,String(n),{replaceId:file.id,revision:file.revision});
 const history=await library.history(file.id);expect(history.items).toHaveLength(5);expect(history.items.map(item=>item.revision)).toEqual([7,6,5,4,3]);
 const restored=(await library.action('device-a',{action:'restore-version',requestId:randomUUID(),...target(file),versionId:history.items[3].id})).items[0];expect(restored.revision).toBe(8);expect(await content(library,restored)).toBe('3');expect((await library.history(file.id)).items).toHaveLength(5);
 await expect(library.source(file.id,file.revision)).rejects.toMatchObject({status:409});
});

it('keeps unsafe names and symlink storage outside the library, and displays scripts as text',async()=>{
 const {root,library}=await fixture();for(const name of ['../escape','.secret','bad/name','x\\y','a:b'])await expect(upload(library,name)).rejects.toThrow();
 const script=await upload(library,'script.html','<script>alert("x")</script>');expect(await library.preview(script.id,script.revision)).toMatchObject({kind:'text',text:'<script>alert("x")</script>'});
 const fake=await upload(library,'fake.png','not an image');expect((await library.preview(fake.id,fake.revision)).kind).toBe('download');
 const picture=await upload(library,'photo.HEIC','synthetic'),video=await upload(library,'video.MOV','synthetic'),backup=await upload(library,'archive.zip','backup',{category:'backup'});
 expect((await library.list({view:'photos'})).items.map(item=>item.id).sort()).toEqual([fake.id,picture.id,video.id].sort());expect((await library.list({view:'backups'})).items.map(item=>item.id)).toEqual([backup.id]);
 const unsafe=join(root,'unsafe');await mkdir(unsafe);await mkdir(join(unsafe,'file-center'),{mode:0o700});await symlink(join(root,'file-center','objects'),join(unsafe,'file-center','objects'));const rejected=new HostLibrary(unsafe);cleanup.push(()=>rejected.close());await expect(rejected.list()).rejects.toMatchObject({status:503});
});
