import {createHash,verify} from 'node:crypto';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {pipeline} from 'node:stream/promises';
import {createWriteStream,mkdtemp,readFile,rm} from './raw-fs.mjs';

const semver=/^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;
export const catalogName='Cloustra-desktop.json';
export const inventoryName='Cloustra-Windows-update.json';
export const fileNames=version=>({win32:'Cloustra-'+version+'-Windows-x64-Setup.exe',linux:'Cloustra-'+version+'-linux-amd64.deb'});
const assert=condition=>{if(!condition)throw Error('Invalid stable update');};
export function stableOffer(signed,key,platform,arch,current){
 assert(typeof signed?.payload==='string'&&typeof signed.signature==='string'&&signed.format===1);
 assert(verify(null,Buffer.from(signed.payload),key,Buffer.from(signed.signature,'base64')));
 const data=JSON.parse(signed.payload);
 assert(['linux','win32'].includes(platform)&&arch==='x64'&&data.channel==='stable'&&data.format===1
  &&semver.test(data.version)&&semver.test(current)&&/^[0-9a-f]{40}$/.test(data.revision));
 const validate=(asset,name,limit)=>{
  assert(asset?.name===name&&/^[0-9a-f]{64}$/.test(asset.sha256)&&Number.isSafeInteger(asset.size)&&asset.size>0&&asset.size<=limit);
  return asset;
 };
 const installer=validate(data[platform],fileNames(data.version)[platform],4*1024**3);
 const inventory=platform==='win32'?validate(data.inventory,inventoryName,64*1024**2):undefined;
 const old=current.split('.').map(Number);
 const diff=data.version.split('.').map((n,i)=>Number(n)-old[i]).find(Boolean);
 return diff>0?{version:data.version,installer,inventory}:null;
}

