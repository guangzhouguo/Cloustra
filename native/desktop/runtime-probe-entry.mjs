import {app,safeStorage} from 'electron';
import {lstat,readFile,writeFile,rename} from './updates/raw-fs.mjs';
import {randomUUID} from 'node:crypto';

export const probeBuild='bundled';
const probe=globalThis[Symbol.for('cloustra.runtime.probe')],runtime=globalThis[Symbol.for('cloustra.runtime')];
if(!probe||!runtime)throw Error('Private runtime probe context required');
async function run(){
await app.whenReady();
const result={probeBuild,version:runtime.metadata.version,runtimeBuildId:runtime.metadata.runtimeBuildId??runtime.metadata.buildId,success:false};
try{
 if(probe.operation==='inspect')result.success=true;
 else{
  if(!safeStorage.isEncryptionAvailable())throw Error('Secure storage unavailable');
  const marker='Cloustra synthetic encrypted runtime continuity v1';
  if(probe.operation==='seed'){await writeFile(probe.cipherPath,safeStorage.encryptString(marker),{flag:'wx',mode:0o600});result.success=true;}
  else{
   const info=await lstat(probe.cipherPath);if(!info.isFile()||info.isSymbolicLink()||info.nlink!==1||info.uid!==process.getuid()||info.mode&0o077||info.size>4096)throw Error('Invalid private synthetic ciphertext');
   try{result.success=safeStorage.decryptString(await readFile(probe.cipherPath))===marker;}catch{result.success=false;}
   result.encryptedMarkerRecovered=result.success;
  }
 }
}catch{result.success=false;}
const temporary=probe.resultPath+'.'+randomUUID()+'.tmp';await writeFile(temporary,JSON.stringify(result),{mode:0o600,flag:'wx'});await rename(temporary,probe.resultPath);app.exit(result.success?0:1);

}
void run().catch(()=>app.exit(1));
