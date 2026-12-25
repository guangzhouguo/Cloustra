import {it,expect,vi} from 'vitest';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {UwDocuments} from '../src/server/uw/documents';
const transport=vi.hoisted(()=>({post:vi.fn(),access:new AbortController()}));
vi.mock('../src/client/api',()=>({apiPost:transport.post,getAccessSignal:()=>transport.access.signal}));
import {saveTextDocument} from '../src/client/text-save-client';

it('recovers a lost final reply without duplicating a revision or splitting Unicode characters',async()=>{
 const home=await mkdtemp(join(tmpdir(),'text-client-save-')),docs=new UwDocuments({directory:home}),thread=randomUUID();
 try{const doc=await docs.openBytes(thread,Buffer.from('original'),'paper.md'),request={requestId:randomUUID(),revision:0,text:'中文🙂'.repeat(23000)};let dropped=false;
  transport.post.mockImplementation(async(path:string,body:any)=>{const result=path.endsWith('/parts')?await docs.saveTextPart(thread,doc.id,body):await docs.saveText(thread,doc.id,body);if(body.final&&!dropped){dropped=true;throw Error('Reply lost after the host committed');}return result;});
  await expect(saveTextDocument('/document/text',request)).rejects.toThrow('Reply lost');expect((await docs.get(thread,doc.id)).revision).toBe(1);
  expect((await saveTextDocument('/document/text',request)).revision).toBe(1);expect((await docs.download(thread,doc.id)).bytes.toString('utf8')).toBe(request.text);
  expect((await docs.downloadOriginal(thread,doc.id)).bytes.toString()).toBe('original');
 }finally{transport.post.mockReset();await docs.close();await rm(home,{recursive:true,force:true});}
});
