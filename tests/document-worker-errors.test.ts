import {randomUUID} from 'node:crypto';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {UwDocuments} from '../src/server/uw/documents';
import english from '../src/client/locales/en.json';

it.each(['missing interpreter','empty interpreter path','failed import','password-protected PDF'])('handles %s without leaking system diagnostics',async scenario=>{
 const root=await mkdtemp(join(tmpdir(),'document-worker-'));
 const worker=join(root,'worker.cjs'),observed:boolean[]=[];
 const docs=new UwDocuments({directory:join(root,'docs'),worker,
  python:scenario==='missing interpreter'?join(root,'absent'):scenario==='empty interpreter path'?'':process.execPath,
  onRuntime:(id,available)=>{if(id==='documents')observed.push(available);}});
 try{
  await writeFile(worker,scenario==='failed import'
   ?'console.error("private system diagnostics");process.exitCode=78;'
   :'console.log(JSON.stringify({ok:false,status:422,error:"此 PDF 需要密码，请先解除密码保护。"}));');
  const open=docs.openBytes(randomUUID(),Buffer.from('%PDF-1.4\n'),'example.pdf');
  if(scenario==='password-protected PDF'){
   await expect(open).rejects.toMatchObject({status:422,message:'此 PDF 需要密码，请先解除密码保护。'});
   expect(observed).toEqual([]);
  }else{
   const error=await open.then(()=>{throw Error('Expected document open to fail');},(e:Error)=>e);
   expect(error).toMatchObject({status:503,message:expect.stringMatching(/功能状态.*重新检测/)});
   expect(error.message).not.toContain(root);
   expect(error.message).not.toMatch(/private system diagnostics|安装脚本|文件格式/);
   expect(english[error.message as keyof typeof english]).toMatch(/Feature status.*Check again/);
   expect(observed).toEqual([false]);
  }
 }finally{await docs.close();await rm(root,{recursive:true,force:true});}
});
