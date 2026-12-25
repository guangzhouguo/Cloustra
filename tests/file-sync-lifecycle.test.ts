import {expect,it} from 'vitest';
import {mkdtempSync,rmSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {FileSyncManager} from '../src/server/file-sync-manager';

it('closes an unconfigured sync manager without a deferred write after its host is removed',async()=>{
 const root=mkdtempSync(join(tmpdir(),'sync-lifecycle-')),manager=new FileSyncManager(root);
 try{
  expect(manager.list().tasks).toEqual([]);
  const closing=manager.close();rmSync(root,{recursive:true,force:true});
  await expect(closing).resolves.toBeUndefined();expect(existsSync(root)).toBe(false);
 }finally{rmSync(root,{recursive:true,force:true});}
});

it('prevents a queued task from reviving an account after logout',async()=>{
 const root=mkdtempSync(join(tmpdir(),'sync-lock-')),source=mkdtempSync(join(tmpdir(),'sync-source-')),manager=new FileSyncManager(root);
 try{
  const id='01234567-1234-4123-8123-012345678901';
  const creating=manager.create({requestId:id,name:'资料',sourcePath:source,source:'folder',mode:'backup',
   accountId:id,remoteUrl:'http://127.0.0.1:1/',targetName:'测试主机',credentials:{cookie:'',csrfToken:'fixture-token'}});
  const failed=expect(creating).rejects.toThrow(/授权|登录|帐号/);
  await manager.lockAccount();
  await failed;
  expect(manager.list().tasks).toEqual([]);
 }finally{await manager.close();rmSync(root,{recursive:true,force:true});rmSync(source,{recursive:true,force:true});}
});
