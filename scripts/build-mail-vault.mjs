import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join,resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
export function buildMailVault(root,serverStage){
 if(process.platform!=='darwin')return;
 const bin=join(serverStage,'native/ButlerMailVault');mkdirSync(dirname(bin),{recursive:true});
 const temporary=mkdtempSync(join(tmpdir(),'butler-mail-vault-build-'));
 const run=(cmd,args)=>{const r=spawnSync(cmd,args,{stdio:'inherit'});if(r.error||r.status!==0)throw Error('Mail credential helper build failed');};
 try{
  for(const arch of ['arm64','x86_64'])run('/usr/bin/xcrun',['swiftc',join(root,'native/mail-vault/main.swift'),'-O','-target',`${arch}-apple-macosx13.0`,'-o',join(temporary,arch)]);
  run('/usr/bin/lipo',['-create',join(temporary,'arm64'),join(temporary,'x86_64'),'-output',bin]);
  run('/usr/bin/codesign',['--force','--sign','-','--identifier','com.macbutler.mail-vault',bin]);
 }finally{rmSync(temporary,{recursive:true,force:true});}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))buildMailVault(resolve(dirname(fileURLToPath(import.meta.url)),'..'),resolve(process.argv[2]??'dist/server'));
