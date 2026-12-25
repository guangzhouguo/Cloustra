import {X509Certificate} from 'node:crypto';
import {mkdir,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

const run=promisify(execFile);
export async function fixedApplicationHash(appPath){
 await run('/usr/bin/codesign',['--verify','--deep','--strict',appPath]);
 const display=await run('/usr/bin/codesign',['-d','--verbose=4',appPath]);
 const value=(display.stdout+'\n'+display.stderr).match(/^CDHash=([a-f0-9]{40,64})$/m)?.[1];
 if(!value)throw Error('无法读取固定启动程序的签名身份。');return value;
}
/** Updating resources invalidates the main signature. Reuse the installed
 * signer, never downgrade a certificate-signed app to an ad-hoc identity. */
export async function signUpdatedApplication({appPath,stageApp,transactionDir}){
 await run('/usr/bin/codesign',['--verify','--deep','--strict',appPath]);
 const display=await run('/usr/bin/codesign',['-d','-r-','--verbose=4',appPath]);
 const description=display.stdout+'\n'+display.stderr;
 if(/^Signature=adhoc$/m.test(description)){
  await run('/usr/bin/codesign',['--force','--sign','-',stageApp]);
  await run('/usr/bin/codesign',['--verify','--deep','--strict',stageApp]);
  return;
 }
 const requirement=description.match(/^designated => (.+)$/m)?.[1];
 if(!requirement)throw Error('无法确认原应用的签名身份，未替换应用。');
 const certificates=join(transactionDir,'original-signing-certificates');
 await mkdir(certificates,{mode:0o700});
 try{
  const prefix=join(certificates,'certificate');
  await run('/usr/bin/codesign',['-d','--extract-certificates='+prefix,appPath]);
  const identity=new X509Certificate(await readFile(prefix+'0')).fingerprint.replaceAll(':','');
  try{
   await run('/usr/bin/codesign',['--force','--sign',identity,'--preserve-metadata=identifier,entitlements,requirements,runtime',stageApp],{timeout:30000,maxBuffer:1024*1024});
  }catch{
   throw Error('无法使用原应用的签名身份准备小更新。请由原签名者提供更新，或在本机配置对应签名证书；原应用和登录资料已保留。');
  }
  await run('/usr/bin/codesign',['--verify','--deep','--strict','-R='+requirement,stageApp]);
 }finally{await rm(certificates,{recursive:true,force:true});}
}
