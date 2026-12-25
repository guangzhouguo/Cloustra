// Debian owns /opt/cloustra. The desktop can stage a signed package, quiesce
// its own service and preserve recovery files, but never upgrades as root.
import {execFile} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {basename,dirname,isAbsolute,join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {statfs} from 'node:fs/promises';
import {constants,link,lstat,mkdir,open,readFile,realpath,rename,rm,unlink,writeFile} from './raw-fs.mjs';

const run=promisify(execFile);
const kind='cloustra-linux-deb-v1';
const check=value=>{if(!value)throw Error('Invalid Linux update state');};
const optional=async path=>lstat(path).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
const privateMode=info=>info.uid===process.getuid()&&!(info.mode&0o077);
async function privateDirectory(path){
 const info=await lstat(path);
 check(info.isDirectory()&&privateMode(info)&&await realpath(path)===path);
}
async function hashFile(path){
 const handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
 try{
  const info=await handle.stat();
  check(info.isFile()&&privateMode(info)&&info.nlink===1&&info.size>0);
  const hash=createHash('sha256');
  for await(const bytes of handle.createReadStream({autoClose:false}))hash.update(bytes);
  await handle.sync();
  return hash.digest('hex');
 }finally{await handle.close();}
}
async function verifyPackage(path,expected){
 const info=await lstat(path);
 check(info.size===expected.size&&info.isFile()&&await hashFile(path)===expected.sha256);
}
const systemEnvironment={PATH:'/usr/bin:/bin',LC_ALL:'C'};
async function reserveSpace(directory,data,size){
 const {stdout}=await run('/usr/bin/du',['--bytes','--summarize','--total','--',data,...appFiles.map(file=>join('/',file))],
  {env:systemEnvironment,timeout:120000});
 const bytes=BigInt(stdout.trimEnd().split('\n').at(-1).split('\t')[0]);
 const disk=await statfs(directory,{bigint:true});
 check(disk.bavail*disk.bsize>bytes+BigInt(size)+256n*1024n*1024n);
}
export async function archiveLinuxBackup(directory,name,base,paths){
 check(['application','data'].includes(name));
 const file=join(directory,name+'.tar');
 // No shell, inherited TAR_OPTIONS, dereferencing or extraction. Compare the
 // tar with the stopped source before publishing the recovery receipt.
 const options={cwd:base,env:systemEnvironment,timeout:30*60_000};
 const handle=await open(file,'wx',0o600);await handle.close();
 await run('/usr/bin/tar',['--create','--file',file,'--',...paths],options);
 await run('/usr/bin/tar',['--compare','--file',file],options);
 return hashFile(file);
}
async function sameFile(path,info){
 const current=await optional(path);
 return current&&current.dev===info.dev&&current.ino===info.ino;
}

// active.json uses the existing host admission gate. An interrupted download
// has no lock. An interrupted backup has not modified the app or the data.
// Only release a stale lock of our own type after the singleton is acquired.
export async function recoverLinuxOnline(host){
 check(host.channel==='stable'&&isAbsolute(host.dataDir));
 const parent=host.dataDir+' Updates',path=join(parent,'active.json');
 const info=await optional(path);if(!info)return;
 await privateDirectory(parent);
 check(info.isFile()&&privateMode(info)&&info.size<=4096);
 const tx=JSON.parse(await readFile(path,'utf8'));
 if(tx.kind!==kind)return;
 check(tx.format===1&&tx.dataDir===host.dataDir&&tx.phase==='preparing'&&Number.isSafeInteger(tx.pid)&&tx.pid>1);
 try{process.kill(tx.pid,0);return;}catch(error){if(error.code!=='ESRCH')throw error;}
 if(await sameFile(path,info))await unlink(path);
}

async function acquire(host,folder){
 const active=join(dirname(folder),'active.json'),pending=join(folder,'lock.json');
 const lock={kind,format:1,phase:'preparing',dataDir:host.dataDir,pid:process.pid};
 await writeFile(pending,JSON.stringify(lock),{flag:'wx',mode:0o600,flush:true});
 const info=await lstat(pending);
 await link(pending,active);
 try{await unlink(pending);}catch(error){if(await sameFile(active,info))await unlink(active);throw error;}
 return async()=>{check(await sameFile(active,info));await unlink(active);};
}

const appFiles=['opt/cloustra','usr/bin/cloustra','usr/share/applications/cloustra.desktop','usr/share/icons/hicolor/512x512/apps/cloustra.png'];
export async function installLinuxOnline({app,host,dialog,getBrowser,shell,window,installer,status,expected},
 {request=fetch,backup=archiveLinuxBackup,space=reserveSpace,platform=process.platform}={}){
 const label=(zh,en)=>getBrowser()?.language==='en'?en:zh;
 const busy=Error('Linux update busy');
 const data=host.dataDir,parent=data+' Updates',folder=join(parent,randomUUID());
 const validName=/^Cloustra-(\d+\.\d+\.\d+)-linux-amd64\.deb$/.exec(expected.name);
 check(platform==='linux'&&host.channel==='stable'&&host.root==='/opt/cloustra/resources/host'
  &&host.homeURL==='http://127.0.0.1:4317/'&&isAbsolute(data)&&data===resolve(data)&&data!=='/'
  &&status.channel==='stable'&&status.projectRoot===host.root&&status.version===app.getVersion()
  &&status.owned===true&&status.quarantined===false&&status.launchId&&status.buildId&&status.csrfToken
  &&validName&&isAbsolute(installer)&&expected.name===basename(installer));
 async function ready(locked){
  if(window.isDestroyed()||await getBrowser().updateBlocked())throw busy;
  const local=async(route,options={})=>{
   const response=await request(host.homeURL+'api/desktop-updates/'+route,{redirect:'error',signal:AbortSignal.timeout(15000),...options});
   check(response.status===200);return response.json();
  };
  const current=await local('status');
  for(const key of ['channel','projectRoot','owned','version','buildId','launchId','csrfToken'])check(current[key]===status[key]);
  check(current.quarantined===locked);
  const result=await local('drain',{method:'POST',headers:{Origin:new URL(host.homeURL).origin,'X-Butler-Token':status.csrfToken}});
  if(result.busy!==false||window.isDestroyed())throw busy;
 }
 let release,stopped=false,handedOff=false,created=false,complete=false;
 try{
  await ready(false);
  await privateDirectory(data);
  await mkdir(parent,{recursive:true,mode:0o700});await privateDirectory(parent);
  await mkdir(folder,{mode:0o700});created=true;
  window.setProgressBar?.(2);
  await space(folder,data,expected.size);
  const path=join(folder,expected.name);
  // The download may be on a different filesystem. Keep the confirmed file in
  // the private recovery directory after the caller cleans its temporary files.
  const input=await open(installer,constants.O_RDONLY|constants.O_NOFOLLOW);
  try{
   const info=await input.stat();check(info.isFile()&&privateMode(info)&&info.size===expected.size);
   await writeFile(path,input.createReadStream({autoClose:false}),{flag:'wx',mode:0o600,flush:true});
  }finally{await input.close();}
  await verifyPackage(path,expected);
  const application=await backup(folder,'application','/',appFiles);
  release=await acquire(host,folder);
  await ready(true);
  await host.stop();stopped=true;
  check(!await optional(join(data,'server.pid'))&&!await optional(join(data,'server-process.json')));
  const files=await backup(folder,'data',data,['.']);
  const receipt={format:1,channel:'stable',from:status.version,buildId:status.buildId,to:validName[1],
   applicationSHA256:application,dataSHA256:files,installerSHA256:expected.sha256};
  const pending=join(folder,'backup.tmp');
  await writeFile(pending,JSON.stringify(receipt)+'\n',{flag:'wx',mode:0o600,flush:true});
  await rename(pending,join(folder,'backup.json'));complete=true;
  if(window.isDestroyed()||await getBrowser().updateBlocked())throw busy;
  await verifyPackage(path,expected);
  // Successful open means only that the OS accepted the request. Installation,
  // authentication and cancellation are controlled by the system installer.
  check(await shell.openPath(path)==='');
  handedOff=true;
 }catch(error){
  if(release){await release();release=null;}
  try{if(created&&!complete)await rm(folder,{recursive:true,force:true});}
  finally{if(stopped&&!handedOff)await host.start();}
  if(!window.isDestroyed())await dialog.showMessageBox(window,{type:error===busy?'info':'error',
   message:error===busy?label('请先完成正在运行的任务并保存更改，再检查更新。','Finish active tasks and save your changes before checking for updates again.')
    :label('无法备份或打开系统安装器，已保留当前版本。请检查可用空间和系统安装器。','Could not back up or open the system installer. Check free space and your package installer. Your current version was kept.')});
  return false;
 }finally{if(release)await release();}
 app.quit();
 return true;
}
