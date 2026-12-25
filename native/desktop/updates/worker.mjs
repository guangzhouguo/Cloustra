import {applyTransaction,readWorkerConfig,recoverTransaction} from './transaction.mjs';
import {inspectDelta,verifyDeltaPair} from './delta.mjs';
import {fixedApplicationHash} from './signing.mjs';
import {isDeepStrictEqual} from 'node:util';
import {readFile,writeFile,lstat,unlink} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

process.umask(0o077);
try {
 const [action,path,...extra]=process.argv.slice(2);
 if(!['apply','recover'].includes(action)||!path||extra.length)throw Error('Usage: node worker.mjs apply|recover configPath');
 const config=await readWorkerConfig(path);
 const payload=()=>readFile(join(config.transactionDir,'payload.cloustra-update'));
 const checkImmutable=async()=>{if(config.mode&&await fixedApplicationHash(config.appPath)!==config.immutableHash)throw Error('Fixed application identity changed during module update');};
 await checkImmutable();
 const validateStages=async()=>{
  const buffer=await payload(),publicKey=await readFile(join(config.transactionDir,'public.pem')),{manifest}=inspectDelta(buffer,publicKey);
  if(!publicKey.equals(await readFile(join(config.appPath,'Contents/Resources/cloustra-update-public.pem'))))throw Error('Update proof public key differs from the installed trust root');
  if(config.mode){
   await checkImmutable();
   if(manifest.roots.join(',')!==(config.mode==='runtime-only'?'shell':'client,server,shell'))throw Error('Runtime update mode does not match signed roots');
   const descriptor=JSON.parse(await readFile(join(config.appPath,'Contents/Resources/cloustra-bootstrap.json')));
   if(descriptor.format!=='cloustra-fixed-shell-v1'||!isDeepStrictEqual(descriptor.compatibility,manifest.metadata.compatibility)||manifest.metadata.channel!=='development')throw Error('Runtime compatibility changed before activation');
   if(!buffer.equals(await readFile(join(config.stageApp,'proof.cloustra-update'))))throw Error('Staged startup proof differs from verified update');
  }
  const baseRoots={shell:config.mode?join(config.runtimePath,'resources'):join(config.appPath,'Contents/Resources')},targetRoots={shell:join(config.stageApp,config.mode?'resources':'Contents/Resources')};
  if(config.mode!=='runtime-only')for(const name of ['client','server']){baseRoots[name]=join(config.root,'dist',name);targetRoots[name]=join(config.stageDist,name);}
  await verifyDeltaPair({buffer,publicKey,baseRoots,targetRoots});
 };
 const validateShell=async()=>{const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;delete env.NODE_OPTIONS;delete env.NODE_PATH;await promisify(execFile)(join(config.appPath,'Contents/MacOS/Butler Browser Dev'),['--cloustra-update-smoke='+resolve(path)],{env,timeout:30000,maxBuffer:1024*1024});await checkImmutable();};
 const journal=await (action==='apply'?applyTransaction:recoverTransaction)(config,{validateStages,validateShell});
 if(journal.status==='committed'&&config.mode){
  const pointer=join(config.root,'.local/pending-desktop-runtime.json');
  try{const info=await lstat(pointer),value=JSON.parse(await readFile(pointer)),{manifest}=inspectDelta(await payload(),await readFile(join(config.transactionDir,'public.pem')));if(info.isFile()&&!info.isSymbolicLink()&&info.uid===process.getuid()&&!(info.mode&0o077)&&value.runtimeBuildId===manifest.metadata.runtimeBuildId)await unlink(pointer);}catch(error){if(error.code!=='ENOENT')process.stderr.write('{"warning":"pending-runtime-record-retained"}\n');}
 }
 if(journal.status==='rolled-back')await writeFile(join(dirname(config.transactionDir),'last-result.json'),JSON.stringify({status:'rolled-back',transactionDir:config.transactionDir}),{mode:0o600});
 const activeFile=join(dirname(config.transactionDir),'active.json');
 try{const file=await lstat(activeFile),active=JSON.parse(await readFile(activeFile,'utf8'));if(file.isFile()&&file.uid===process.getuid()&&!(file.mode&0o077)&&active.configPath===resolve(path))await unlink(activeFile);}catch(error){if(error.code!=='ENOENT')throw error;}
 process.stdout.write(JSON.stringify({id:journal.id,status:journal.status,phase:journal.phase,...(journal.error?{error:journal.error}:{})})+'\n');
 process.exitCode=journal.status==='committed'?0:2;
 // This is the application's own post-update relaunch. The worker lives outside
 // the bundle being exchanged and never launches a path from the update payload.
 if(action==='apply')await promisify(execFile)('/usr/bin/open',[config.appPath]);
} catch(error) {
 process.stderr.write(JSON.stringify({status:'recovery-required',code:error.code??'UPDATE_FAILED',error:error instanceof Error?error.message:String(error)})+'\n');
 process.exitCode=error.code==='UPDATER_BUSY'?75:1;
}
