import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createWriteStream} from 'node:fs';
import {cp,mkdir,readdir,rename,readFile,lstat,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {pipeline} from 'node:stream/promises';
import {officeCatalog} from './office-downloads.js';
import {officeBinary,kitName} from './office-paths.js';
import type {OfficeEngine,OfficeComponent} from '../../shared/office-components.js';

type Asset={url:string;size:number;hash:string;unpacked?:number};
export type Progress=NonNullable<OfficeComponent['progress']>;
export function target(id:OfficeEngine,platform=process.platform,arch=process.arch){
 const catalog=officeCatalog();
 const key=id==='office'?platform+'-'+arch:'kit-'+(platform==='linux'?'wasm':platform+'-'+arch);
 const files:Record<string,Asset>=catalog.items;
 const asset=files[key];
 if(asset&&['arm64','x64'].includes(arch))return {asset,version:catalog[id]};
}

export async function downloadAsset(asset:Asset,path:string,progress:Progress,request:typeof fetch=fetch){
 const controller=new AbortController();
 const timeout=setTimeout(()=>controller.abort(),30*60_000);
 try{
  let url=new URL(asset.url);
  for(let i=0;i<7;i++){
   if(url.protocol!=='https:'||url.username||url.password)throw Error('下载地址不安全');
   const res=await request(url,{redirect:'manual',signal:controller.signal,headers:{'accept-encoding':'identity'}});
   if([301,302,303,307,308].includes(res.status)&&res.headers.has('location')){
    await res.body?.cancel();url=new URL(res.headers.get('location')!,url);continue;
   }
   if(res.status!==200||!res.body)throw Error('下载失败');
   const limit=asset.size||asset.unpacked!;
   const total=asset.size||Number(res.headers.get('content-length'));
   if(total>limit)throw Error('下载文件大小不符');
   progress.total=total||undefined;
   const digest=createHash(asset.unpacked?'sha512':'sha256');
   const body=res.body;
   async function* chunks(){
    const reader=body.getReader();
    for(;;){
     const {done,value}=await reader.read();
     if(done)break;
     progress.received+=value.length;
     if(progress.received>limit)throw Error('下载文件超出限制');
     digest.update(value);yield value;
    }
   }
   await pipeline(chunks(),createWriteStream(path,{flags:'wx',mode:0o600}));
   if((total&&progress.received!==total)||digest.digest('base64')!==asset.hash)throw Error('组件校验失败');
   return;
  }
  throw Error('重定向过多');
 }finally{clearTimeout(timeout);controller.abort();}
}

const exec=promisify(execFile);
const run=(cmd:string,args:string[])=>exec(cmd,args,{timeout:300_000,windowsHide:true,maxBuffer:4*1024*1024});
const windowsTool=(file:string)=>join(process.env.SystemRoot||'C:\\Windows','System32',file);
export async function diskBytes(dir:string):Promise<number>{
 let total=0;
 for(const entry of await readdir(dir,{withFileTypes:true})){
  const path=join(dir,entry.name);
  total+=entry.isDirectory()?await diskBytes(path):(await lstat(path)).size;
 }
 return total;
}
export async function unpackOffice(id:OfficeEngine,archive:string,work:string,out:string,version:string){
 const tar=process.platform==='win32'?windowsTool('tar.exe'):'/usr/bin/tar';
 if(id==='kit'){
  const parent=join(out,'node_modules','@deepseek-ai');
  await mkdir(parent,{recursive:true});
  await run(tar,['-xzf',archive,'-C',parent]);
  const name=kitName(),dir=join(out,'node_modules',name);
  await rename(join(parent,'package'),dir);
  const pkg=JSON.parse(await readFile(join(dir,'package.json'),'utf8'));
  const prebuilt=JSON.parse(await readFile(join(dir,'prebuilds.json'),'utf8'));
  if(pkg.name!==name||pkg.version!==version||prebuilt.version!==version)throw Error('组件版本不符');
  return;
 }
 if(process.platform==='linux'){
  await run(tar,['-xzf',archive,'-C',work]);
  const folder=(await readdir(work)).find(n=>n.startsWith('LibreOffice_'));
  if(!folder)throw Error('缺少安装文件');
  const debs=join(work,folder,'DEBS'),tree=join(work,'local');
  for(const file of (await readdir(debs)).sort()){
   if(file.endsWith('.deb')&&!file.includes('desktop-integration'))await run('/usr/bin/dpkg-deb',['-x',join(debs,file),tree]);
  }
  await rename(join(tree,'opt','libreoffice'+version.split('.').slice(0,2).join('.')),out);
 }else if(process.platform==='darwin'){
  const mount=join(work,'disk');
  await run('/usr/bin/hdiutil',['attach','-readonly','-nobrowse','-mountpoint',mount,archive]);
  try{
   const app=join(mount,'LibreOffice.app');
   await run('/usr/bin/codesign',['--verify','--deep','--strict',app]);
   await cp(app,join(out,'LibreOffice.app'),{recursive:true,verbatimSymlinks:true});
  }finally{await run('/usr/bin/hdiutil',['detach',mount]);}
 }else{
  const tree=join(work,'local');
  await run(windowsTool('msiexec.exe'),['/a',archive,'/qn','/norestart','TARGETDIR='+tree]);
  const folder=(await readdir(tree)).find(n=>n.startsWith('LibreOffice'));
  if(!folder)throw Error('缺少安装目录');
  await rename(join(tree,folder),out);
 }
 // A version check alone can pass even when a missing dependency prevents conversion.
 const test=join(work,'sample.txt');
 await writeFile(test,'Cloustra Office test');
 const cmd=process.platform==='win32'?join(out,'program','soffice.com'):officeBinary(out);
 await run(cmd,['-env:UserInstallation='+pathToFileURL(join(work,'profile')).href,'--headless','--norestore','--convert-to','pdf','--outdir',work,test]);
 if(!(await readFile(join(work,'sample.pdf'))).subarray(0,1024).includes(Buffer.from('%PDF-')))throw Error('LibreOffice 转换检查失败');
}
