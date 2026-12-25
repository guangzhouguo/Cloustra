import {it,expect} from 'vitest';
import {mkdtemp,writeFile,rm,readFile} from 'node:fs/promises';
import {join} from 'node:path';import {tmpdir} from 'node:os';
import {FileLibrary} from '../src/server/uw/file-library';import {UwDocuments} from '../src/server/uw/documents';
const thread='11111111-1111-4111-8111-111111111111';
it('keeps observed file metadata across history windows and restart without importing or previewing bytes',async()=>{
 const root=await mkdtemp(join(tmpdir(),'file-references-')),path=join(root,'archive.zip'),index=join(root,'references'),docs=new UwDocuments({directory:join(root,'docs'),python:'/missing-python'});await writeFile(path,'archive bytes');
 let visible=true,archived=false;const read=async()=>({session:{id:thread,provider:'codex',cwd:root,archived},items:visible?[{role:'assistant',text:`[archive](<${path}>)`}]:[]}) as any;
 try{
  const first=await new FileLibrary(docs,read,index).discovered(thread);expect(first).toHaveLength(1);visible=false;
  const restarted=new FileLibrary(docs,read,index);expect(await restarted.discovered(thread)).toEqual(first);expect((await docs.list(thread)).items).toEqual([]);
  for(const value of await Promise.all([restarted.discovered(thread),new FileLibrary(docs,read,index).discovered(thread)]))expect(value).toEqual(first);
  const stored=await readFile(join(index,'catalog.sqlite'));expect(stored.includes(Buffer.from('archive bytes'))).toBe(false);
  await rm(path);expect(await restarted.discovered(thread)).toMatchObject([{available:false,name:'archive.zip'}]);
  archived=true;await expect(restarted.discovered(thread)).rejects.toThrow();
 }finally{await docs.close();await rm(root,{recursive:true,force:true});}
});
