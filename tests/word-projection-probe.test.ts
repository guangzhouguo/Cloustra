import {it,expect} from 'vitest';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {join,resolve} from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {WordProjectionProbe} from '../src/server/word-projection-probe.js';
import {validateRemoteCall,remoteContract} from '../src/shared/remote/registry.js';
const hash=(text:string)=>createHash('sha256').update(text).digest('hex');
it('advertises only fixed test-document operations and rejects caller file paths',()=>{
 expect(remoteContract('wordProjection.snapshot')).toMatchObject({mutation:'read'});
 expect(()=>validateRemoteCall({operation:'wordProjection.apply',params:{},query:{},body:{requestId:randomUUID(),path:'/etc/passwd',operations:[]}})).toThrow();
});
it('maps and edits the actual test DOCX, preserves request identity and detects external changes',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'word-projection-'));const service=new WordProjectionProbe({directory:dir,projectRoot:resolve('.'),enabled:true,python:'/usr/bin/python3'});
 try{const first=await service.snapshot(),block=first.blocks[1],request={requestId:randomUUID(),operations:[{targetId:block.id,beforeHash:hash(block.text),start:0,deleteCount:0,insertText:'手机😀：'}]};
 const saved=await service.apply(request);expect(saved.blocks[1].text).toBe('手机😀：'+block.text);expect((await service.apply(request)).revision).toBe(saved.revision);expect((await service.source()).subarray(0,2).toString()).toBe('PK');
 expect(await service.snapshot(saved.revision)).toEqual({unchanged:true,revision:saved.revision});
 }finally{await service.close();await rm(dir,{recursive:true,force:true});}
});
it('does not start a probe on a stable or unavailable host',async()=>{
 const service=new WordProjectionProbe({directory:tmpdir(),projectRoot:resolve('.'),enabled:false});
 await expect(service.snapshot()).rejects.toMatchObject({status:503});await service.close();
});
it('retains Chinese and emoji across large worker output chunks',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'word-projection-unicode-')),service=new WordProjectionProbe({directory:dir,projectRoot:resolve('.'),enabled:true});
 try{const block=(await service.snapshot()).blocks[1],text='中文😀'.repeat(5000);
 const result=await service.apply({requestId:randomUUID(),operations:[{targetId:block.id,beforeHash:hash(block.text),start:0,deleteCount:Array.from(block.text).length,insertText:text}]});expect(result.blocks[1].text).toBe(text);expect((await service.snapshot()).blocks[1].text).toBe(text);
 }finally{await service.close();await rm(dir,{recursive:true,force:true});}
});

it('keeps receipts across worker restart even after text returns to its earlier value',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'word-projection-receipts-')),options={directory:dir,projectRoot:resolve('.'),enabled:true};let service=new WordProjectionProbe(options);
 try{const block=(await service.snapshot()).blocks[1],request={requestId:randomUUID(),operations:[{targetId:block.id,beforeHash:hash(block.text),start:0,deleteCount:0,insertText:'前缀'}]};
 const first=await service.apply(request);await service.apply({requestId:randomUUID(),operations:[{targetId:block.id,beforeHash:hash(first.blocks[1].text),start:0,deleteCount:2,insertText:''}]});await service.close();service=new WordProjectionProbe(options);
 expect((await service.apply(request)).revision).toBe(first.revision);expect((await service.snapshot()).blocks[1].text).toBe(block.text);
 await expect(service.apply({...request,operations:[{...request.operations[0],insertText:'另一修改'}]})).rejects.toMatchObject({status:409});
 await service.close();const database=new DatabaseSync(join(dir,'Word投影测试.docx.receipts.sqlite3'));database.prepare('UPDATE receipts SET result=NULL WHERE id=?').run(request.requestId);database.close();service=new WordProjectionProbe(options);await expect(service.apply(request)).rejects.toMatchObject({status:422});expect((await service.snapshot()).blocks[1].text).toBe(block.text);
 }finally{await service.close();await rm(dir,{recursive:true,force:true});}
});
it('rejects XML-forbidden characters before changing the source document',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'word-projection-xml-')),service=new WordProjectionProbe({directory:dir,projectRoot:resolve('.'),enabled:true});
 try{const first=await service.snapshot(),block=first.blocks[1];for(const insertText of ['\ufffe','\uffff'])await expect(service.apply({requestId:randomUUID(),operations:[{targetId:block.id,beforeHash:hash(block.text),start:0,deleteCount:0,insertText}]})).rejects.toMatchObject({status:400});expect((await service.snapshot()).revision).toBe(first.revision);
 }finally{await service.close();await rm(dir,{recursive:true,force:true});}
});
