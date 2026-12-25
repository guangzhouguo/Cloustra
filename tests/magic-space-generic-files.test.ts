import {afterEach,expect,it} from 'vitest';
import {mkdtemp,rm,readFile} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';import {randomUUID} from 'node:crypto';
import {UwDocuments} from '../src/server/uw/documents';
import {validateDocument} from '../src/client/uw-document-client';
const folders:string[]=[];afterEach(async()=>{for(const folder of folders.splice(0))await rm(folder,{recursive:true,force:true});});
it.each(['notes.txt','archive.zip','script.html','data.csv'])('stores %s without executing or pretending to preview it',async name=>{
 const folder=await mkdtemp(join(tmpdir(),'butler-generic-'));folders.push(folder);
 const docs=new UwDocuments({directory:folder,python:'/not/a/renderer'}),thread=randomUUID(),bytes=Buffer.from('<script>do not execute</script>');
 const doc=await docs.openBytes(thread,bytes,name);expect(validateDocument(doc,thread)).toMatchObject({kind:'file',pageCount:0,name});
 expect((await docs.openBytes(thread,bytes,name)).id).toBe(doc.id);
 const download=await docs.download(thread,doc.id);expect(download.bytes.equals(bytes)).toBe(true);expect(download.mime).toBe('application/octet-stream');expect(download.name).toBe(name);
 expect(await docs.resolve(thread,doc.sourcePath)).toMatchObject({id:doc.id});
 await expect(docs.get(randomUUID(),doc.id)).rejects.toThrow();
 await expect(docs.page(thread,doc.id,1)).rejects.toThrow();
 const request=await docs.buildDispatch(thread,doc.id,0,{requestId:randomUUID(),note:'Read this file'});
 const frozen=/文件：[^\n]*\]\(<([^>]+)>\)/.exec(request.text)![1];expect(frozen).not.toBe(doc.sourcePath);expect(await readFile(frozen)).toEqual(bytes);expect(request.text).toContain(name);expect(request.attachmentIds).toBeUndefined();
});
