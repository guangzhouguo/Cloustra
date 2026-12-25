import {createHash,randomUUID} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pipeline} from 'node:stream/promises';
import {DELTA_LIMITS} from './delta.mjs';
import {createWriteStream,mkdtemp,readFile,rename,rm,writeFile} from './raw-fs.mjs';

const version=/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
const build=/^development-[A-Za-z0-9][A-Za-z0-9._-]{0,83}$/;
const validVersion=value=>typeof value==='string'&&value.length<=80&&version.test(value);
const validBuild=value=>typeof value==='string'&&build.test(value);
const focusInterval=60*60_000;
class UpdateUnavailable extends Error {
 constructor(status){super('Update check unavailable');this.status=status;}
}
function checkFailure(error,text){
 switch(error instanceof UpdateUnavailable?error.status:undefined){
  case 403:return text('更新授权未通过，请重新检查更新。若仍无法检查，请联系发布者。','This update check was not authorized. Try again. If the problem persists, contact the publisher.');
  case 404:return text('本机后台不支持检查更新。请先升级到带更新功能的完整版本。','The local service does not support update checks. Install a full build with the updater first.');
  case 409:return text('本机尚未准备好检查更新。请确认已接入云端，稍后重试。','This computer is not ready to check for updates. Check the cloud connection and try again later.');
  case 501:return text('云端尚未提供开发版更新服务。请联系发布者。','Development updates are not available on this server. Contact the publisher.');
  case 503:return text('更新服务暂时不可用，请稍后重试。','The update service is temporarily unavailable. Try again later.');
  case 'mismatch':return text('本机后台与应用的版本或状态不一致。请稍后重启云舱再试。','The local service and app are out of sync. Restart Cloustra and try again.');
  case 'offline':return text('无法连接本机后台。请稍后再试或重启云舱。','Cannot reach the local service. Try again later or restart Cloustra.');
  default:return text('未能验证更新信息，请稍后重试。','Could not verify update information. Try again later.');
 }
}
function newer(next,current){
 const parts=current.split('.').map(BigInt);
 for(const [i,n] of next.split('.').map(BigInt).entries())if(n!==parts[i])return n>parts[i];
 return false;
}
function validateOffer(value,installed,platform,arch){
 if(!value||Object.keys(value).length!==9||value.channel!=='development'||value.platform!==platform||value.arch!==arch
  ||value.fromBuildId!==installed.buildId||!validBuild(value.buildId)||value.buildId===installed.buildId
  ||!validVersion(value.version)||!newer(value.version,installed.version)
  ||typeof value.name!=='string'||value.name.length>181||!/^[A-Za-z0-9][A-Za-z0-9._-]*\.cloustra-update$/.test(value.name)
  ||typeof value.sha256!=='string'||!/^[a-f0-9]{64}$/.test(value.sha256)
  ||!Number.isSafeInteger(value.size)||value.size<=0||value.size>DELTA_LIMITS.compressedBytes)throw Error('Invalid module offer');
}
// The platform manager has already checked the signature, runtime and exact base inventory.
// Older signed manifests carry platform fields only in compatibility, or omit them on Mac.
function verifyPrepared(prepared,offer){
 const meta=prepared.manifest.metadata;
 if(prepared.packageBytes!==offer.size||meta.version!==offer.version||meta.buildId!==offer.buildId||meta.channel!==offer.channel)
  throw Error('Signed target mismatch');
 for(const source of [meta,meta.compatibility])for(const key of ['platform','arch','fromBuildId'])
  if(Object.hasOwn(source,key)&&source[key]!==offer[key])throw Error('Signed baseline mismatch');
}

async function json(response){
 const bytes=Buffer.alloc(16384);
 let size=0;
 for await(const chunk of response.body){
  if(size+chunk.length>bytes.length)throw Error('Oversize local response');
  bytes.set(chunk,size);size+=chunk.length;
 }
 return JSON.parse(bytes.toString('utf8',0,size));
}
async function download(response,file,offer,signal,progress){
 const digest=createHash('sha256');
 let size=0,percent=-1;
 await pipeline(response.body,async function* (source){
  for await(const chunk of source){
   size+=chunk.length;
   if(size>offer.size)throw Error('Oversize module');
   digest.update(chunk);
   const next=Math.floor(100*size/offer.size);
   if(next!==percent){percent=next;progress(percent/100);}
   yield chunk;
  }
 },createWriteStream(file,{flags:'wx',mode:0o600}),{signal});
 if(size!==offer.size||digest.digest('hex')!==offer.sha256)throw Error('Module integrity mismatch');
}