async function json(response,limit){
 assert(response.status===200&&response.body);
 const chunks=[];let size=0;
 for await(const chunk of response.body){size+=chunk.length;assert(size<=limit);chunks.push(chunk);}
 return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
// Authorize only the registered hub. Never forward its grant to an asset host.
async function asset(request,grant,name,signal){
 const url=grant.origin+'/api/hub/updates/stable/assets/'+name;
 let response=await request(url,{headers:{Authorization:'Bearer '+grant.token},redirect:'manual',signal});
 if(response.status===302){
  const next=new URL(response.headers.get('location'));
  await response.body?.cancel();
  assert(next.protocol==='https:'&&!next.port&&!next.username&&!next.password&&!next.hash
   &&['release-assets.githubusercontent.com','objects.githubusercontent.com'].includes(next.hostname));
  response=await request(next.href,{redirect:'error',signal});
 }
 assert(response.status===200&&response.body);
 return response;
}

async function download(request,grant,file,dir,signal,progress){
 const response=await asset(request,grant,file.name,signal);
 const hash=createHash('sha256'),path=join(dir,file.name);
 let size=0;
 await pipeline(response.body,async function* (source){
  for await(const chunk of source){
   size+=chunk.length;assert(size<=file.size);hash.update(chunk);progress(size/file.size);yield chunk;
  }
 },createWriteStream(path,{flags:'wx',mode:0o600}),{signal});
 assert(size===file.size&&hash.digest('hex')===file.sha256);
 return path;
}

export function stableInstaller({app,host,dialog,getBrowser,shell,windows,prepared,resources=process.resourcesPath,
 platform=process.platform,arch=process.arch,request=fetch,install}){
 let busy=false,timer,last,closed=false;
 const lifetime=new AbortController();
 const text=(zh,en)=>getBrowser()?.language==='en'?en:zh;
 const timeout=ms=>AbortSignal.any([lifetime.signal,AbortSignal.timeout(ms)]);
 async function check(window,automatic=false){
  if(closed||busy||window.isDestroyed()||(automatic&&!window.isFocused()))return false;
  busy=true;
  let userInitiated=!automatic;
  const show=options=>dialog.showMessageBox(window,{title:text('云舱更新','Cloustra updates'),noLink:true,...options});
  const progress=n=>{if(!closed&&!window.isDestroyed())window.setProgressBar(n);};
  try{
   if(windows&&await windows.pendingWindowsUpdate(host)){
    if(!automatic)await prepared.install(window);
    return true;
   }
   const home=new URL(host.homeURL);
   assert(host.channel==='stable'&&home.origin==='http://127.0.0.1:4317'&&home.href===home.origin+'/');
   const local=route=>request(home.origin+'/api/desktop-updates/'+route,{redirect:'error',signal:timeout(16000)}).then(r=>json(r,8192));
   const status=await local('status');
   assert(status.owned===true&&status.quarantined===false&&status.channel==='stable'&&status.projectRoot===host.root&&status.version===app.getVersion());
   const installation=JSON.parse(await readFile(join(host.root,'installation.json'),'utf8'));
   assert(installation.channel==='stable'&&installation.buildId===status.buildId&&!!status.buildId);
   const grant=await local('config');
   assert(grant.channel==='stable'&&new URL(grant.origin).origin===grant.origin&&grant.origin.startsWith('https://')&&
    grant.feedUrl===grant.origin+'/api/hub/updates/stable/appcast.xml'&&grant.expiresAt>Date.now()&&typeof grant.token==='string');
   const key=await readFile(join(resources,platform==='win32'?'cloustra-windows-update-public.pem':'cloustra-stable-public.pem'));
   const offer=stableOffer(await json(await asset(request,grant,catalogName,timeout(30000)),16384),key,platform,arch,app.getVersion());
   if(closed||window.isDestroyed()||automatic&&(!window.isFocused()||last===offer?.version))return true;
   if(!offer){
    if(!automatic)await show({type:'info',message:text('已是最新版本。','Cloustra is up to date.')});
    return true;
   }
   last=offer.version;
   const choice=await show({type:'question',message:text('云舱 '+offer.version+' 可用','Cloustra '+offer.version+' is available'),
    detail:(offer.installer.size/1048576).toFixed(1)+' MiB · '+(platform==='linux'
     ?text('请先保存工作。验证更新并备份后，云舱将退出。请在系统安装器中确认安装，再重新打开云舱。','Save your work. Cloustra will verify the package, make a backup and quit. Confirm the upgrade in your system installer and reopen Cloustra.')
     :text('请先保存工作。安装前会验证更新并备份。','Save your work. Cloustra will verify the update and create a backup before installing.')),
    buttons:[text('下载更新','Download update'),text('稍后','Later')],cancelId:1,defaultId:0});
   if(choice.response!==0||closed||window.isDestroyed())return true;
   userInitiated=true;
   if(await getBrowser()?.updateBlocked?.()){
    await show({type:'info',message:text('请先保存正在编辑的内容，再检查更新。','Save your changes before checking for updates again.')});
    return true;
   }
   const dir=await mkdtemp(join(tmpdir(),'cloustra-install-'));
   try{
    const signal=timeout(22*60_000);
    const manifestPath=offer.inventory?await download(request,grant,offer.inventory,dir,signal,()=>{}):undefined;
    const installer=await download(request,grant,offer.installer,dir,signal,progress);
    if(closed||window.isDestroyed())return false;
    return (await install({app,host,dialog,getBrowser,shell,window,installer,manifestPath,status,expected:offer.installer}))!==false;
   }finally{await rm(dir,{recursive:true,force:true});}
  }catch{
   if(userInitiated&&!closed&&!window.isDestroyed())await show({type:'error',message:text('无法验证更新，请检查本机云端连接后重试。','Could not verify the update. Check this device’s cloud connection and retry.')});
   return false;
  }finally{busy=false;progress(-1);}
 }
 return {check,cancel:prepared?.cancel,install:prepared?.install,
  start(window){
   const next=async()=>{await check(window,true);if(!closed){timer=setTimeout(next,12*3600_000);timer.unref();}};
   timer=setTimeout(next,20000);timer.unref();
  },
  close(){closed=true;lifetime.abort();clearTimeout(timer);prepared?.close?.();}
 };
}
