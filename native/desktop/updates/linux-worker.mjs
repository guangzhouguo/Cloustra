import {applyTransaction,readWorkerConfig,recoverTransaction} from './transaction.mjs';
import {inspectDelta,verifyDeltaPair} from './delta.mjs';
import {readFile,writeFile,readlink,lstat,unlink} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {resourcesDirectory,applicationExecutable,desktopEnvironment} from './layout.mjs';
import {startIndependent} from './independent-process.mjs';
import {assertLinuxDependencies} from './linux-dependencies.mjs';

const uid=()=>process.getuid();
const execute=promisify(execFile);
const alive=pid=>{try{process.kill(pid,0);return true;}catch(error){return error.code!=='ESRCH';}};
async function assertStopped(config){
 const expected=`${config.node} ${join(config.dist,'server/server/index.js')}`;
 let output;
 try{output=(await execute('/bin/ps',['-axo','pid=,uid=,command='],{encoding:'utf8',timeout:5000,maxBuffer:8*1024*1024,env:{...process.env,LC_ALL:'C'}})).stdout;}catch{throw Error('Cannot verify backend process absence; preserving data');}
 for(const line of output.split('\n')){
  const match=line.match(/^\s*(\d+)\s+(\d+)\s+(.+)$/);
  if(!match||Number(match[2])!==uid())continue;
  const pid=Number(match[1]);let cwd;
  let commandLine;
  try{commandLine=(await readFile(`/proc/${pid}/cmdline`,'utf8')).replace(/\0$/,'').split('\0').join(' ');}
  catch{if(!alive(pid))continue;throw Error('Cannot verify backend command line; preserving data');}
  if(commandLine!==expected)continue;
  try{cwd=await readlink('/proc/'+pid+'/cwd');
  }catch{if(!alive(pid))continue;}
  if(cwd===config.root)throw Error('Exact backend process remains and is still running; no data was restored');
  if(alive(pid))throw Error('Backend process identity is ambiguous; preserving data');
 }
}

process.umask(0o077);
try {
 const [action,path,...extra]=process.argv.slice(2);
 if(!['apply','recover'].includes(action)||!path||extra.length)throw Error('Usage: node worker.mjs apply|recover configPath');
 const config=await readWorkerConfig(path);
 const payload=()=>readFile(join(config.transactionDir,'payload.cloustra-update'));
 if(process.platform!=='linux'||config.mode)throw Error('Expected a Linux application update');
 const validateStages=async()=>{
  const buffer=await payload(),publicKey=await readFile(join(config.transactionDir,'public.pem')),{manifest}=inspectDelta(buffer,publicKey);
  if(!publicKey.equals(await readFile(join(resourcesDirectory(config.appPath),'cloustra-update-public.pem'))))throw Error('Update proof public key differs from the installed trust root');
  if(manifest.roots.join(',')!=='client,server,shell'||manifest.metadata.channel!=='development'||manifest.metadata.compatibility.platform!=='linux'||manifest.metadata.compatibility.arch!==process.arch)throw Error('Unexpected Linux update metadata');
  const baseRoots={shell:resourcesDirectory(config.appPath)},targetRoots={shell:resourcesDirectory(config.stageApp)};
  for(const name of ['client','server']){baseRoots[name]=join(config.root,'dist',name);targetRoots[name]=join(config.stageDist,name);}
  await verifyDeltaPair({buffer,publicKey,baseRoots,targetRoots});
  assertLinuxDependencies(await readFile(join(config.root,'package-lock.json')),manifest.metadata.compatibility.dependencies);
 };
 const validateShell=async()=>{await promisify(execFile)(applicationExecutable(config.appPath),['--cloustra-update-smoke='+resolve(path)],{env:desktopEnvironment(),timeout:30000,maxBuffer:1024*1024});};
 const journal=await (action==='apply'?applyTransaction:recoverTransaction)(config,{validateStages,validateShell,assertStopped});
 if(journal.status==='rolled-back')await writeFile(join(dirname(config.transactionDir),'last-result.json'),JSON.stringify({status:'rolled-back',transactionDir:config.transactionDir}),{mode:0o600});
 const activeFile=join(dirname(config.transactionDir),'active.json');
 try{const file=await lstat(activeFile),active=JSON.parse(await readFile(activeFile,'utf8'));if(file.isFile()&&file.uid===process.getuid()&&!(file.mode&0o077)&&active.configPath===resolve(path))await unlink(activeFile);}catch(error){if(error.code!=='ENOENT')throw error;}
 process.stdout.write(JSON.stringify({id:journal.id,status:journal.status,phase:journal.phase,...(journal.error?{error:journal.error}:{})})+'\n');
 process.exitCode=journal.status==='committed'?0:2;
 // This is the application's own post-update relaunch. The worker lives outside
 // the bundle being exchanged and never launches a path from the update payload.
 if(action==='apply'){
  await startIndependent('desktop',applicationExecutable(config.appPath),[],{env:desktopEnvironment(),stdio:'ignore'});
 }
} catch(error) {
 process.stderr.write(JSON.stringify({status:'recovery-required',code:error.code??'UPDATE_FAILED',error:error instanceof Error?error.message:String(error)})+'\n');
 process.exitCode=error.code==='UPDATER_BUSY'?75:1;
}
