import test from 'node:test';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync,writeFileSync,symlinkSync,unlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

// Isolate the platform and PowerShell test double from the runner. The real
// inherited-ACL and changed-grant tests run on Windows in windows-runtime.
test('a batch caches only unchanged positive checks and falls back on malformed replies',()=>{
 const root=mkdtempSync(join(tmpdir(),'cloustra-dacl-'));
 try{
  execFileSync(process.execPath,['--input-type=module','-e',String.raw`
   import assert from 'node:assert/strict';
   import {join} from 'node:path';
   import {writeFileSync} from 'node:fs';
   import cp from 'node:child_process';
   import {syncBuiltinESMExports} from 'node:module';
   const files=['a','b [中文]','c','d'].map(n=>join(process.argv[1],n));
   for(const file of files)writeFileSync(file,'initial');
   let batch=0,individual=0;
   cp.execFileSync=(_file,_args,options)=>{
    if(options.input){
     batch++;
     if(batch===1){
      assert.deepEqual(JSON.parse(options.input),files);
      writeFileSync(files[2],'replaced during query');
      return '1010';
     }
     return '1';
    }
    individual++;
    return 'denied';
   };
   syncBuiltinESMExports();
   Object.defineProperty(process,'platform',{value:'win32'});
   const {primePrivatePaths,privatePath}=await import('./src/shared/private-files.mjs');
   primePrivatePaths(files);
   assert.deepEqual(files.map(f=>privatePath(f)),[true,false,false,false]);
   assert.equal(individual,3);
   primePrivatePaths(files);
   assert.equal(batch,2);
   assert.equal(privatePath(files[1]),false);
   writeFileSync(files[0],'different contents');
   assert.equal(privatePath(files[0]),false);
   assert.equal(individual,5);
  `,root],{timeout:10000,stdio:'pipe',env:{...process.env,MAC_BUTLER_RELEASE_CHANNEL:'stable'}});
 }finally{rmSync(root,{recursive:true,force:true});}
});

test('Windows development host rechecks inherited permissions without launching a shell per file',
 {skip:process.platform!=='win32'||process.arch!=='x64'},async()=>{
  const {secureDirectory}=await import('../../../src/shared/private-files.mjs');
  const root=mkdtempSync(join(tmpdir(),'cloustra-acl-fixture-'));
  const link=root+'-link';
  try{
   secureDirectory(root);
   const file=join(root,'文件 [1].json'),other=join(root,'other.json');
   writeFileSync(file,'{}');writeFileSync(other,'{}');
   symlinkSync(root,link,'junction');
   // Only the test data receives an extra grant. Compare both implementations
   // before and after the same path changes, including a stale caller stat.
   const change='$acl=Get-Acl -LiteralPath $env:BUTLER_ACL_TARGET;'+
    '$rule=New-Object System.Security.AccessControl.FileSystemAccessRule([System.Security.Principal.SecurityIdentifier]"S-1-5-32-545","Read","Allow");'+
    '$acl.AddAccessRule($rule);Set-Acl -LiteralPath $env:BUTLER_ACL_TARGET -AclObject $acl';
   execFileSync(process.execPath,['--input-type=module','-e',String.raw`
    import assert from 'node:assert/strict';
    import cp from 'node:child_process';
    import {syncBuiltinESMExports} from 'node:module';
    import {lstatSync} from 'node:fs';
    const [root,file,other,link,change]=process.argv.slice(1);
    const {windowsScript}=await import('./src/shared/private-files.mjs');
    let calls=0;const original=cp.execFileSync;
    cp.execFileSync=(...args)=>{calls++;return original(...args)};
    syncBuiltinESMExports();
    const {primePrivatePaths,privatePath}=await import('./src/shared/private-files.mjs?measured');
    const stale=lstatSync(file);
    primePrivatePaths([root,file,other]);
    assert(privatePath(root)&&privatePath(file)&&privatePath(other));
    assert.equal(privatePath(link),false);
    assert.equal(calls,0);
    windowsScript(change,{env:{BUTLER_ACL_TARGET:file}});
    assert.equal(calls,1); // the explicit Set-Acl above
    calls=0;
    assert.equal(privatePath(file,stale),false);
    assert.equal(privatePath(file),false);
    assert.equal(privatePath(other),true);
    assert.equal(calls,0);
    process.env.MAC_BUTLER_RELEASE_CHANNEL='stable';
    const fallback=await import('./src/shared/private-files.mjs?fallback');
    assert.equal(fallback.privatePath(file),false);
    assert.equal(fallback.privatePath(other),true);
    assert.equal(calls,2);
   `,root,file,other,link,change],{timeout:30000,stdio:'pipe',env:{...process.env,MAC_BUTLER_RELEASE_CHANNEL:'development'}});
  }finally{
   try{unlinkSync(link);}catch(error){if(error.code!=='ENOENT')throw error;}
   rmSync(root,{recursive:true,force:true});
  }
 });
