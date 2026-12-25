import assert from 'node:assert/strict';
import {mkdtemp,rm,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import info from '../../../src/client/application-center/packages/paint-package.json' with {type:'json'};
import test from 'node:test';
import {desktopPaintPackage} from '../paint-package.mjs';
import {privatePath,windowsScript} from '../../../src/shared/private-files.mjs';
import {paintPackagePlugin} from '../../../scripts/paint-package-plugin.mjs';

test('keeps the verified PS archive for the selected account and host across control sessions',async()=>{
 const profile=await mkdtemp(join(tmpdir(),'cloustra-ps-')),target='a'.repeat(32),other='b'.repeat(32);
 try{
  let archive;paintPackagePlugin().generateBundle.call({emitFile(asset){archive=asset.source;}});
  await desktopPaintPackage(profile,target,'save',info.sha256,archive);
  await assert.rejects(desktopPaintPackage(profile,target,'save',info.sha256,new Uint8Array(1)),/无效/);
  assert.deepEqual(await desktopPaintPackage(profile,target,'read',info.sha256),Buffer.from(archive));
  assert.equal(await desktopPaintPackage(profile,other,'read',info.sha256),null);
  await desktopPaintPackage(profile,target,'remove');
  assert.equal(await desktopPaintPackage(profile,target,'read',info.sha256),null);
  await assert.rejects(desktopPaintPackage(profile,'../outside','save',info.sha256,archive),/安装位置/);
 }finally{await rm(profile,{recursive:true,force:true});}
});


test('Windows PS storage rejects shared directories and directory junctions',{skip:process.platform!=='win32'},async()=>{
 const profile=await mkdtemp(join(tmpdir(),'cloustra-ps-acl-')),outside=await mkdtemp(join(tmpdir(),'cloustra-ps-outside-')),target='a'.repeat(32),dir=join(profile,'paint-packages');
 try{
  let archive;paintPackagePlugin().generateBundle.call({emitFile(asset){archive=asset.source;}});
  await desktopPaintPackage(profile,target,'save',info.sha256,archive);
  assert.equal(privatePath(dir),true);
  windowsScript('$item=Get-Item -LiteralPath $env:BUTLER_ACL_TARGET;$acl=$item.GetAccessControl([System.Security.AccessControl.AccessControlSections]::Access);$acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule([System.Security.Principal.SecurityIdentifier]"S-1-5-32-545","Read","Allow")));$item.SetAccessControl($acl)',{env:{BUTLER_ACL_TARGET:dir}});
  for(const action of ['read','save','remove'])await assert.rejects(desktopPaintPackage(profile,target,action,info.sha256,archive),/私有权限/);
  await rm(dir,{recursive:true,force:true});await symlink(outside,dir,'junction');
  for(const action of ['read','save','remove'])await assert.rejects(desktopPaintPackage(profile,target,action,info.sha256,archive),/私有权限/);
 }finally{await rm(profile,{recursive:true,force:true});await rm(outside,{recursive:true,force:true});}
});
