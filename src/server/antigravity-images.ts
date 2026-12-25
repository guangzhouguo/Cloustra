import {hash,randomUUID} from 'node:crypto';
import {lstatSync,mkdirSync,realpathSync,rmdirSync,unlinkSync,type BigIntStats} from 'node:fs';
import {open} from 'node:fs/promises';
import {basename,dirname,isAbsolute,join} from 'node:path';
import {privatePath,secureDirectory} from '../shared/private-files.mjs';
import {MAX_CODEX_IMAGE_BYTES} from './codex-images.js';
import {readSource} from './session-image-source.js';

const refused=(message='图片处理目录暂不可用。')=>Object.assign(Error(message),{status:409,delivery:'not-sent'});
const same=(a:BigIntStats,b:BigIntStats)=>a.dev===b.dev&&a.ino===b.ino;
const unchanged=(a:BigIntStats,b:BigIntStats)=>same(a,b)&&a.isFile()&&a.nlink===1n&&
  a.size===b.size&&a.ctimeNs===b.ctimeNs&&a.mtimeNs===b.mtimeNs;
const info=(path:string)=>lstatSync(path,{bigint:true});
function directory(path:string){
  if(!isAbsolute(path)||realpathSync(path)!==path)throw refused();
  const stat=info(path);
  if(!stat.isDirectory())throw refused();
  return stat;
}

// SessionFileInputs has already checked the room, message and attachment IDs.
// Only accept its private frozen copies. Do not forward a user filename or
// link the original into a workspace where an agent could change it.
async function frozenImage(path:string){
  try{
    const extension=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.(png|jpg|gif|webp)$/.exec(basename(path))?.[1];
    const parent=dirname(path);
    if(!extension||basename(parent)!=='codex-images'||!isAbsolute(path)||realpathSync(path)!==path||
       !privatePath(parent)||!privatePath(path))throw Error();
    const before=info(path);
    if(!before.isFile()||before.nlink!==1n||before.size<12n||before.size>MAX_CODEX_IMAGE_BYTES)throw Error();
    const image=await readSource({path},true);
    if(!image||image.path!==path||image.mime!=='image/'+(extension==='jpg'?'jpeg':extension)||
       !unchanged(info(path),before))throw Error();
    return {extension,bytes:image.bytes};
  }catch{throw refused('图片已失效，请移除后重新上传。');}
}

export async function stageAntigravityImages(cwd:string,images:readonly string[]){
  if(!images.length||images.length>10||new Set(images).size!==images.length)
    throw refused('每条消息最多发送 10 张不同的图片。');
  const name='.cloustra-images-'+randomUUID(),folder=join(cwd,name);
  const copies:{path:string;stat:BigIntStats;digest?:string}[]=[];
  let workspace:BigIntStats,stage:BigIntStats|undefined;
  function checkDirectory(){
    if(!stage||!same(directory(cwd),workspace)||!same(directory(folder),stage))throw refused();
  }
  function validate(){
    try{
      checkDirectory();
      if(!privatePath(folder)||copies.some(({path,stat})=>!unchanged(info(path),stat)))throw refused();
    }catch{throw refused();}
  }
  // Never follow a replacement directory, delete a changed file or sweep up
  // unrelated files. Cleanup is best effort and cannot change a send receipt.
  async function cleanup(){
    for(const {path,stat,digest} of copies){
      try{
        checkDirectory();
        if(!unchanged(info(path),stat))continue;
        if(digest){
          // Timestamps alone cannot identify same-size edits on coarse filesystems.
          const image=await readSource({path},true);
          if(image?.path!==path||hash('sha256',image.bytes)!==digest)continue;
          checkDirectory();
        }
        if(unchanged(info(path),stat))unlinkSync(path);
      }catch{/* Replaced or no longer accessible. */}
    }
    try{checkDirectory();rmdirSync(folder);}catch{/* Missing, replaced or non-empty. */}
    stage=undefined;
  }
  try{
    workspace=directory(cwd);
    mkdirSync(folder,{mode:0o700});
    stage=directory(folder);
    if(process.platform==='win32')secureDirectory(folder);
    if(!privatePath(folder))throw refused();
    for(const source of images){
      const {extension,bytes}=await frozenImage(source);
      const path=join(folder,'image-'+(copies.length+1)+'.'+extension);
      checkDirectory();
      const file=await open(path,'wx',0o600);
      let digest:string|undefined;
      try{
        const opened=await file.stat({bigint:true});
        checkDirectory();
        if(!unchanged(info(path),opened)||!privatePath(path))throw refused();
        await file.writeFile(bytes);
        digest=hash('sha256',bytes);
      }finally{
        let written:BigIntStats;
        try{written=await file.stat({bigint:true});}
        finally{await file.close();}
        // Windows may finalize the last-write timestamp when the handle closes.
        checkDirectory();
        const stat=info(path);
        if(!same(written,stat))throw refused();
        copies.push({path,stat,digest});
      }
    }
    validate();
    const reference=['请用图片查看工具读取以下临时图片，路径相对于工作目录。 / Use your image viewer to inspect these temporary images relative to the workspace.',
      ...copies.map(({path})=>'./'+name+'/'+basename(path))].join('\n');
    return {reference,cleanup,validate};
  }catch(error){
    if(stage)await cleanup();
    if((error as {delivery?:string}).delivery==='not-sent')throw error;
    throw refused();
  }
}