/** One per installed desktop, independent of tabs, navigations and remote workspaces. */
export function createDesktopUpdates(options,manager,{request=fetch,platform=process.platform,arch=process.arch}={}){
 const {host,root,installed,profile,dialog,quit}=options;
 const manual=manager.createUpdateActions(options);
 const lifetime=new AbortController();
 const reminder=join(profile,'module-reminder');
 let timer,retry,busy=false,lastShown,cancelFocus,pendingWork,lastChecked,removeFocusCheck;
 const workPending=Error('Work pending');
 const closed=window=>lifetime.signal.aborted||window.isDestroyed();
 async function local(route,token,body={}){
  const home=new URL(host.homeURL);
  if(home.protocol!=='http:'||!['127.0.0.1','[::1]'].includes(home.hostname)||home.username||home.password||home.pathname!=='/'||home.search||home.hash)
   throw Error('Local host required');
  const signal=AbortSignal.any([lifetime.signal,AbortSignal.timeout(body.expected?21*60_000:20_000)]);
  let response;
  try{
   response=await request(home.origin+'/api/desktop-updates/'+route,{redirect:'error',signal,
    ...(token?{method:'POST',headers:{Origin:home.origin,'Content-Type':'application/json','X-Butler-Token':token},body:JSON.stringify(body)}:{})});
  }catch{throw new UpdateUnavailable('offline');}
  if(response.status!==200||!response.body){await response.body?.cancel();throw new UpdateUnavailable(response.status);}
  return response;
 }
 async function identify(){
  if(host.channel!=='development'||host.root!==root||!['linux','darwin'].includes(platform)||!['x64','arm64'].includes(arch)
   ||!validVersion(installed?.version)||!validBuild(installed.buildId)
   ||installed.channel!==undefined&&installed.channel!==host.channel
   ||(platform==='linux'||installed.platform!==undefined)&&installed.platform!==platform
   ||(platform==='linux'||installed.arch!==undefined)&&installed.arch!==arch)throw Error('Unrecognized installation');
  const status=await json(await local('status'));
  if(status.owned!==true||status.quarantined!==false||status.projectRoot!==root||status.channel!==host.channel
   ||status.version!==installed.version||status.buildId!==installed.buildId||typeof status.csrfToken!=='string'||!status.csrfToken)
   throw new UpdateUnavailable('mismatch');
  return status.csrfToken;
 }
 async function remember(version){
  lastShown=version;
  const temp=reminder+'.'+randomUUID();
  try{await writeFile(temp,version,{flag:'wx',mode:0o600});await rename(temp,reminder);}
  catch{await rm(temp,{force:true}).catch(()=>{});}
 }
 async function installOffer(window,update){
  let prepared,launched=false;
  const progress=value=>{if(!closed(window))window.setProgressBar(value);};
  try{
   if(await options.blocked?.())throw workPending;
   progress(2);
   const token=await identify();
   const dir=await mkdtemp(join(tmpdir(),'cloustra-module-'));
   try{
    const packagePath=join(dir,'module.cloustra-update');
    await download(await local('module',token,{expected:update}),packagePath,update,lifetime.signal,progress);
    if(closed(window))return;
    progress(2);
    prepared=await manager.prepareUpdate({...options,packagePath});
   }finally{await rm(dir,{recursive:true,force:true});}
   if(closed(window))return;
   verifyPrepared(prepared,update);
   // Avoid quitting a busy app. The transaction worker independently checks again under quarantine.
   const drain=await json(await local('drain',await identify()));
   if(drain.busy!==false||await options.blocked?.())throw workPending;
   if(closed(window))return;
   await manager.launchPreparedUpdate(prepared);
   launched=true;quit();
  }finally{
   if(!launched)progress(-1);
   if(prepared&&!launched)await rm(prepared.config.transactionDir,{recursive:true,force:true});
  }
 }
 async function check(window,automatic=false,pending,mayRetry=false){
  if(busy||closed(window))return false;
  busy=true;
  if(!pending)lastChecked=Date.now();
  clearTimeout(retry);
  cancelFocus?.();
  let confirmed=false;
  const text=(zh,en)=>options.language?.()==='en'?en:zh;
  const show=details=>dialog.showMessageBox(window,{title:text('云舱开发版更新','Cloustra development update'),...details});
  async function showResult(type,message){
   if(platform!=='linux'||confirmed)return show({type,message});
   // Linux has no macOS open-file event. Keep an offline fallback inside the manual result.
   const {response}=await show({type,message,buttons:[text('好','OK'),text('从文件安装…','Install from file…')],defaultId:0,cancelId:0,noLink:true});
   if(response===1&&!closed(window)){
    pendingWork=manual.install(window);
    await pendingWork;
   }
  }
  try{
   const update=pending??(await json(await local('module',await identify()))).update;
   if(closed(window))return;
   if(update===null){
    if(!automatic)await showResult('info',text('当前版本暂无可用更新。','No updates are available for this build.'));
    return;
   }
   validateOffer(update,installed,platform,arch);
   if(automatic){
    lastShown??=await readFile(reminder,'utf8').catch(()=>'');
    if(closed(window)||lastShown===update.version)return;
    if(!window.isFocused()){
     const onFocus=()=>void check(window,true,Date.now()-lastChecked>=focusInterval?undefined:update,true);
     cancelFocus=()=>{window.off('focus',onFocus);cancelFocus=undefined;};
     window.once('focus',onFocus);
     return;
    }
   }
   const size=(update.size/1048576).toFixed(2);
   const choice=await show({type:'question',message:text(`云舱开发版 ${update.version} 可用`,`Cloustra ${update.version} is available`),
    detail:text(`更新包 ${size} MiB。请先保存工作。云舱会下载并验证更新，备份后重启。如有未保存的修改或运行中的任务，请稍后再试。`,
     `Package size ${size} MiB. Save your work first. Cloustra will download and verify the update, back up your installation and restart. If you have unsaved edits or tasks in progress, try again later.`),
    buttons:[text('更新并重启','Update and restart'),text('稍后','Later')],defaultId:1,cancelId:1,noLink:true});
   if(closed(window))return;
   if(lastShown!==update.version){pendingWork=remember(update.version);await pendingWork;}
   if(choice.response!==0||closed(window))return;
   confirmed=true;
   pendingWork=installOffer(window,update);
   await pendingWork;
  }catch(error){
   // First-time cloud registration can finish after local startup. Never retry a download.
   if(mayRetry&&!confirmed&&!closed(window)&&error instanceof UpdateUnavailable&&['offline',409,503].includes(error.status)){
    retry=setTimeout(()=>void check(window,true),5*60000);retry.unref();
   }
   if(!closed(window)&&(!automatic||confirmed))await showResult('error',error===workPending
    ?text('请保存修改并等待任务完成，然后重新检查更新。','Save your edits and let active tasks finish, then check for updates again.')
    :confirmed?text('未能下载、验证或启动更新，请重新检查更新。','Could not download, verify or start the update. Check for updates again.')
    :checkFailure(error,text)).catch(()=>{});
  }finally{
   pendingWork=undefined;
   busy=false;
  }
 }
 return {check,
  async install(window,path){
   if(busy||closed(window))return;
   busy=true;
   try{await manual.install(window,path);}finally{busy=false;}
  },
  start(window){
   if(timer||closed(window))return;
   // Long-running desktops can miss a release between scheduled checks.
   // A deferred offer owns its own focus callback. Never check per tab or session.
   function onReturn(){
    if(!cancelFocus&&lastChecked!==undefined&&Date.now()-lastChecked>=focusInterval)void check(window,true,undefined,true);
   }
   window.on('focus',onReturn);
   removeFocusCheck=()=>window.off('focus',onReturn);
   function tick(){
    if(closed(window))return;
    timer=setTimeout(tick,12*3600000);timer.unref();
    void check(window,true,undefined,true);
   }
   timer=setTimeout(tick,20000);timer.unref();
  },
  close(){clearTimeout(timer);clearTimeout(retry);removeFocusCheck?.();cancelFocus?.();lifetime.abort();return pendingWork?.catch(()=>{});}
 };
}
