import {expect,it,vi} from 'vitest';
import {join} from 'node:path';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {createDocumentStartup,verifyDocumentTools,checkedDocuments,checkDesktopDocuments} from '../src/server/desktop-document-setup';

it('installs first and reports the two actual round trips independently',async()=>{
 const order:string[]=[];
 const plan={python:'/private/engine',install:async()=>{order.push('install');return '/private/engine';}};
 const verify=vi.fn(async(path:string)=>{order.push(path);return {documents:false,layeredImages:true};});
 const [a,b]=await Promise.all([checkedDocuments(plan,undefined,verify),checkedDocuments(plan,undefined,verify)]);
 expect(a).toEqual({python:plan.python,documents:false,layeredImages:true});
 expect(b).toEqual(a);
 expect(order).toEqual(['install','/private/engine']);
 await checkedDocuments(plan,undefined,verify);
 expect(verify).toHaveBeenCalledTimes(2);
});
it('never executes an unverified, redirected or cancelled interpreter',async()=>{
 const verify=vi.fn(),python='/private/test';
 await expect(checkedDocuments({python,install:async()=>{throw Error('offline');}},undefined,verify)).rejects.toThrow('offline');
 await expect(checkedDocuments({python,install:async()=>'/other'},undefined,verify)).rejects.toThrow();
 await expect(checkedDocuments({python,install:async()=>python},AbortSignal.abort(),verify)).rejects.toThrow();
 expect(verify).not.toHaveBeenCalled();
});
it('refuses a damaged package without inheriting an old virtual environment',async()=>{
 const root=mkdtempSync(join(tmpdir(),'Cloustra no assets '));
 try{
  await expect(checkDesktopDocuments(root,root,root)).rejects.toThrow();
 }finally{rmSync(root,{recursive:true,force:true});}
});
it.skipIf(process.platform==='win32')('treats missing, invalid and unsuccessful probe outputs as unavailable',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'环境检查 ')),python=join(dir,'python');
 try{
  for(const script of [null,'echo ok','echo \'{"documents":"yes","layeredImages":1}\'','echo \'{"documents":true,"layeredImages":true}\'; exit 1']){
   if(script)writeFileSync(python,'#!/bin/sh\n'+script+'\n',{mode:0o700});
   expect(await verifyDocumentTools(python)).toEqual({documents:false,layeredImages:false});
  }
 }finally{rmSync(dir,{recursive:true,force:true});}
});

it('waits for the upgrade barrier, starts once, and supports explicit rechecks',async()=>{
 const check=vi.fn(async()=>({documents:true,layeredImages:false}));
 const startup=createDocumentStartup(check);
 expect(startup.start(true)).toBeUndefined();
 expect(check).not.toHaveBeenCalled();
 const result=startup.start(false);
 expect(startup.start(false)).toBe(result);
 expect(await result).toEqual({documents:true,layeredImages:false});
 await startup.recheck();
 expect(check).toHaveBeenCalledTimes(2);
});
it('does not mark a failed installation ready or retry on each heartbeat',async()=>{
 const check=vi.fn().mockRejectedValueOnce(Error('offline')).mockResolvedValue({documents:true,layeredImages:true});
 const startup=createDocumentStartup(check);
 expect(await startup.start(false)).toEqual({documents:false,layeredImages:false});
 await startup.start(false);
 expect(check).toHaveBeenCalledTimes(1);
 expect(await startup.recheck()).toEqual({documents:true,layeredImages:true});
});
